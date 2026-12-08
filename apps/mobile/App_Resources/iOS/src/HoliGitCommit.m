#import "HoliGitCommitInternal.h"
#import "HoliGitIntegration.h"
#import "HoliGitTree.h"
#import "HoliManagedIdentity.h"
#import <git2/sys/repository.h>
#import <dirent.h>
#import <errno.h>
#import <fcntl.h>
#import <stdio.h>
#import <sys/stat.h>
#import <unistd.h>

static const NSUInteger HGCLimit = 16 * 1024 * 1024;

static BOOL HGCFail(NSError **error, NSString *message) {
  if (error && !*error)
    *error = HNGPathError(EINVAL, message);
  return NO;
}
static void HGCRecoveryError(NSError **error) {
  if (!error)
    return;
  NSError *cause = *error ?: HNGPathError(EINVAL, @"Commit recovery could not safely finish");
  NSMutableDictionary *info = [cause.userInfo mutableCopy];
  info[@"recoveryNeeded"] = @YES;
  *error = [NSError errorWithDomain:cause.domain code:cause.code userInfo:info];
}
static NSData *HGCBytes(NSString *text) { return [text dataUsingEncoding:NSUTF8StringEncoding]; }
static BOOL HGCString(id value, NSUInteger limit) {
  if (![value isKindOfClass:NSString.class])
    return NO;
  NSData *bytes = HGCBytes(value);
  return bytes.length > 0 && bytes.length <= limit && !memchr(bytes.bytes, 0, bytes.length);
}
static BOOL HGCActor(id value) {
  if (!HGCString(value, 1024) ||
      ![value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length)
    return NO;
  NSCharacterSet *edges = [NSCharacterSet characterSetWithCharactersInString:@" ,:;\"'\\"];
  NSString *text = value;
  if ([edges characterIsMember:[text characterAtIndex:0]] ||
      [edges characterIsMember:[text characterAtIndex:text.length - 1]])
    return NO;
  for (NSUInteger i = 0; i < text.length; i++) {
    unichar c = [text characterAtIndex:i];
    if (c < 32 || c == 127 || c == '<' || c == '>')
      return NO;
  }
  return YES;
}
NSDictionary *HNGCommitMetadata(id json) {
  if (!HGCString(json, 256 * 1024))
    return nil;
  id metadata = [NSJSONSerialization JSONObjectWithData:HGCBytes(json) options:0 error:nil];
  if (![metadata isKindOfClass:NSDictionary.class] || [metadata count] != 2)
    return nil;
  id message = metadata[@"message"], actor = metadata[@"author"];
  return HGCString(message, 64 * 1024) &&
                 [message stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]
                     .length &&
                 [actor isKindOfClass:NSDictionary.class] && [actor count] == 2 && HGCActor(actor[@"name"]) &&
                 HGCActor(actor[@"email"])
             ? metadata
             : nil;
}
static BOOL HGCRemote(id remote) {
  if (!HGCString(remote, 220) || [remote containsString:@".."])
    return NO;
  NSArray *parts = [remote componentsSeparatedByString:@"/"];
  NSCharacterSet *invalid = [[NSCharacterSet
      characterSetWithCharactersInString:@"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._-"]
      invertedSet];
  return parts.count == 2 && [parts[0] length] && [parts[1] length] &&
         [parts[0] rangeOfCharacterFromSet:invalid].location == NSNotFound &&
         [parts[1] rangeOfCharacterFromSet:invalid].location == NSNotFound;
}
static BOOL HGCBranch(id branch, BOOL retained) {
  NSUInteger limit = retained ? PATH_MAX - sizeof("refs/remotes/origin/.lock") : 220;
  if (!HGCString(branch, limit) || (!retained && ([branch hasPrefix:@"-"] || [branch isEqual:@"HEAD"])))
    return NO;
  NSString *ref = [@"refs/heads/" stringByAppendingString:branch];
  NSArray *parts = nil;
  int valid = 0;
  if (!HNGPathParts(ref, &parts) || (!retained && parts.count > 16) ||
      git_reference_name_is_valid(&valid, ref.UTF8String) < 0 || !valid)
    return NO;
  for (NSString *part in parts)
    if ([part.lowercaseString hasSuffix:@".lock"] || [part.lowercaseString isEqual:@".git"] ||
        (retained && HGCBytes(part).length > NAME_MAX))
      return NO;
  return !retained || HGCBytes(parts.lastObject).length + strlen(".lock") <= NAME_MAX;
}
static BOOL HGCOid(id oid) {
  return HGCString(oid, 40) && [oid length] == 40 &&
         [oid rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"]
                                          invertedSet]]
                 .location == NSNotFound;
}
static NSString *HGCOidText(const git_oid *oid) {
  char text[GIT_OID_HEXSZ + 1];
  return [NSString stringWithUTF8String:git_oid_tostr(text, sizeof(text), oid)];
}
static NSString *HGCDecimal(unsigned long long value) { return [NSString stringWithFormat:@"%llu", value]; }
// Birth time travels with the inode through renames. Generation is additionally
// required for an untouched preimage, but ctime can change on an owned rename.
static NSDictionary *HGCOwner(struct stat s) {
  return @{
    @"dev" : HGCDecimal((unsigned long long)s.st_dev),
    @"ino" : HGCDecimal(s.st_ino),
    @"type" : HGCDecimal(s.st_mode & S_IFMT),
    @"bs" : HGCDecimal(s.st_birthtimespec.tv_sec),
    @"bn" : HGCDecimal(s.st_birthtimespec.tv_nsec)
  };
}
static NSDictionary *HGCGeneration(struct stat s) {
  NSMutableDictionary *result = [HGCOwner(s) mutableCopy];
  result[@"cs"] = HGCDecimal(s.st_ctimespec.tv_sec);
  result[@"cn"] = HGCDecimal(s.st_ctimespec.tv_nsec);
  result[@"ms"] = HGCDecimal(s.st_mtimespec.tv_sec);
  result[@"mn"] = HGCDecimal(s.st_mtimespec.tv_nsec);
  result[@"mode"] = HGCDecimal(s.st_mode);
  result[@"size"] = HGCDecimal(s.st_size);
  return result;
}
static BOOL HGCOwns(id owner, id witness) {
  if (![owner isKindOfClass:NSDictionary.class] || ![witness isKindOfClass:NSDictionary.class])
    return NO;
  for (NSString *key in @[ @"dev", @"ino", @"type", @"bs", @"bn" ])
    if (!owner[key] || ![owner[key] isEqual:witness[key]])
      return NO;
  return YES;
}
static BOOL HGCWitness(id value, mode_t type, BOOL generation) {
  if (![value isKindOfClass:NSDictionary.class] || [value count] != (generation ? 11 : 5))
    return NO;
  for (NSString *key in (
           generation ? @[ @"dev", @"ino", @"type", @"bs", @"bn", @"cs", @"cn", @"ms", @"mn", @"mode", @"size" ]
                      : @[ @"dev", @"ino", @"type", @"bs", @"bn" ]))
    if (![value[key] isKindOfClass:NSString.class] || !HNGParseUnsigned(value[key], ULLONG_MAX, NULL))
      return NO;
  return HNGUnsignedMatches(value[@"type"], type);
}
static BOOL HGCFlag(id value) { return !value || value == (__bridge id)kCFBooleanTrue; }
// nil is error; NSNull is observed absence. Neither name lookup follows a link.
static id HGCRead(int parent, NSString *name, NSDictionary **witness, NSError **error) {
  struct stat before, after, named;
  int fd = openat(parent, name.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0 && errno == ENOENT) {
    if (witness)
      *witness = (id)NSNull.null;
    return NSNull.null;
  }
  BOOL ok = fd >= 0 && !fstat(fd, &before) && S_ISREG(before.st_mode) && before.st_nlink == 1 &&
            before.st_size >= 0 && (unsigned long long)before.st_size <= HGCLimit;
  NSMutableData *bytes = [NSMutableData data];
  uint8_t buffer[32768];
  while (ok) {
    ssize_t n = read(fd, buffer, sizeof(buffer));
    if (n < 0 && errno == EINTR)
      continue;
    if (!n)
      break;
    if (n < 0 || bytes.length + (NSUInteger)n > (NSUInteger)before.st_size) {
      ok = NO;
      break;
    }
    [bytes appendBytes:buffer length:(NSUInteger)n];
  }
  NSDictionary *generation = ok ? HGCGeneration(before) : nil;
  ok = ok && bytes.length == (NSUInteger)before.st_size && !fstat(fd, &after) && after.st_nlink == 1 &&
       !fstatat(parent, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) && named.st_nlink == 1 &&
       [generation isEqual:HGCGeneration(after)] && [generation isEqual:HGCGeneration(named)];
  if (fd >= 0)
    close(fd);
  if (!ok) {
    HGCFail(error, @"Git metadata is unsafe, changed, or exceeds the commit budget");
    return nil;
  }
  if (witness)
    *witness = generation;
  return bytes;
}
static BOOL HGCNamedFile(int parent, NSString *name, id witness, BOOL generation) {
  struct stat st;
  if (fstatat(parent, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW))
    return witness == NSNull.null && errno == ENOENT;
  if (!S_ISREG(st.st_mode) || st.st_nlink != 1)
    return NO;
  return generation ? [HGCGeneration(st) isEqual:witness] : HGCOwns(HGCOwner(st), witness);
}
// Keep the checked inode alive across the syscall, and check the actual inode
// renamed by the kernel. A name lookup before rename is not a compare-and-swap.
static int HGCHold(int parent, NSString *name) {
  return openat(parent, name.fileSystemRepresentation, O_EVTONLY | O_SYMLINK | O_CLOEXEC);
}
static BOOL HGCNamedHeld(int parent, NSString *name, int fd) {
  struct stat held, named;
  return fd >= 0 && !fstat(fd, &held) &&
         !fstatat(parent, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) &&
         [HGCOwner(held) isEqual:HGCOwner(named)];
}
static BOOL HGCMatchesHeld(int fd, id witness, BOOL generation) {
  struct stat st;
  if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1) return NO;
  if (generation) return [HGCGeneration(st) isEqual:witness];
  return HGCOwns(HGCOwner(st), witness);
}
static BOOL HGCDisplacedUnchanged(int fd, id witness) {
  struct stat st;
  if (!HGCMatchesHeld(fd, witness, NO) || fstat(fd, &st)) return NO;
  NSDictionary *after = HGCGeneration(st);
  for (NSString *key in @[ @"ms", @"mn", @"mode", @"size" ])
    if (![after[key] isEqual:witness[key]]) return NO;
  return YES;
}
static id HGCLiveRead(int gitFD, NSString *path, NSDictionary **witness, NSError **error) {
  NSArray *parts = nil;
  if (!HNGPathParts(path, &parts)) {
    HGCFail(error, @"Invalid commit metadata path");
    return nil;
  }
  int parent = HNGOpenParent(gitFD, parts);
  if (parent < 0) {
    if (errno == ENOENT) {
      if (witness)
        *witness = (id)NSNull.null;
      return NSNull.null;
    }
    HGCFail(error, @"Unsafe Git metadata parent");
    return nil;
  }
  id bytes = HGCRead(parent, parts.lastObject, witness, error);
  close(parent);
  return bytes;
}
static id HGCDirectory(int gitFD, NSString *path, NSError **error) {
  NSArray *parts = nil;
  if (!HNGPathParts([path stringByAppendingPathComponent:@"leaf"], &parts))
    return nil;
  int fd = HNGOpenParent(gitFD, parts);
  if (fd < 0 && errno == ENOENT)
    return NSNull.null;
  struct stat st;
  BOOL ok = fd >= 0 && !fstat(fd, &st) && S_ISDIR(st.st_mode);
  if (fd >= 0)
    close(fd);
  if (!ok) {
    HGCFail(error, @"Unsafe Git metadata directory");
    return nil;
  }
  return HGCOwner(st);
}

// Fixed publication/lock roles; recovery never accepts paths or filenames from
// the durable plan except for the verified branch component of these names.
static NSArray *HGCPublications(void) { return @[ @"ref", @"headLog", @"refLog", @"index" ]; }
static NSArray *HGCLocks(NSDictionary *paths) {
  NSArray *ordinary = @[ @"index", @"ref", @"head", @"packed", @"config", @"headLog", @"refLog" ];
  return paths[@"incoming"] ? [ordinary arrayByAddingObjectsFromArray:@[@"incoming", @"managed"]] : ordinary;
}
static NSDictionary *HGCPaths(NSString *branch, BOOL retained) {
  NSString *ref = [@"refs/heads/" stringByAppendingString:branch];
  NSDictionary *paths = @{
    @"index" : @"index",
    @"ref" : ref,
    @"head" : @"HEAD",
    @"packed" : @"packed-refs",
    @"config" : @"config",
    @"headLog" : @"logs/HEAD",
    @"refLog" : [@"logs/" stringByAppendingString:ref],
    @"managed" : @"holi-managed.json",
    @"exclude" : @"info/exclude"
  };
  if (!retained) return paths;
  NSMutableDictionary *merge = [paths mutableCopy];
  merge[@"incoming"] = [@"refs/remotes/origin/" stringByAppendingString:branch];
  return merge;
}
static NSArray *HGCDirectories(NSDictionary *paths) {
  NSMutableSet *dirs = [NSMutableSet set];
  for (NSString *role in HGCLocks(paths))
    for (NSString *parent = [paths[role] stringByDeletingLastPathComponent]; parent.length;
         parent = parent.stringByDeletingLastPathComponent)
      [dirs addObject:parent];
  return [[dirs allObjects] sortedArrayUsingSelector:@selector(compare:)];
}
static NSString *HGCLockPath(NSDictionary *paths, NSString *role) {
  return [paths[role] stringByAppendingString:@".lock"];
}
static NSString *HGCSlot(NSString *prefix, NSString *role) {
  return [NSString stringWithFormat:@"%@-%@", prefix, role];
}
static BOOL HGCNoOperation(int gitFD, NSError **error) {
  // These names are state, not content; never open a foreign operation's files.
  for (NSString *name in @[
         @"MERGE_HEAD",
         @"MERGE_MSG",
         @"MERGE_MODE",
         @"CHERRY_PICK_HEAD",
         @"REVERT_HEAD",
         @"REBASE_HEAD",
         @"BISECT_LOG",
         @"AUTO_MERGE",
         @"rebase-merge",
         @"rebase-apply",
         @"sequencer",
         @"commondir",
         @"gitdir",
         @"config.worktree",
         @"shallow",
         @"worktrees",
         @"objects/info/alternates",
         @"objects/info/http-alternates",
         @"info/grafts",
         @"info/attributes",
         @"refs/replace"
       ]) {
    NSArray *parts = nil;
    if (!HNGPathParts(name, &parts))
      return HGCFail(error, @"Invalid Git state guard");
    int parent = HNGOpenParent(gitFD, parts);
    if (parent < 0 && errno == ENOENT)
      continue;
    struct stat s;
    BOOL absent = parent >= 0 &&
                  fstatat(parent, [parts.lastObject fileSystemRepresentation], &s, AT_SYMLINK_NOFOLLOW) != 0 &&
                  errno == ENOENT;
    if (parent >= 0)
      close(parent);
    if (!absent)
      return HGCFail(error, @"Pending or unsupported Git operation");
  }
  return YES;
}
static BOOL HGCBinding(NSString *root, int rootFD, int gitFD, NSError **error) {
  struct stat held, bound;
  return (!fstat(rootFD, &held) && !lstat(root.fileSystemRepresentation, &bound) &&
          [HGCOwner(held) isEqual:HGCOwner(bound)] && !fstat(gitFD, &held) &&
          !fstatat(rootFD, ".git", &bound, AT_SYMLINK_NOFOLLOW) && [HGCOwner(held) isEqual:HGCOwner(bound)]) ||
         HGCFail(error, @"Commit root or .git was replaced");
}
static NSDictionary *HGCCaptureMetadata(int gitFD, NSDictionary *paths, NSError **error) {
  if (!HGCNoOperation(gitFD, error))
    return nil;
  NSMutableDictionary *images = [NSMutableDictionary dictionary], *owners = [NSMutableDictionary dictionary];
  NSMutableDictionary *dirs = [NSMutableDictionary dictionary];
  for (NSString *path in HGCDirectories(paths)) {
    id witness = HGCDirectory(gitFD, path, error);
    if (!witness)
      return nil;
    dirs[path] = witness;
  }
  NSUInteger total = 0;
  for (NSString *role in paths) {
    NSDictionary *witness = nil;
    id bytes = HGCLiveRead(gitFD, paths[role], &witness, error);
    if (!bytes)
      return nil;
    if (bytes != NSNull.null && (total += [bytes length]) > 64 * 1024 * 1024) {
      HGCFail(error, @"Commit metadata exceeds the total image budget");
      return nil;
    }
    images[role] = bytes;
    owners[role] = witness;
  }
  for (NSString *role in HGCLocks(paths)) {
    if (HGCLiveRead(gitFD, HGCLockPath(paths, role), NULL, error) != NSNull.null) {
      HGCFail(error, @"Existing or unsafe Git lock");
      return nil;
    }
  }
  return @{@"images" : images, @"preimages" : owners, @"directories" : dirs};
}

static BOOL HGCPlan(NSDictionary *manifest, BOOL retained) {
  NSDictionary *plan = manifest[@"plan"];
  if (![plan isKindOfClass:NSDictionary.class] || plan.count != (retained ? 7 : 6) || retained != (plan[@"incomingOID"] != nil) || !HGCBranch(manifest[@"branch"], retained) ||
      !HGCRemote(manifest[@"remote"]) || !HGCOid(plan[@"parentOID"]) || !HGCOid(plan[@"treeOID"]) ||
      !HGCOid(plan[@"commitOID"]) || [plan[@"parentOID"] isEqual:plan[@"commitOID"]] ||
      (plan[@"incomingOID"] && (!HGCOid(plan[@"incomingOID"]) || [plan[@"incomingOID"] isEqual:plan[@"parentOID"]] ||
                               [plan[@"incomingOID"] isEqual:plan[@"commitOID"]])))
    return NO;
  NSDictionary *paths = HGCPaths(manifest[@"branch"], retained);
  NSDictionary *old = plan[@"preimages"], *dirs = plan[@"directories"];
  NSArray *directoryNames = HGCDirectories(paths);
  if (![old isKindOfClass:NSDictionary.class] || old.count != paths.count ||
      ![dirs isKindOfClass:NSDictionary.class] || dirs.count != directoryNames.count ||
      ![plan[@"managedRecord"] isEqual:old[@"managed"]])
    return NO;
  for (NSString *role in paths)
    if (old[role] != NSNull.null && !HGCWitness(old[role], S_IFREG, YES))
      return NO;
  for (NSString *path in directoryNames)
    if (dirs[path] != NSNull.null && !HGCWitness(dirs[path], S_IFDIR, NO))
      return NO;
  return old[@"head"] != NSNull.null && old[@"config"] != NSNull.null &&
         (old[@"ref"] != NSNull.null || old[@"packed"] != NSNull.null) &&
         ((old[@"managed"] == NSNull.null) == (manifest[@"nativeId"] == NSNull.null));
}
static NSDictionary *HGCProgress(NSDictionary *manifest, BOOL retained) {
  if (!HGCPlan(manifest,retained))
    return nil;
  id c = manifest[@"progress"][@"coordinator"];
  if (!c && !manifest[@"progress"])
    return @{@"phase" : @"preparing", @"directories" : @{}, @"locks" : @{}, @"publications" : @{}};
  if (![c isKindOfClass:NSDictionary.class] || !HGCFlag(c[@"ready"]) || !HGCFlag(c[@"published"]) ||
      (c[@"published"] && (!retained || ![c[@"phase"] isEqual:@"complete"] || !c[@"ready"])) ||
      ![@[ @"preparing", @"staged", @"abandon", @"cleanup", @"complete" ]
          containsObject:c[@"phase"] ?: NSNull.null] ||
      ![c[@"directories"] isKindOfClass:NSDictionary.class] ||
      ![c[@"locks"] isKindOfClass:NSDictionary.class] || ![c[@"publications"] isKindOfClass:NSDictionary.class])
    return nil;
  BOOL ready = c[@"ready"] != nil;
  NSString *phase = c[@"phase"];
  NSDictionary *plan = manifest[@"plan"], *dirs = plan[@"directories"];
  for (NSString *path in c[@"directories"])
    if (dirs[path] != NSNull.null || !HGCWitness(c[@"directories"][path], S_IFDIR, NO))
      return nil;
  if (ready)
    for (NSString *path in dirs)
      if (dirs[path] == NSNull.null && !c[@"directories"][path])
        return nil;
  if (([@[ @"staged", @"cleanup" ] containsObject:phase] && !ready) || ([phase isEqual:@"preparing"] && ready))
    return nil;
  for (NSString *kind in @[ @"locks", @"publications" ]) {
    NSDictionary *items = c[kind];
    NSArray *roles = [kind isEqual:@"locks"] ? HGCLocks(HGCPaths(manifest[@"branch"], retained)) : HGCPublications();
    if (ready && items.count != roles.count)
      return nil;
    for (NSString *role in items) {
      id w = items[role];
      if (![roles containsObject:role] || ![w isKindOfClass:NSDictionary.class] ||
          !HGCWitness(w[@"owner"], S_IFREG, NO) || !HGCFlag(w[@"acquired"]) || !HGCFlag(w[@"retiring"]) ||
          !HGCFlag(w[@"cleanup"]) || !HGCFlag(w[@"released"]) || (w[@"cleanup"] && !w[@"retiring"]) ||
          (w[@"released"] && (!retained || !w[@"retiring"] || !w[@"acquired"] || ![kind isEqual:@"locks"] ||
                             ![@[@"cleanup", @"complete"] containsObject:phase])) ||
          (w[@"acquired"] && (!ready || ![kind isEqual:@"locks"])) ||
          (w[@"retiring"] && [@[ @"preparing", @"staged" ] containsObject:phase]) ||
          ([phase isEqual:@"complete"] && !w[@"cleanup"]))
        return nil;
    }
  }
  return c;
}

static NSDictionary *HGCEmbeddedManifest(NSDictionary *manifest) {
  id c = manifest[@"progress"][@"coordinator"];
  if (![c isKindOfClass:NSDictionary.class]) return nil;
  id completion = c[@"completion"], ack = c[@"acknowledgment"];
  if (![ack isKindOfClass:NSDictionary.class]) return nil;
  if (![completion isKindOfClass:NSDictionary.class] || [completion count] != 4 ||
      !HGCString(completion[@"attempt"],36) || ![[NSUUID alloc] initWithUUIDString:completion[@"attempt"]] ||
      ![completion[@"acknowledgmentId"] isEqual:ack[@"id"]] ||
      ![completion[@"plan"] isKindOfClass:NSDictionary.class] || ![completion[@"publisher"] isKindOfClass:NSDictionary.class]) return nil;
  NSDictionary *p = completion[@"plan"];
  if (![p[@"parentOID"] isEqual:ack[@"headOid"]] || ![p[@"incomingOID"] isEqual:ack[@"incomingOid"]] ||
      ![p[@"treeOID"] isEqual:ack[@"treeOid"]]) return nil;
  return @{@"plan":p, @"progress":@{@"coordinator":completion[@"publisher"]}, @"root":manifest[@"root"],
    @"remote":manifest[@"remote"], @"branch":manifest[@"branch"], @"nativeId":manifest[@"nativeId"]};
}

BOOL HGCValidateRetainedCommit(NSDictionary *manifest) {
  NSDictionary *progress = manifest[@"progress"];
  id c = progress[@"coordinator"];
  if (![c isKindOfClass:NSDictionary.class] || ![c[@"phase"] isEqual:@"completing"] ||
      c[@"abortAttempt"] || [progress[@"fileDirection"] isEqual:@"inverse"] ||
      ![manifest[@"plan"][@"version"] isEqual:@2] || [manifest[@"finalized"] boolValue]) return NO;
  NSDictionary *view = HGCEmbeddedManifest(manifest);
  if (!view || !HGCProgress(view,YES)) return NO;
  NSDictionary *index = view[@"plan"][@"preimages"][@"index"];
  id witness = c[@"acknowledgment"][@"indexIdentity"];
  if (index == (id)NSNull.null || ![witness isKindOfClass:NSDictionary.class] ||
      [view[@"plan"][@"directories"] allKeysForObject:NSNull.null].count) return NO;
  for (NSString *key in @[@"dev",@"ino",@"type"]) {
    unsigned long long value = 0;
    if (![witness[key] isKindOfClass:NSNumber.class] || !HNGParseUnsigned(witness[key], ULLONG_MAX, &value) ||
        !HNGUnsignedMatches(index[key], value)) return NO;
  }
  return YES;
}

static NSString *HGCAttemptPrefix(NSDictionary *completion) {
  return [NSString stringWithFormat:@"completion-%@-",completion[@"attempt"]];
}

static BOOL HGCVerifyObjects(HoliNativeGit *native, NSString *root, NSDictionary *plan, NSData *index,
                             NSError **error);

@interface HGCTransaction : NSObject
@property(nonatomic, strong) HoliGitIntegrationJournal *journal;
@property(nonatomic, copy) HoliGitIntegrationCheckpoint checkpoint;
@property(nonatomic, copy) NSDictionary *manifest;
@property(nonatomic, copy) NSDictionary *paths;
@property(nonatomic, copy) NSDictionary *state;
@property(nonatomic, copy) NSDictionary *embedding;
@property(nonatomic, copy) NSDictionary *retainedOwners;
@property(nonatomic, copy) NSString *acknowledgedIndex;
@property(nonatomic, copy) BOOL (^validateBeforeRef)(NSError **);
- (instancetype)initWithJournal:(HoliGitIntegrationJournal *)journal retainedOwners:(NSDictionary *)owners error:(NSError **)error;
- (instancetype)initWithJournal:(HoliGitIntegrationJournal *)journal error:(NSError **)error;
- (BOOL)stageOld:(NSDictionary *)oldImages new:(NSDictionary *)newImages error:(NSError **)error;
- (BOOL)audit:(NSError **)error;
- (BOOL)publishChecking:(BOOL (^)(NSError **))validate close:(BOOL (^)(NSError **))closePreparation native:(HoliNativeGit *)native error:(NSError **)error;
- (BOOL)recoverWithGit:(HoliNativeGit *)native root:(NSString *)root validate:(BOOL (^)(NSError **))validate error:(NSError **)error;
@end

@implementation HGCTransaction
- (instancetype)initWithJournal:(HoliGitIntegrationJournal *)journal error:(NSError **)error {
  return [self initWithJournal:journal retainedOwners:nil error:error];
}
- (instancetype)initWithJournal:(HoliGitIntegrationJournal *)journal retainedOwners:(NSDictionary *)owners error:(NSError **)error {
  if (!(self = [super init])) return nil;
  _journal = journal;
  NSDictionary *outer = [journal readState:error];
  _retainedOwners = owners;
  _embedding = owners ? outer[@"progress"][@"coordinator"][@"completion"] : nil;
  _acknowledgedIndex = owners ? outer[@"progress"][@"coordinator"][@"acknowledgment"][@"resultIndex"] : nil;
  _manifest = owners ? HGCEmbeddedManifest(outer) : outer;
  _state = _manifest ? HGCProgress(_manifest,owners != nil) : nil;
  if (!_state) {
    HGCFail(error, @"Invalid durable commit plan or progress");
    return nil;
  }
  _paths = HGCPaths(_manifest[@"branch"], owners != nil);
  return self;
}
- (NSString *)slot:(NSString *)prefix role:(NSString *)role {
  NSString *name = HGCSlot(prefix,role);
  return _embedding ? [HGCAttemptPrefix(_embedding) stringByAppendingString:name] : name;
}
- (NSString *)image:(NSString *)prefix role:(NSString *)role {
  return _acknowledgedIndex && [role isEqual:@"index"] ? _acknowledgedIndex : [self slot:prefix role:role];
}
- (BOOL)store:(NSDictionary *)state error:(NSError **)error {
  NSDictionary *progress = @{@"coordinator" : state};
  if (_embedding) {
    NSDictionary *outer = [_journal readState:error];
    NSMutableDictionary *p = [outer[@"progress"] mutableCopy], *c = [p[@"coordinator"] mutableCopy];
    if (![c[@"completion"] isEqual:_embedding]) return HGCFail(error,@"Retained commit ownership changed");
    NSMutableDictionary *completion = [_embedding mutableCopy];
    completion[@"publisher"] = state;
    c[@"completion"] = completion; p[@"coordinator"] = c; progress = p;
    if (![_journal replaceProgress:progress error:error]) return NO;
    _embedding = [completion copy];
  } else if (![_journal replaceProgress:progress error:error]) return NO;
  _state = [state copy];
  return YES;
}
- (BOOL)phase:(NSString *)phase error:(NSError **)error {
  NSMutableDictionary *next = [_state mutableCopy];
  next[@"phase"] = phase;
  if (_embedding && [phase isEqual:@"complete"] && [_state[@"phase"] isEqual:@"cleanup"]) next[@"published"] = @YES;
  if ([phase isEqual:@"staged"])
    next[@"ready"] = @YES;
  return [self store:next error:error];
}
- (BOOL)update:(NSString *)kind role:(NSString *)role witness:(id)witness error:(NSError **)error {
  NSMutableDictionary *next = [_state mutableCopy], *items = [next[kind] mutableCopy];
  items[role] = [witness copy];
  next[kind] = items;
  return [self store:next error:error];
}
- (id)directoryOwner:(NSString *)path {
  return _state[@"directories"][path] ?: _manifest[@"plan"][@"directories"][path];
}
- (BOOL)directoriesBound:(NSError **)error {
  for (NSString *path in HGCDirectories(_paths)) {
    id actual = HGCDirectory(_journal.gitFD, path, error);
    BOOL unpublished = actual == NSNull.null && _manifest[@"plan"][@"directories"][path] == NSNull.null &&
                       [@[ @"preparing", @"abandon" ] containsObject:_state[@"phase"]];
    if (!unpublished && ![actual isEqual:[self directoryOwner:path]])
      return HGCFail(error, @"Git metadata directory changed or was replaced");
  }
  return YES;
}
- (int)parent:(NSString *)path error:(NSError **)error {
  NSArray *parts = nil;
  if (![_journal validateFence:error] || ![self directoriesBound:error] || !HNGPathParts(path, &parts))
    return -1;
  int fd = HNGOpenParent(_journal.gitFD, parts);
  NSString *directory = path.stringByDeletingLastPathComponent;
  struct stat st;
  if (fd < 0 || fstat(fd, &st) ||
      (directory.length && ![HGCOwner(st) isEqual:[self directoryOwner:directory]])) {
    if (fd >= 0)
      close(fd);
    HGCFail(error, @"Commit metadata parent was replaced");
    return -1;
  }
  return fd;
}
- (BOOL)prepareDirectories:(NSError **)error {
  for (NSString *path in HGCDirectories(_paths)) {
    if ([self directoryOwner:path] != NSNull.null)
      continue;
    int parent = [self parent:path error:error];
    if (parent < 0)
      return NO;
    __block NSError *recordError = nil;
    BOOL ok = [_journal stageOwned:path.lastPathComponent parent:parent mode:0777 bytes:nil
                             record:^BOOL(struct stat st) {
      return [self update:@"directories" role:path witness:HGCOwner(st) error:&recordError];
    } error:error];
    close(parent);
    if (!ok) {
      if (error && recordError) *error = recordError;
      return NO;
    }
  }
  return [self directoriesBound:error];
}
- (BOOL)stageSource:(NSString *)kind
               role:(NSString *)role
              bytes:(NSData *)bytes
               mode:(mode_t)mode
              error:(NSError **)error {
  NSString *name = [self slot:[kind isEqual:@"locks"] ? @"lock" : @"publish" role:role];
  __block NSError *recordError = nil;
  BOOL ok = [_journal stageOwned:name parent:_journal.transactionFD mode:mode bytes:bytes
                       record:^BOOL(struct stat st) {
    return [self update:kind role:role witness:@{@"owner" : HGCOwner(st)} error:&recordError];
  } error:error];
  if (!ok && error && recordError) *error = recordError;
  return ok;
}
- (mode_t)modeForRole:(NSString *)role {
  id old = _manifest[@"plan"][@"preimages"][role];
  return old == NSNull.null ? 0600 : [old[@"mode"] intValue] & 0777;
}
- (BOOL)stageOld:(NSDictionary *)oldImages new:(NSDictionary *)newImages error:(NSError **)error {
  if (![self audit:error])
    return NO;
  for (NSString *role in _paths)
    if ((!_acknowledgedIndex || ![role isEqual:@"index"]) && oldImages[role] != NSNull.null && ![_journal writeArtifact:oldImages[role]
                                                             named:[self slot:@"old" role:role]
                                                             error:error])
      return NO;
  for (NSString *role in HGCPublications())
    if ((!_acknowledgedIndex || ![role isEqual:@"index"]) && ![_journal writeArtifact:newImages[role] named:[self slot:@"new" role:role] error:error])
      return NO;
  if (![self prepareDirectories:error])
    return NO;
  for (NSString *role in HGCLocks(_paths))
    if (![self stageSource:@"locks" role:role bytes:NSData.data mode:0600 error:error])
      return NO;
  for (NSString *role in HGCPublications())
    if (![self stageSource:@"publications"
                      role:role
                     bytes:newImages[role]
                      mode:[self modeForRole:role]
                     error:error])
      return NO;
  NSDictionary *manifest = [_journal readState:error];
  NSData *encoded = manifest ? [NSJSONSerialization dataWithJSONObject:manifest options:0 error:error] : nil;
  if (!encoded || encoded.length > 56000)
    return HGCFail(error, @"Commit exceeds durable witness budget");
  return [self phase:@"staged" error:error] && [self audit:error];
}

// Unknown names, even private ones, are not cleanup authority. The journal
// owns its artifacts; this coordinator owns only the two fixed source sets.
- (NSDictionary *)journalOwner:(NSDictionary *)witness {
  return @{@"dev":@(strtoull([witness[@"dev"] UTF8String],NULL,10)), @"ino":@(strtoull([witness[@"ino"] UTF8String],NULL,10)), @"type":@(S_IFREG)};
}
- (BOOL)privateInventory:(NSDictionary *)manifest error:(NSError **)error {
  NSMutableSet *names =
      [NSMutableSet setWithArray:@[ @".", @"..", @"lease", @"manifest.json", @"manifest.tmp" ]];
  for (NSString *role in _state[@"locks"])
    if (!_state[@"locks"][role][@"cleanup"])
      [names addObject:[self slot:@"lock" role:role]];
  for (NSString *role in _state[@"publications"])
    if (!_state[@"publications"][role][@"cleanup"])
      [names addObject:[self slot:@"publish" role:role]];
  NSMutableSet *images = [NSMutableSet set];
  for (NSString *role in _paths)
    if ((!_acknowledgedIndex || ![role isEqual:@"index"]) && _manifest[@"plan"][@"preimages"][role] != NSNull.null)
      [images addObject:[self slot:@"old" role:role]];
  for (NSString *role in HGCPublications())
    if (!_acknowledgedIndex || ![role isEqual:@"index"]) [images addObject:[self slot:@"new" role:role]];
  for (NSDictionary *record in manifest[@"artifacts"]) {
    NSString *name = record[@"name"];
    NSString *phase = manifest[@"artifactProgress"][name];
    if (_embedding && ![name hasPrefix:HGCAttemptPrefix(_embedding)]) {
      if ([name hasPrefix:@"completion-"]) return HGCFail(error,@"Foreign merge completion artifact retained");
      continue;
    }
    if (![images containsObject:name] ||
        (_state[@"ready"] && ![_state[@"phase"] isEqual:@"complete"] && ![phase isEqual:@"ready"]))
      return HGCFail(error, @"Unexpected commit image evidence");
    [images removeObject:name];
    if (![phase isEqual:@"cleaned"]) {
      [names addObject:name];
      struct stat st;
      if (fstatat(_journal.transactionFD, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW)) {
        if (errno != ENOENT || (![phase isEqual:@"cleanup"] &&
            !([phase isEqual:@"writing"] && [record[@"preclaimed"] isEqual:@YES])))
          return HGCFail(error, @"Commit image inode missing");
      } else if (!S_ISREG(st.st_mode) || st.st_nlink != 1 || !HNGUnsignedMatches(record[@"ino"], st.st_ino) ||
                 !HNGUnsignedMatches(record[@"dev"], (unsigned long long)st.st_dev))
        return HGCFail(error, @"Commit image inode replaced");
    }
  }
  if (_state[@"ready"] && images.count)
    return HGCFail(error, @"Missing durable commit images");
  if (_embedding) {
    NSMutableDictionary *owners = [_retainedOwners mutableCopy];
    for (NSString *role in _state[@"locks"]) {
      NSDictionary *w = _state[@"locks"][role];
      if (!w[@"cleanup"]) owners[[self slot:@"lock" role:role]] = [self journalOwner:w[@"owner"]];
    }
    for (NSString *role in _state[@"publications"]) {
      NSDictionary *w = _state[@"publications"][role];
      if (w[@"cleanup"]) continue;
      NSString *name = [self slot:@"publish" role:role];
      id before = _manifest[@"plan"][@"preimages"][role];
      owners[name] = [self journalOwner:before != NSNull.null && HGCNamedFile(_journal.transactionFD,name,before,NO) ? before : w[@"owner"]];
    }
    return [_journal validateOwnedEntries:owners error:error];
  }
  int fd = openat(_journal.transactionFD, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  DIR *dir = fd >= 0 ? fdopendir(fd) : NULL;
  if (!dir) {
    if (fd >= 0)
      close(fd);
    return HGCFail(error, @"Cannot inventory commit evidence");
  }
  BOOL ok = YES;
  for (;;) {
    errno = 0;
    struct dirent *entry = readdir(dir);
    if (!entry) {
      ok = errno == 0;
      break;
    }
    NSString *name = [NSString stringWithUTF8String:entry->d_name];
    if (!name || ![names containsObject:name]) {
      ok = NO;
      break;
    }
  }
  closedir(dir);
  return ok || HGCFail(error, @"Unknown private commit entry retained");
}

- (BOOL)verifyPublishedRole:(NSString *)role error:(NSError **)error {
  if (![HGCPublications() containsObject:role]) return YES;
  NSDictionary *identity = nil;
  id live = HGCLiveRead(_journal.gitFD, _paths[role], &identity, error);
  NSData *image = [_journal readArtifactNamed:[self image:@"new" role:role] error:error];
  return (image && [live isEqual:image] && HGCOwns(identity, _state[@"publications"][role][@"owner"]) &&
          ([identity[@"mode"] intValue] & 0777) == [self modeForRole:role] &&
          (![role isEqual:@"ref"] || [image isEqual:HGCBytes([_manifest[@"plan"][@"commitOID"] stringByAppendingString:@"\n"])])) ||
         HGCFail(error, @"Published merge metadata was replaced or changed before lock retirement");
}
- (BOOL)verifyRetainedCleanup:(NSError **)error {
  if (![self directoriesBound:error] || !HGCNoOperation(_journal.gitFD,error)) return NO;
  for (NSString *role in @[@"head", @"config", @"packed", @"incoming", @"managed"]) {
    NSDictionary *current = nil;
    if (!HGCLiveRead(_journal.gitFD, _paths[role], &current, error) || ![current isEqual:_manifest[@"plan"][@"preimages"][role]])
      return HGCFail(error, @"Merge checkout identity changed before retained cleanup");
  }
  for (NSString *role in HGCLocks(_paths)) {
    NSDictionary *w = _state[@"locks"][role], *owner = nil;
    if (w[@"cleanup"] || w[@"released"]) continue;
    NSDictionary *retired = nil;
    id scratch = w[@"retiring"] ? HGCRead(_journal.transactionFD, [self slot:@"lock" role:role], &retired, error) : NSNull.null;
    if (!scratch) return NO;
    if (scratch != NSNull.null) {
      if (![scratch length] && HGCOwns(retired, w[@"owner"])) continue;
      return HGCFail(error, @"Retired merge lock evidence changed");
    }
    id live = HGCLiveRead(_journal.gitFD, HGCLockPath(_paths, role), &owner, error);
    if (!live || live == NSNull.null || [live length] || !HGCOwns(owner, w[@"owner"]))
      return HGCFail(error, @"Foreign or missing Git lock before retained cleanup");
    if (![self verifyPublishedRole:role error:error]) return NO;
  }
  return [_journal validateFence:error] && [self directoriesBound:error];
}
- (NSDictionary *)inspectForRecovery:(BOOL)recovering error:(NSError **)error {
  NSError *failure = nil;
  NSDictionary *layout = nil;
  @autoreleasepool {
    layout = [self inspectMetadataForRecovery:recovering error:&failure];
  }
  if (!layout && error)
    *error = failure ?: HNGPathError(EINVAL, @"Commit evidence is invalid");
  return layout;
}
- (NSDictionary *)inspect:(NSError **)error {
  return [self inspectForRecovery:NO error:error];
}
- (NSDictionary *)inspectMetadataForRecovery:(BOOL)recovering error:(NSError **)error {
  NSDictionary *manifest = [_journal readState:error];
  NSDictionary *view = _embedding ? HGCEmbeddedManifest(manifest) : manifest;
  if (!view || ![view[@"plan"] isEqual:_manifest[@"plan"]] || ![HGCProgress(view,_embedding != nil) isEqual:_state] ||
      (_embedding && ![manifest[@"progress"][@"coordinator"][@"completion"] isEqual:_embedding]) ||
      ![self privateInventory:manifest error:error]) {
    HGCFail(error, @"Commit evidence changed");
    return nil;
  }
  NSString *phase = _state[@"phase"];
  if ([@[@"complete", @"cleanup"] containsObject:phase]) {
    if (_embedding && ([phase isEqual:@"cleanup"] || _state[@"published"]) && ![self verifyRetainedCleanup:error])
      return nil;
    return @{};
  }
  if (![self directoriesBound:error] || !HGCNoOperation(_journal.gitFD, error))
    return nil;
  NSMutableDictionary *locked = [NSMutableDictionary dictionary], *published = [NSMutableDictionary dictionary];
  BOOL ready = _state[@"ready"] != nil;
  for (NSString *role in HGCLocks(_paths)) {
    NSDictionary *liveID = nil, *privateID = nil;
    id live = HGCLiveRead(_journal.gitFD, HGCLockPath(_paths, role), &liveID, error);
    id scratch = HGCRead(_journal.transactionFD, [self slot:@"lock" role:role], &privateID, error);
    NSDictionary *w = _state[@"locks"][role];
    if (!live || !scratch ||
        (live != NSNull.null && (!ready || w[@"cleanup"] || !HGCOwns(liveID, w[@"owner"]) || [live length])) ||
        (scratch != NSNull.null && (!HGCOwns(privateID, w[@"owner"]) || [scratch length] || w[@"cleanup"] ||
                                    (w[@"acquired"] && !w[@"retiring"]))) ||
        (live != NSNull.null && scratch != NSNull.null) ||
        (live == NSNull.null && scratch == NSNull.null && w && ready && !w[@"retiring"])) {
      HGCFail(error, @"Missing, replaced, or foreign Git lock retained");
      return nil;
    }
    locked[role] = @(live != NSNull.null);
  }
  NSMutableArray *roles = [HGCPublications() mutableCopy];
  for (NSString *role in _paths)
    if (![roles containsObject:role]) [roles addObject:role];
  for (NSString *role in roles) {
    NSDictionary *liveID = nil, *privateID = nil;
    BOOL unownedIndex = _embedding && (recovering || [phase isEqual:@"abandon"]) && [role isEqual:@"index"] &&
                        ![published[@"ref"] boolValue] && ![locked[role] boolValue];
    id live = unownedIndex ? NSNull.null : HGCLiveRead(_journal.gitFD, _paths[role], &liveID, error);
    id originalID = view[@"plan"][@"preimages"][role];
    if (!live)
      return nil;
    id old = ready && originalID != NSNull.null ? [_journal readArtifactNamed:[self image:@"old" role:role] error:error]
                                                : originalID;
    if (!old)
      return nil;
    BOOL same = unownedIndex || ([liveID isEqual:originalID] && (!ready || [live isEqual:old]));
    BOOL target = [HGCPublications() containsObject:role];
    if (!target) {
      if (same)
        continue;
      HGCFail(error, @"Guarded Git metadata changed");
      return nil;
    }
    NSDictionary *w = _state[@"publications"][role];
    id scratch = HGCRead(_journal.transactionFD, [self slot:@"publish" role:role], &privateID, error);
    if (!scratch)
      return nil;
    NSData *image = ready ? [_journal readArtifactNamed:[self image:@"new" role:role] error:error] : nil;
    if (ready && !image)
      return nil;
    if (ready && [role isEqual:@"ref"] &&
        ![image isEqual:HGCBytes([view[@"plan"][@"commitOID"] stringByAppendingString:@"\n"])]) {
      HGCFail(error, @"Prepared branch image does not name its exact commit");
      return nil;
    }
    BOOL isNew = ready && HGCOwns(liveID, w[@"owner"]) && [live isEqual:image] &&
                 ([liveID[@"mode"] intValue] & 0777) == [self modeForRole:role];
    if (isNew) {
      BOOL displaced = originalID == NSNull.null ? scratch == NSNull.null
                                                 : HGCOwns(privateID, originalID) && [scratch isEqual:old] &&
                                                       [privateID[@"mode"] isEqual:originalID[@"mode"]];
      if ((!w[@"cleanup"] && displaced) || (w[@"retiring"] && scratch == NSNull.null)) {
        published[role] = @YES;
        continue;
      }
    } else if (same) {
      BOOL hasSource = !w[@"cleanup"] && HGCOwns(privateID, w[@"owner"]) &&
                       (!ready || ([scratch isEqual:image] &&
                                   ([privateID[@"mode"] intValue] & 0777) == [self modeForRole:role]));
      if (hasSource || (scratch == NSNull.null && (!w || !ready || w[@"retiring"]))) {
        published[role] = @NO;
        continue;
      }
    }
    HGCFail(error, @"Commit metadata publication inode or bytes are ambiguous");
    return nil;
  }
  BOOL gap = NO, any = NO;
  for (NSString *role in HGCPublications()) {
    if (![published[role] boolValue])
      gap = YES;
    else if (gap) {
      HGCFail(error, @"Commit publications are out of order");
      return nil;
    } else
      any = YES;
  }
  if ([phase isEqual:@"abandon"] && any) {
    HGCFail(error, @"Commit cleanup disposition changed");
    return nil;
  }
  if ([phase isEqual:@"staged"] && any)
    for (NSString *role in HGCLocks(_paths))
      if (![locked[role] boolValue] || !_state[@"locks"][role][@"acquired"]) {
        HGCFail(error, @"A publication lost its exclusive lock");
        return nil;
      }
  return [_journal validateFence:error] && [self directoriesBound:error]
             ? @{@"locks" : locked, @"published" : published}
             : nil;
}
- (BOOL)audit:(NSError **)error {
  return [self inspect:error] != nil;
}

- (BOOL)acquireLocks:(NSError **)error {
  for (NSString *role in HGCLocks(_paths)) {
    NSDictionary *layout = [self inspect:error];
    if (!layout)
      return NO;
    NSString *path = HGCLockPath(_paths, role), *slot = [self slot:@"lock" role:role];
    int parent = [self parent:path error:error];
    if (parent < 0)
      return NO;
    BOOL ok = ![layout[@"locks"][role] boolValue] &&
              HGCNamedFile(_journal.transactionFD, slot, _state[@"locks"][role][@"owner"], NO) &&
              renameatx_np(_journal.transactionFD, slot.fileSystemRepresentation, parent,
                           path.lastPathComponent.fileSystemRepresentation, RENAME_EXCL) == 0 &&
              !fsync(parent) && !fsync(_journal.transactionFD);
    close(parent);
    if (!ok)
      return HGCFail(error, @"Cannot acquire exclusive commit lock");
    NSMutableDictionary *w = [_state[@"locks"][role] mutableCopy];
    w[@"acquired"] = @YES;
    if (![self update:@"locks" role:role witness:w error:error] || ![self audit:error])
      return NO;
    if (_checkpoint && ([role isEqual:@"index"] || [role isEqual:@"ref"]))
      _checkpoint([role isEqual:@"index"] ? @"commit-index-locked" : @"commit-ref-locked", path);
  }
  return YES;
}
- (BOOL)publish:(NSString *)role error:(NSError **)error {
  NSDictionary *layout = [self inspect:error];
  if (!layout)
    return NO;
  for (NSString *lock in HGCLocks(_paths))
    if (![layout[@"locks"][lock] boolValue])
      return HGCFail(error, @"Commit publication requires all exclusive locks");
  NSString *path = _paths[role], *slot = [self slot:@"publish" role:role];
  int parent = [self parent:path error:error];
  if (parent < 0)
    return NO;
  id expected = _manifest[@"plan"][@"preimages"][role];
  BOOL already = [layout[@"published"][role] boolValue], ok = YES;
  NSString *live = path.lastPathComponent;
  int txn = _journal.transactionFD;
  if (!already) {
    int source = HGCHold(txn, slot), old = expected != NSNull.null ? HGCHold(parent, live) : -1;
    BOOL swap = expected != NSNull.null;
    ok = HGCMatchesHeld(source, _state[@"publications"][role][@"owner"], NO) &&
         HGCNamedHeld(txn, slot, source) &&
         (swap ? HGCMatchesHeld(old, expected, YES) && HGCNamedHeld(parent, live, old)
               : HGCNamedFile(parent, live, NSNull.null, YES));
    if (ok && _checkpoint) _checkpoint(@"commit-before-metadata-move", path);
    if (ok && _embedding) {
      if ([role isEqual:@"ref"] && _validateBeforeRef) ok = _validateBeforeRef(error);
      ok = ok && [self audit:error];
    }
    if (ok) {
      ok = renameatx_np(txn, slot.fileSystemRepresentation, parent, live.fileSystemRepresentation,
                        swap ? RENAME_SWAP : RENAME_EXCL) == 0;
      if (ok) {
        BOOL installed = HGCNamedHeld(parent, live, source) &&
                         HGCMatchesHeld(source, _state[@"publications"][role][@"owner"], NO);
        BOOL displaced = !swap || (HGCNamedHeld(txn, slot, old) && HGCDisplacedUnchanged(old, expected));
        if (!installed || !displaced) {
          // Put the displaced name back only while both endpoints are still
          // bound. Never force-overwrite a later writer. If either endpoint
          // changes again, retain both inodes as evidence and fail closed.
          int actualOld = swap ? HGCHold(txn, slot) : -1;
          BOOL endpoints = HGCNamedHeld(parent, live, source) &&
                           (swap ? HGCNamedHeld(txn, slot, actualOld)
                                 : HGCNamedFile(txn, slot, NSNull.null, YES));
          if (endpoints && !renameatx_np(parent, live.fileSystemRepresentation, txn, slot.fileSystemRepresentation,
                                        swap ? RENAME_SWAP : RENAME_EXCL)) {
            BOOL restored = HGCNamedHeld(txn, slot, source) &&
                            (swap ? HGCNamedHeld(parent, live, actualOld)
                                  : HGCNamedFile(parent, live, NSNull.null, YES));
            int flushed = fsync(parent) | fsync(txn);
            if (!restored || flushed) HGCFail(error, @"Could not verify restoration of displaced Git metadata");
          }
          if (actualOld >= 0) close(actualOld);
        }
        ok = installed && displaced;
      }
    }
    if (source >= 0) close(source);
    if (old >= 0) close(old);
  }
  ok = ok && !fsync(parent) && !fsync(txn);
  close(parent);
  if (!ok || ![self audit:error])
    return HGCFail(error, @"Commit metadata publication could not be verified");
  if (_checkpoint && !already) {
    if ([role isEqual:@"ref"])
      _checkpoint(@"commit-ref-published", @"");
    if ([role isEqual:@"index"])
      _checkpoint(@"commit-index-published", @"");
  }
  return YES;
}
- (BOOL)retireLock:(NSString *)role witness:(NSDictionary *)w wasRetiring:(BOOL)wasRetiring
             error:(NSError **)error {
  NSString *path = HGCLockPath(_paths, role), *slot = [self slot:@"lock" role:role], *live = path.lastPathComponent;
  NSArray *parts = nil;
  if (![_journal validateFence:error] || !HNGPathParts(path, &parts)) return NO;
  int txn = _journal.transactionFD, parent = HNGOpenParent(_journal.gitFD, parts);
  int openError = errno;
  struct stat st;
  NSString *directory = path.stringByDeletingLastPathComponent;
  BOOL bound = parent >= 0 && !fstat(parent, &st) &&
               (!directory.length || [HGCOwner(st) isEqual:[self directoryOwner:directory]]);
  if (!bound) {
    if (parent >= 0) close(parent);
    // Staging may not have installed a preclaimed directory. After a durable
    // retirement intent, an already released name needs no live parent.
    return (wasRetiring || (!_state[@"ready"] && openError == ENOENT)) ||
           HGCFail(error, @"Commit lock parent changed before retirement");
  }
  int held = HGCHold(parent, live);
  int saved = errno;
  BOOL owned = HGCMatchesHeld(held, w[@"owner"], NO);
  BOOL ok;
  if (!owned) {
    // A cooperative Git writer may create a new lock as soon as the old one
    // is gone. It is not part of this cleanup, whether or not its bytes match.
    ok = wasRetiring || (held < 0 && saved == ENOENT && !w[@"acquired"]);
  } else {
    ok = HGCNamedHeld(parent, live, held) && !fstat(held, &st) && st.st_size == 0;
    if (ok && _checkpoint) _checkpoint(@"commit-before-lock-retire", path);
    if (ok && _embedding && [_state[@"phase"] isEqual:@"cleanup"])
      ok = HGCNamedHeld(parent, live, held) && [self verifyPublishedRole:role error:error];
    if (ok) {
      ok = renameatx_np(parent, live.fileSystemRepresentation, txn, slot.fileSystemRepresentation, RENAME_EXCL) == 0;
      if (ok && (!HGCNamedHeld(txn, slot, held) || !HGCMatchesHeld(held, w[@"owner"], NO) ||
                 fstat(held, &st) || st.st_size != 0)) {
        // Exclusive restore: never force-replace a subsequently created lock.
        int foreign = HGCHold(txn, slot);
        if (HGCNamedHeld(txn, slot, foreign) &&
            !renameatx_np(txn, slot.fileSystemRepresentation, parent, live.fileSystemRepresentation, RENAME_EXCL)) {
          BOOL restored = HGCNamedHeld(parent, live, foreign);
          int flushed = fsync(parent) | fsync(txn);
          if (!restored || flushed) HGCFail(error, @"Could not verify restoration of displaced Git lock");
        }
        if (foreign >= 0) close(foreign);
        ok = NO;
      }
    }
  }
  if (held >= 0) close(held);
  ok = ok && !fsync(parent) && !fsync(txn);
  close(parent);
  if (ok && owned && _checkpoint) _checkpoint(@"commit-lock-retired", path);
  return ok || HGCFail(error, @"Commit lock retirement is ambiguous");
}
- (BOOL)retire:(NSString *)kind role:(NSString *)role error:(NSError **)error {
  NSMutableDictionary *w = [_state[kind][role] mutableCopy];
  if (!w || w[@"cleanup"]) return YES;
  BOOL wasRetiring = w[@"retiring"] != nil;
  if (!wasRetiring) {
    w[@"retiring"] = @YES;
    if (![self update:kind role:role witness:w error:error]) return NO;
  }
  BOOL lock = [kind isEqual:@"locks"], cleaning = [_state[@"phase"] isEqual:@"cleanup"];
  if (lock && !w[@"released"] && ![self retireLock:role witness:w wasRetiring:wasRetiring error:error]) return NO;
  NSString *slot = [self slot:lock ? @"lock" : @"publish" role:role];
  id owner = !lock && cleaning ? _manifest[@"plan"][@"preimages"][role] : w[@"owner"];
  NSDictionary *actual = nil;
  id bytes = HGCRead(_journal.transactionFD, slot, &actual, error);
  if (lock && _embedding && cleaning && !w[@"released"]) {
    if (!bytes || bytes == NSNull.null || [bytes length] || !HGCOwns(actual, owner))
      return HGCFail(error, @"Merge lock release has no owned retirement witness");
    w[@"released"] = @YES;
    if (![self update:kind role:role witness:w error:error]) return NO;
  }
  if (bytes != NSNull.null && !lock && [_state[@"phase"] isEqual:@"cleanup"] && owner != NSNull.null) {
    NSData *image = [_journal readArtifactNamed:[self image:@"old" role:role] error:error];
    if (![bytes isEqual:image]) return HGCFail(error, @"Displaced metadata changed before cleanup");
  }
  if (!bytes || (bytes != NSNull.null && (!HGCOwns(actual, owner) || (lock && [bytes length]))) ||
      ![_journal validateFence:error] ||
      !HGCNamedFile(_journal.transactionFD, slot, actual, YES) ||
      (bytes != NSNull.null && unlinkat(_journal.transactionFD, slot.fileSystemRepresentation, 0)) ||
      fsync(_journal.transactionFD))
    return HGCFail(error, @"Cannot remove a verified private commit image");
  w[@"cleanup"] = @YES;
  return [self update:kind role:role witness:w error:error];
}
- (BOOL)finish:(NSString *)phase error:(NSError **)error {
  if (![_state[@"phase"] isEqual:phase] && ![self phase:phase error:error]) return NO;
  if (![self audit:error]) return NO;
  if (_checkpoint && [phase isEqual:@"cleanup"]) _checkpoint(@"commit-cleanup", @"");
  if (_embedding && ![self audit:error]) return NO;
  for (NSString *role in HGCPublications())
    if (![self retire:@"publications" role:role error:error]) return NO;
  for (NSString *role in [HGCLocks(_paths) reverseObjectEnumerator])
    if (![self retire:@"locks" role:role error:error]) return NO;
  return [self audit:error] && [self phase:@"complete" error:error] && (_embedding || [_journal finalizeCompleted:error]);
}
- (BOOL)beginCleanup:(NSError **)error {
  NSDictionary *layout = [self inspect:error];
  if (!layout) return NO;
  for (NSString *role in HGCPublications())
    if (![layout[@"published"][role] boolValue]) return HGCFail(error, @"Commit was not fully published");
  return [self finish:@"cleanup" error:error];
}
- (BOOL)publishChecking:(BOOL (^)(NSError **))validate close:(BOOL (^)(NSError **))closePreparation native:(HoliNativeGit *)native error:(NSError **)error {
  if (_checkpoint)
    _checkpoint(@"commit-journal", @"");
  if (!validate(error) || ![self acquireLocks:error])
    return NO;
  NSData *index = [_journal readArtifactNamed:[self image:@"new" role:@"index"] error:error];
  if (!index || !HGCVerifyObjects(native, _manifest[@"root"], _manifest[@"plan"], index, error) ||
      (!_embedding && (!validate(error) || !closePreparation(error))))
    return NO;
  if (_embedding && _checkpoint) _checkpoint(@"merge-completion-prepared", @"");
  if (_embedding) _validateBeforeRef = validate;
  for (NSString *role in HGCPublications()) {
    if (![self publish:role error:error]) return NO;
    if ([role isEqual:@"ref"] && !HGCVerifyObjects(native, _manifest[@"root"], _manifest[@"plan"], index, error))
      return NO;
  }
  return [self beginCleanup:error];
}

// A loose object can decompress correctly while claiming another object's
// filename. Verify bytes ourselves, independent of libgit2's cache/settings.
static BOOL HGCExactObject(git_odb *odb, const git_oid *expected, git_object_t type, size_t *remaining) {
  git_odb_object *raw = NULL;
  git_oid actual;
  size_t size;
  git_object_t kind;
  BOOL ok = !git_odb_read_header(&size, &kind, odb, expected) && kind == type &&
            size <= MIN(*remaining, (size_t)64 * 1024 * 1024) && !git_odb_read(&raw, odb, expected) &&
            git_odb_object_type(raw) == type && git_odb_object_size(raw) == size &&
            !git_odb_hash(&actual, git_odb_object_data(raw), size, type) && git_oid_equal(&actual, expected);
  git_odb_object_free(raw);
  if (ok) *remaining -= size;
  return ok;
}
typedef struct {
  git_odb *odb;
  git_index *index;
  __unsafe_unretained NSMutableSet *verified;
  __unsafe_unretained NSMutableSet *paths;
  size_t remaining;
  NSUInteger visits;
  NSUInteger leaves;
} HGCTreeCheck;
static int HGCVerifyTreeEntry(const char *prefix, const git_tree_entry *entry, void *payload) {
  HGCTreeCheck *check = payload;
  const char *name = git_tree_entry_name(entry);
  size_t prefixSize = strlen(prefix), nameSize = strlen(name);
  if (++check->visits > 20000 || prefixSize + nameSize > 4096 || !nameSize || strchr(name, '/'))
    return GIT_EUSER;
  git_filemode_t mode = git_tree_entry_filemode_raw(entry);
  if (mode != GIT_FILEMODE_TREE && mode != GIT_FILEMODE_BLOB && mode != GIT_FILEMODE_BLOB_EXECUTABLE)
    return GIT_EUSER;
  const git_oid *oid = git_tree_entry_id(entry);
  NSString *key = HGCOidText(oid);
  if (![check->verified containsObject:key]) {
    if (!HGCExactObject(check->odb, oid, mode == GIT_FILEMODE_TREE ? GIT_OBJECT_TREE : GIT_OBJECT_BLOB,
                        &check->remaining)) return GIT_EUSER;
    [check->verified addObject:key];
  } else {
    // Do not reuse a blob verification as authority for a tree (or vice versa).
    size_t size;
    git_object_t kind;
    if (git_odb_read_header(&size, &kind, check->odb, oid) ||
        kind != (mode == GIT_FILEMODE_TREE ? GIT_OBJECT_TREE : GIT_OBJECT_BLOB)) return GIT_EUSER;
  }
  char path[4097];
  memcpy(path, prefix, prefixSize);
  memcpy(path + prefixSize, name, nameSize + 1);
  NSData *pathBytes = [NSData dataWithBytes:path length:prefixSize + nameSize];
  if ([check->paths containsObject:pathBytes]) return GIT_EUSER;
  [check->paths addObject:pathBytes];
  if (mode == GIT_FILEMODE_TREE) return 0;
  check->leaves++;
  if (!check->index) return 0;
  // Index cache-tree extensions are only hints. Match the actual stage-zero
  // entries (including literal path, mode and object), with no extra entries.
  const git_index_entry *item = git_index_get_bypath(check->index, path, 0);
  return item && !strcmp(item->path, path) && item->mode == mode && git_oid_equal(&item->id, oid) ? 0 : GIT_EUSER;
}

// Read only a fresh isolated metadata snapshot, never working files.
static BOOL HGCVerifyObjects(HoliNativeGit *native, NSString *root, NSDictionary *plan, NSData *index,
                             NSError **error) {
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = NULL;
  if (plan[@"incomingOID"]) {
    snapshot = [[HoliGitSnapshot alloc] initWithObjectsAtRoot:root error:error];
    if (!snapshot) return NO;
    NSString *objects = [snapshot.path stringByAppendingPathComponent:@".git/objects"];
    git_odb *odb = NULL;
    BOOL opened = !git_odb_open(&odb, objects.fileSystemRepresentation) &&
                  !git_repository_new(&repo) && !git_repository_set_odb(repo, odb);
    git_odb_free(odb);
    if (!opened) {
      git_repository_free(repo);
      return HGCFail(error, @"Cannot open isolated commit object database");
    }
  } else {
    repo = [native openSafeRepository:root snapshot:&snapshot error:error];
    if (!repo) return NO;
  }
  git_oid commitOID, parentOID, incomingOID, treeOID;
  git_commit *commit = NULL;
  git_tree *tree = NULL;
  git_odb *odb = NULL;
  git_index *parsed = NULL;
  size_t remaining = 512 * 1024 * 1024;
  NSString *incoming = plan[@"incomingOID"];
  BOOL valid =
      !git_oid_fromstr(&commitOID, [plan[@"commitOID"] UTF8String]) &&
      !git_oid_fromstr(&parentOID, [plan[@"parentOID"] UTF8String]) &&
      !git_oid_fromstr(&treeOID, [plan[@"treeOID"] UTF8String]) && !git_repository_odb(&odb, repo) &&
      HGCExactObject(odb, &commitOID, GIT_OBJECT_COMMIT, &remaining) &&
      HGCExactObject(odb, &parentOID, GIT_OBJECT_COMMIT, &remaining) &&
      HGCExactObject(odb, &treeOID, GIT_OBJECT_TREE, &remaining) &&
      !git_commit_lookup(&commit, repo, &commitOID) && git_commit_parentcount(commit) == (incoming ? 2 : 1) &&
      (!incoming || (!git_oid_fromstr(&incomingOID,incoming.UTF8String) &&
       HGCExactObject(odb,&incomingOID,GIT_OBJECT_COMMIT,&remaining) && git_oid_equal(git_commit_parent_id(commit,1),&incomingOID))) &&
      git_oid_equal(git_commit_parent_id(commit, 0), &parentOID) &&
      git_oid_equal(git_commit_tree_id(commit), &treeOID) && !git_tree_lookup(&tree, repo, &treeOID);
  if (valid && index) {
    NSString *indexPath = [snapshot.path stringByAppendingPathComponent:@"commit-index-image"];
    valid = [index writeToFile:indexPath options:0 error:error] &&
            !git_index_open(&parsed, indexPath.fileSystemRepresentation) && !git_index_has_conflicts(parsed) &&
            git_index_entrycount(parsed) <= 10000;
  }
  if (valid) {
    NSMutableSet *verified = [NSMutableSet setWithObject:HGCOidText(&treeOID)], *paths = [NSMutableSet set];
    HGCTreeCheck check = {odb, parsed, verified, paths, remaining, 0, 0};
    valid = !git_tree_walk(tree, GIT_TREEWALK_PRE, HGCVerifyTreeEntry, &check) &&
            (!parsed || git_index_entrycount(parsed) == check.leaves);
  }
  git_index_free(parsed);
  git_odb_free(odb);
  git_tree_free(tree);
  git_commit_free(commit);
  git_repository_free(repo);
  BOOL closed = [snapshot closeWithError:error];
  return (valid && closed) || HGCFail(error, @"Installed commit or its exact parent/tree is unavailable");
}
- (BOOL)recoverWithGit:(HoliNativeGit *)native root:(NSString *)root validate:(BOOL (^)(NSError **))validate error:(NSError **)error {
  NSDictionary *layout = [self inspectForRecovery:YES error:error];
  if (!layout)
    return NO;
  if (_embedding) {
    if (!validate(error)) return NO;
    BOOL published = [layout[@"published"][@"ref"] boolValue] || [_state[@"phase"] isEqual:@"cleanup"] || _state[@"published"];
    if (published) {
      NSData *index = [_journal readArtifactNamed:[self image:@"new" role:@"index"] error:error];
      if (!index || !HGCVerifyObjects(native,root,_manifest[@"plan"],index,error)) return NO;
    }
    if (_checkpoint) _checkpoint(@"merge-completion-recovering", @"");
    if (![[self inspectForRecovery:YES error:error] isEqual:layout]) return HGCFail(error,@"Merge completion evidence changed during recovery");
  }
  if ([_state[@"phase"] isEqual:@"complete"])
    return _embedding || [_journal finalizeCompleted:error];
  if ([_state[@"phase"] isEqual:@"cleanup"])
    return [self finish:@"cleanup" error:error];
  // No working files are read during recovery. If no branch was published,
  // discard the transaction and let the next capture see the newest work.
  if (![layout[@"published"][@"ref"] boolValue])
    return [self finish:@"abandon" error:error];
  NSData *index = [_journal readArtifactNamed:[self image:@"new" role:@"index"] error:error];
  if (!index || (!_embedding && !HGCVerifyObjects(native, root, _manifest[@"plan"], index, error)))
    return NO;
  for (NSString *role in HGCPublications())
    if (![self publish:role error:error])
      return NO;
  return [self beginCleanup:error];
}
@end

static NSString *HGCCreateCommit(git_repository *repo, NSString *parentOID, NSString *incomingOID, NSString *treeOID, NSDictionary *metadata, NSString **actor,
                                 NSError **error) {
  git_oid parentID, incomingID, treeID, oid;
  git_tree *tree = NULL;
  git_commit *parent = NULL, *incoming = NULL;
  git_signature *sig = NULL;
  NSString *name = metadata[@"author"][@"name"], *email = metadata[@"author"][@"email"];
  int rc = git_oid_fromstr(&parentID, parentOID.UTF8String);
  if (!rc)
    rc = git_oid_fromstr(&treeID, treeOID.UTF8String);
  if (!rc)
    rc = git_commit_lookup(&parent, repo, &parentID);
  if (!rc && incomingOID) {
    rc = git_oid_fromstr(&incomingID,incomingOID.UTF8String);
    if (!rc) rc = git_commit_lookup(&incoming,repo,&incomingID);
  }
  if (!rc)
    rc = git_tree_lookup(&tree, repo, &treeID);
  if (!rc)
    rc = git_signature_now(&sig, name.UTF8String, email.UTF8String);
  if (!rc && (strcmp(sig->name, name.UTF8String) || strcmp(sig->email, email.UTF8String)))
    rc = GIT_EINVALIDSPEC;
  const git_commit *parents[] = {parent,incoming};
  if (!rc)
    rc = git_commit_create(&oid, repo, NULL, sig, sig, NULL, [metadata[@"message"] UTF8String], tree, incomingOID ? 2 : 1,
                           parents);
  if (!rc) {
    int offset = sig->when.offset, magnitude = abs(offset);
    *actor = [NSString stringWithFormat:@"%@ <%@> %lld %c%02d%02d", name, email, (long long)sig->when.time,
                                        offset < 0 ? '-' : '+', magnitude / 60, magnitude % 60];
  }
  git_signature_free(sig);
  git_tree_free(tree);
  git_commit_free(parent);
  git_commit_free(incoming);
  if (rc < 0) {
    HGCFail(error, @"Could not create the exact requested commit");
    return nil;
  }
  return HGCOidText(&oid);
}
static NSDictionary *HGCImages(NSDictionary *old, NSDictionary *plan, NSData *index, NSString *actor,
                               NSError **error) {
  NSData *line = HGCBytes([NSString stringWithFormat:@"%@ %@ %@\tcommit: Holi working copy\n",
                                                     plan[@"parentOID"], plan[@"commitOID"], actor]);
  NSMutableDictionary *images =
      [@{@"ref" : HGCBytes([plan[@"commitOID"] stringByAppendingString:@"\n"]), @"index" : index} mutableCopy];
  for (NSString *role in @[ @"headLog", @"refLog" ]) {
    NSData *before = old[role] == NSNull.null ? NSData.data : old[role];
    if (before.length + line.length > HGCLimit ||
        (before.length && ((const char *)before.bytes)[before.length - 1] != '\n')) {
      HGCFail(error, @"Reflog is malformed or exceeds the commit budget");
      return nil;
    }
    NSMutableData *log = [before mutableCopy];
    [log appendData:line];
    images[role] = log;
  }
  return images;
}

static BOOL HGCSelectedMerge(git_repository *repo, NSString *branch, NSDictionary *ack, NSError **error) {
  git_reference *head = NULL, *incoming = NULL;
  NSDictionary *paths = HGCPaths(branch,YES);
  BOOL ok = !git_repository_head(&head,repo) && git_reference_type(head) == GIT_REFERENCE_DIRECT &&
    [paths[@"ref"] isEqual:[NSString stringWithUTF8String:git_reference_name(head)]] &&
    [ack[@"headOid"] isEqual:HGCOidText(git_reference_target(head))] &&
    !git_reference_lookup(&incoming,repo,[paths[@"incoming"] UTF8String]) && git_reference_type(incoming) == GIT_REFERENCE_DIRECT &&
    [ack[@"incomingOid"] isEqual:HGCOidText(git_reference_target(incoming))];
  git_reference_free(incoming);
  git_reference_free(head);
  return ok || HGCFail(error,@"Retained parents no longer describe the selected branch and incoming ref");
}

NSDictionary *HGCCompleteRetainedCommit(HoliNativeGit *native, HoliGitIntegrationJournal *journal,
    NSDictionary *ack, NSDictionary *metadata, NSData *index, NSDictionary *privateOwners,
    BOOL (^validate)(NSError **), NSError **error) {
  NSDictionary *manifest = [journal readState:error];
  if (!manifest || !validate(error)) return nil;
  NSString *root = manifest[@"root"], *branch = manifest[@"branch"];
  NSDictionary *settled = manifest[@"progress"][@"coordinator"];
  if (!HGCBranch(branch, YES) || ![settled[@"phase"] isEqual:@"settled"] || ![settled[@"acknowledgment"] isEqual:ack]) {
    HGCFail(error, @"Invalid retained completion selection");
    return nil;
  }
  NSDictionary *paths = HGCPaths(branch,YES);
  NSDictionary *before = HGCCaptureMetadata(journal.gitFD,paths,error);
  if (!before || ![before[@"images"][@"index"] isEqual:index]) return nil;
  if ([before[@"directories"] allKeysForObject:NSNull.null].count) {
    HGCFail(error,@"Retained publication directories changed");
    return nil;
  }
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo) return nil;
  NSString *ours = ack[@"headOid"], *theirs = ack[@"incomingOid"], *tree = ack[@"treeOid"], *actor = nil;
  NSSet *objects = HNGLooseObjects(snapshot.path);
  NSString *commit = HGCSelectedMerge(repo,branch,ack,error) ? HGCCreateCommit(repo,ours,theirs,tree,metadata,&actor,error) : nil;
  BOOL installed = commit && [journal validateFence:error] && HNGInstallTreeObjects(snapshot.path,objects,journal.rootFD,journal.gitFD,repo,error);
  git_repository_free(repo);
  if (![snapshot closeWithError:error] || !installed) return nil;
  NSDictionary *plan = @{@"parentOID":ours,@"incomingOID":theirs,@"treeOID":tree,@"commitOID":commit,
    @"preimages":before[@"preimages"],@"directories":before[@"directories"],@"managedRecord":before[@"preimages"][@"managed"]};
  NSDictionary *images = HGCImages(before[@"images"],plan,index,actor,error);
  if (!images || !HGCVerifyObjects(native,root,plan,index,error) || !validate(error) ||
      ![before isEqual:HGCCaptureMetadata(journal.gitFD,paths,error)]) return nil;
  NSUInteger budget = 0;
  for (NSDictionary *artifact in manifest[@"artifacts"]) budget += [artifact[@"size"] unsignedIntegerValue];
  for (NSString *role in before[@"images"]) {
    id image = before[@"images"][role];
    if (![role isEqual:@"index"] && image != NSNull.null) budget += [image length];
  }
  for (NSString *role in images) if (![role isEqual:@"index"]) budget += [images[role] length];
  if (budget > 128 * 1024 * 1024 || [manifest[@"artifacts"] count] + paths.count + images.count > 1000) {
    HGCFail(error,@"Merge completion exceeds artifact budget");
    return nil;
  }
  NSDictionary *publisher = @{@"phase":@"preparing",@"directories":@{},@"locks":@{},@"publications":@{}};
  NSDictionary *completion = @{@"attempt":NSUUID.UUID.UUIDString,@"acknowledgmentId":ack[@"id"],@"plan":plan,@"publisher":publisher};
  NSMutableDictionary *progress = [manifest[@"progress"] mutableCopy], *c = [progress[@"coordinator"] mutableCopy];
  c[@"phase"] = @"completing"; c[@"completion"] = completion; progress[@"coordinator"] = c;
  NSMutableDictionary *prospective = [manifest mutableCopy];
  prospective[@"progress"] = progress;
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:prospective options:0 error:error];
  if (!encoded || encoded.length + 14000 > 65536) {
    HGCFail(error,@"Merge completion exceeds durable witness budget");
    return nil;
  }
  if (![journal replaceState:prospective error:error]) return nil;
  HGCTransaction *txn = [[HGCTransaction alloc] initWithJournal:journal retainedOwners:privateOwners error:error];
  txn.checkpoint = journal.checkpoint;
  if (!txn || ![txn stageOld:before[@"images"] new:images error:error] || ![txn publishChecking:validate close:nil native:native error:error]) return nil;
  return @{@"outcome":@"completed",@"treeOID":tree,@"branch":branch,@"commitOID":commit,@"parentOIDs":@[ours,theirs]};
}

HGCRetainedDisposition HGCRecoverRetainedCommit(HoliNativeGit *native, HoliGitIntegrationJournal *journal,
    NSDictionary *privateOwners, BOOL (^validate)(NSError **), NSError **error) {
  HGCTransaction *txn = [[HGCTransaction alloc] initWithJournal:journal retainedOwners:privateOwners error:error];
  txn.checkpoint = journal.checkpoint;
  if (!txn || ![txn recoverWithGit:native root:txn.manifest[@"root"] validate:validate error:error]) return HGCRetainedRefused;
  return txn.state[@"published"] ? HGCRetainedPublished : HGCRetainedAbandoned;
}

BOOL HGCClearAbandonedCommit(HoliGitIntegrationJournal *journal, NSError **error) {
  NSDictionary *state = [journal readState:error];
  NSMutableDictionary *progress = [state[@"progress"] mutableCopy], *c = [progress[@"coordinator"] mutableCopy];
  NSDictionary *completion = c[@"completion"];
  if (!HGCValidateRetainedCommit(state) || ![completion[@"publisher"][@"phase"] isEqual:@"complete"] || completion[@"publisher"][@"published"])
    return HGCFail(error,@"Merge completion is not abandoned");
  NSString *prefix = HGCAttemptPrefix(completion);
  if (![journal cleanupRecordedArtifactsWithPrefix:prefix error:error]) return NO;
  [c removeObjectForKey:@"completion"];
  c[@"phase"] = @"settled"; progress[@"coordinator"] = c;
  return [journal replaceProgress:progress forgettingCleanedArtifactsWithPrefix:prefix error:error];
}

@implementation HoliNativeGit (WorkingCopyCommit)
- (BOOL)commitRecoveryPending:(NSString *)root error:(NSError **)error {
  NSError *failure = nil;
  NSDictionary *inventory = [HoliGitIntegrationJournal commitInventoryAtRoot:root error:&failure];
  if (inventory[@"proof"] && !HGCProgress(inventory[@"proof"],NO))
    HGCFail(&failure, @"Invalid commit reclamation plan");
  if (inventory[@"path"]) {
    HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openCommitAtPath:inventory[@"path"]
                                                                                    lease:nil
                                                                                       error:&failure];
    HGCTransaction *txn = journal ? [[HGCTransaction alloc] initWithJournal:journal error:&failure] : nil;
    if (txn && ![txn audit:&failure])
      HGCFail(&failure, @"Commit recovery evidence is unsafe");
    [journal close];
  }
  if (failure) {
    if (error)
      *error = failure;
    HGCRecoveryError(error);
    return NO;
  }
  return inventory.count != 0;
}
- (BOOL)recoverCommit:(NSString *)root
               policy:(NSInteger (^)(NSString *))policy
           checkpoint:(HoliGitIntegrationCheckpoint)checkpoint
                error:(NSError **)error {
  (void)policy; // The pre-ref disposition is always abandonment; no fresh working content is needed.
  BOOL absent = NO;
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease =
      [HoliGitMutationLease acquireAtRoot:root absent:&absent error:error];
  if (absent) return YES;
  NSError *pendingError = nil;
  if (!lease || [self integrationRecoveryPending:root error:&pendingError] || pendingError) {
    if (pendingError && error) *error = pendingError;
    HGCFail(error, @"Cannot recover a commit alongside a pending integration");
    HGCRecoveryError(error);
    return NO;
  }
  NSDictionary *inventory = [HoliGitIntegrationJournal commitInventoryAtRoot:root error:error];
  BOOL ok = inventory != nil;
  if (inventory[@"proof"]) {
    ok = HGCProgress(inventory[@"proof"],NO) != nil &&
         [HoliGitIntegrationJournal resumeCommitReclamationAtRoot:root lease:lease checkpoint:checkpoint error:error];
  } else if (inventory[@"path"]) {
    HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openCommitAtPath:inventory[@"path"]
                                                                                    lease:lease
                                                                                       error:error];
    HGCTransaction *txn = journal ? [[HGCTransaction alloc] initWithJournal:journal error:error] : nil;
    txn.checkpoint = checkpoint;
    journal.checkpoint = checkpoint;
    ok = txn && [txn recoverWithGit:self root:root validate:nil error:error];
    [journal close];
  }
  if (!ok)
    HGCRecoveryError(error);
  return ok;
}
- (NSDictionary *)commitWorkingCopy:(NSString *)root
                             remote:(NSString *)remote
                             branch:(NSString *)branch
                             policy:(NSInteger (^)(NSString *))policy
                           metadata:(NSString *)metadataJSON
                         checkpoint:(HoliGitIntegrationCheckpoint)checkpoint
                              error:(NSError **)error {
  NSDictionary *metadata = HNGCommitMetadata(metadataJSON);
  if (!metadata || !HGCRemote(remote) || !HGCBranch(branch, NO) || !HGCString(root, PATH_MAX - 1) || !policy) {
    HGCFail(error, @"Invalid native commit identity, actor, or message");
    return nil;
  }
  NSString *canonical = [self canonicalRoot:root error:error];
  if (!canonical)
    return nil;
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease =
      [HoliGitMutationLease acquireAtRoot:canonical absent:NULL error:error];
  if (!lease) return nil;
  NSError *pendingError = nil;
  BOOL pending = [self commitRecoveryPending:canonical error:&pendingError];
  if (!pending && !pendingError)
    pending = [self integrationRecoveryPending:canonical error:&pendingError];
  if (pending || pendingError) {
    if (error && pendingError)
      *error = pendingError;
    HGCFail(error, @"Recover the pending Git transaction before committing");
    HGCRecoveryError(error);
    return nil;
  }
  NSDictionary *merge = HGIRetainedMergeStatus(canonical,error);
  if (!merge || merge[@"merge"] != NSNull.null) { HGCFail(error,@"Abort the retained merge before committing"); return nil; }
  int rootFD = open(canonical.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  int gitFD = rootFD >= 0 ? openat(rootFD, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  HoliPreparedGitTree *prepared = nil;
  HoliGitIntegrationJournal *journal = nil;
  NSDictionary *result = nil;
  BOOL journalStarted = NO;
  do {
    NSDictionary *paths = HGCPaths(branch, NO);
    NSDictionary *before = gitFD >= 0 ? HGCCaptureMetadata(gitFD, paths, error) : nil;
    if (!before || ![lease validateGitFD:gitFD error:error] || !HGCBinding(canonical, rootFD, gitFD, error))
      break;
    NSDictionary *old = before[@"images"], *owners = before[@"preimages"];
    NSString *head = [@"ref: " stringByAppendingString:paths[@"ref"]];
    if (![old[@"head"] isEqual:HGCBytes(head)] &&
        ![old[@"head"] isEqual:HGCBytes([head stringByAppendingString:@"\n"])]) {
      HGCFail(error, @"Commit requires the selected attached branch");
      break;
    }
    NSDictionary *managed = old[@"managed"] == NSNull.null
                                ? nil
                                : [[HoliManagedIdentity new] readIdentityAtRoot:canonical error:error];
    if (old[@"managed"] != NSNull.null &&
        (![managed[@"remote"] isEqual:remote] || ![managed[@"branch"] isEqual:branch])) {
      HGCFail(error, @"Managed checkout identity does not match the commit");
      break;
    }
    prepared = [self captureWorkingCopyTree:canonical remote:remote branch:branch policy:policy error:error];
    if (!prepared)
      break;
    NSString *parent = prepared.result[@"parentOID"], *tree = prepared.result[@"treeOID"];
    if (old[@"ref"] != NSNull.null && ![old[@"ref"] isEqual:HGCBytes(parent)] &&
        ![old[@"ref"] isEqual:HGCBytes([parent stringByAppendingString:@"\n"])]) {
      HGCFail(error, @"Commit requires a direct branch ref at the captured parent");
      break;
    }
    if (![before isEqual:HGCCaptureMetadata(gitFD, paths, error)] ||
        !HGCBinding(canonical, rootFD, gitFD, error)) {
      HGCFail(error, @"Commit identity changed during capture");
      break;
    }
    NSDictionary *receipt = @{@"branch" : branch, @"parentOID" : parent, @"treeOID" : tree};
    if ([prepared.result[@"unchanged"] boolValue]) {
      NSMutableDictionary *unchanged = [receipt mutableCopy];
      unchanged[@"outcome"] = @"unchanged";
      result = unchanged;
      break;
    }
    NSData *index = [prepared preparedIndexBytesWithError:error];
    if (!index || index.length > HGCLimit) {
      HGCFail(error, @"Prepared commit index exceeds the metadata budget");
      break;
    }
    NSString *actor = nil, *commit = HGCCreateCommit(prepared.repository,parent,nil,tree,metadata,&actor,error);
    if (!commit)
      break;
    NSDictionary *plan = @{
      @"parentOID" : parent,
      @"treeOID" : tree,
      @"commitOID" : commit,
      @"preimages" : owners,
      @"directories" : before[@"directories"],
      @"managedRecord" : owners[@"managed"]
    };
    NSDictionary *images = HGCImages(old, plan, index, actor, error);
    NSData *planBytes = images ? [NSJSONSerialization dataWithJSONObject:plan options:0 error:error] : nil;
    if (!planBytes || !HGCBinding(canonical, rootFD, gitFD, error) ||
        ![prepared installNewObjectsWithError:error] || !HGCVerifyObjects(self, canonical, plan, index, error))
      break;
    if (checkpoint)
      checkpoint(@"commit-prepared", @"");
    if (![prepared validateOriginalMetadataWithError:error] || ![prepared validateWorkingCopyWithError:error] ||
        !HGCBinding(canonical, rootFD, gitFD, error) ||
        ![before isEqual:HGCCaptureMetadata(gitFD, paths, error)]) {
      HGCFail(error, @"Commit preparation no longer describes the checkout");
      break;
    }
    journalStarted = YES;
    journal = [[HoliGitIntegrationJournal alloc] createCommitAtRoot:canonical
                                                             lease:lease
                                                       checkpoint:checkpoint
                                                             rootFD:rootFD
                                                              gitFD:gitFD
                                                             remote:remote
                                                             branch:branch
                                                           nativeId:managed[@"nativeId"]
                                                               plan:planBytes
                                                              error:error];
    if (!journal)
      break;
    HGCTransaction *txn = [[HGCTransaction alloc] initWithJournal:journal error:error];
    txn.checkpoint = checkpoint;
    journal.checkpoint = checkpoint;
    if (!txn || ![txn stageOld:old new:images error:error] ||
        ![txn publishChecking:^BOOL(NSError **validationError) {
          return [prepared validateWorkingCopyWithError:validationError];
        } close:^BOOL(NSError **closeError) {
          return [prepared closeWithError:closeError];
        } native:self error:error])
      break;
    NSMutableDictionary *committed = [receipt mutableCopy];
    committed[@"outcome"] = @"committed";
    committed[@"commitOID"] = commit;
    result = committed;
  } while (0);
  [journal close];
  if (gitFD >= 0)
    close(gitFD);
  if (rootFD >= 0)
    close(rootFD);
  if (prepared && ![prepared closeWithError:result ? error : nil])
    result = nil;
  if (!result) {
    HGCFail(error, @"Cannot safely commit the working copy");
    if (journalStarted)
      HGCRecoveryError(error);
  }
  return result;
}
@end
