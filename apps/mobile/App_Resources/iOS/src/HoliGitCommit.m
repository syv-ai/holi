#import "HoliGitTree.h"
#import "HoliGitIntegrationJournal.h"
#import "HoliManagedIdentity.h"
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
static NSDictionary *HGCMetadata(id json) {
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
static BOOL HGCBranch(id branch) {
  if (!HGCString(branch, 220) || [branch hasPrefix:@"-"] || [branch isEqual:@"HEAD"])
    return NO;
  NSString *ref = [@"refs/heads/" stringByAppendingString:branch];
  NSArray *parts = nil;
  int valid = 0;
  if (!HNGPathParts(ref, &parts) || parts.count > 16 ||
      git_reference_name_is_valid(&valid, ref.UTF8String) < 0 || !valid)
    return NO;
  for (NSString *part in parts)
    if ([part.lowercaseString hasSuffix:@".lock"] || [part.lowercaseString isEqual:@".git"])
      return NO;
  return YES;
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
static BOOL HGCWrite(int fd, NSData *bytes) {
  for (NSUInteger off = 0; off < bytes.length;) {
    ssize_t n = write(fd, (const uint8_t *)bytes.bytes + off, bytes.length - off);
    if (n < 0 && errno == EINTR)
      continue;
    if (n <= 0)
      return NO;
    off += (NSUInteger)n;
  }
  return fsync(fd) == 0;
}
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
static NSArray *HGCLocks(void) {
  return @[ @"index", @"ref", @"head", @"packed", @"config", @"headLog", @"refLog" ];
}
static NSDictionary *HGCPaths(NSString *branch) {
  NSString *ref = [@"refs/heads/" stringByAppendingString:branch];
  return @{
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
}
static NSArray *HGCDirectories(NSDictionary *paths) {
  NSMutableSet *dirs = [NSMutableSet set];
  for (NSString *role in HGCLocks())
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
  for (NSString *role in HGCLocks()) {
    if (HGCLiveRead(gitFD, HGCLockPath(paths, role), NULL, error) != NSNull.null) {
      HGCFail(error, @"Existing or unsafe Git lock");
      return nil;
    }
  }
  return @{@"images" : images, @"preimages" : owners, @"directories" : dirs};
}

static BOOL HGCPlan(NSDictionary *manifest) {
  NSDictionary *plan = manifest[@"plan"];
  if (![plan isKindOfClass:NSDictionary.class] || plan.count != 6 || !HGCBranch(manifest[@"branch"]) ||
      !HGCRemote(manifest[@"remote"]) || !HGCOid(plan[@"parentOID"]) || !HGCOid(plan[@"treeOID"]) ||
      !HGCOid(plan[@"commitOID"]) || [plan[@"parentOID"] isEqual:plan[@"commitOID"]])
    return NO;
  NSDictionary *paths = HGCPaths(manifest[@"branch"]);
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
static NSDictionary *HGCProgress(NSDictionary *manifest) {
  if (!HGCPlan(manifest))
    return nil;
  id c = manifest[@"progress"][@"coordinator"];
  if (!c && !manifest[@"progress"])
    return @{@"phase" : @"preparing", @"directories" : @{}, @"locks" : @{}, @"publications" : @{}};
  if (![c isKindOfClass:NSDictionary.class] || !HGCFlag(c[@"ready"]) ||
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
    NSArray *roles = [kind isEqual:@"locks"] ? HGCLocks() : HGCPublications();
    if (ready && items.count != roles.count)
      return nil;
    for (NSString *role in items) {
      id w = items[role];
      if (![roles containsObject:role] || ![w isKindOfClass:NSDictionary.class] ||
          !HGCWitness(w[@"owner"], S_IFREG, NO) || !HGCFlag(w[@"acquired"]) || !HGCFlag(w[@"retiring"]) ||
          !HGCFlag(w[@"cleanup"]) || (w[@"cleanup"] && !w[@"retiring"]) ||
          (w[@"acquired"] && (!ready || ![kind isEqual:@"locks"])) ||
          (w[@"retiring"] && [@[ @"preparing", @"staged" ] containsObject:phase]) ||
          ([phase isEqual:@"complete"] && !w[@"cleanup"]))
        return nil;
    }
  }
  return c;
}

static BOOL HGCVerifyObjects(HoliNativeGit *native, NSString *root, NSDictionary *plan, NSData *index,
                             NSError **error);

@interface HGCTransaction : NSObject
@property(nonatomic, strong) HoliGitIntegrationJournal *journal;
@property(nonatomic, copy) HoliGitIntegrationCheckpoint checkpoint;
@property(nonatomic, copy) NSDictionary *manifest;
@property(nonatomic, copy) NSDictionary *paths;
@property(nonatomic, copy) NSDictionary *state;
- (instancetype)initWithJournal:(HoliGitIntegrationJournal *)journal error:(NSError **)error;
- (BOOL)stageOld:(NSDictionary *)oldImages new:(NSDictionary *)newImages error:(NSError **)error;
- (BOOL)audit:(NSError **)error;
- (BOOL)publishPrepared:(HoliPreparedGitTree *)prepared native:(HoliNativeGit *)native error:(NSError **)error;
- (BOOL)recoverWithGit:(HoliNativeGit *)native root:(NSString *)root error:(NSError **)error;
@end

@implementation HGCTransaction
- (instancetype)initWithJournal:(HoliGitIntegrationJournal *)journal error:(NSError **)error {
  if (!(self = [super init]))
    return nil;
  _journal = journal;
  _manifest = [journal readState:error];
  _state = HGCProgress(_manifest);
  if (!_state) {
    HGCFail(error, @"Invalid durable commit plan or progress");
    return nil;
  }
  _paths = HGCPaths(_manifest[@"branch"]);
  return self;
}
- (BOOL)store:(NSDictionary *)state error:(NSError **)error {
  if (![_journal replaceProgress:@{@"coordinator" : state} error:error])
    return NO;
  _state = [state copy];
  return YES;
}
- (BOOL)phase:(NSString *)phase error:(NSError **)error {
  NSMutableDictionary *next = [_state mutableCopy];
  next[@"phase"] = phase;
  if ([phase isEqual:@"staged"])
    next[@"ready"] = @YES;
  return [self store:next error:error];
}
- (BOOL)update:(NSString *)kind role:(NSString *)role witness:(id)witness error:(NSError **)error {
  NSMutableDictionary *next = [_state mutableCopy], *items = [next[kind] mutableCopy];
  items[role] = witness;
  next[kind] = items;
  return [self store:next error:error];
}
- (id)directoryOwner:(NSString *)path {
  return _state[@"directories"][path] ?: _manifest[@"plan"][@"directories"][path];
}
- (BOOL)directoriesBound:(NSError **)error {
  for (NSString *path in HGCDirectories(_paths)) {
    id actual = HGCDirectory(_journal.gitFD, path, error);
    if (![actual isEqual:[self directoryOwner:path]])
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
    const char *name = path.lastPathComponent.fileSystemRepresentation;
    struct stat s;
    int child = mkdirat(parent, name, 0777) == 0
                    ? openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                    : -1;
    BOOL ok = child >= 0 && !fstat(child, &s) && !fsync(child) && !fsync(parent);
    if (child >= 0)
      close(child);
    close(parent);
    if (!ok || ![self update:@"directories" role:path witness:HGCOwner(s) error:error])
      return HGCFail(error, @"Cannot record new Git ref or reflog directory");
  }
  return [self directoriesBound:error];
}
- (BOOL)stageSource:(NSString *)kind
               role:(NSString *)role
              bytes:(NSData *)bytes
               mode:(mode_t)mode
              error:(NSError **)error {
  NSString *name = HGCSlot([kind isEqual:@"locks"] ? @"lock" : @"publish", role);
  if (![_journal validateFence:error])
    return NO;
  int fd = openat(_journal.transactionFD, name.fileSystemRepresentation,
                  O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  struct stat st;
  BOOL ok = fd >= 0 && !fstat(fd, &st) && !fsync(_journal.transactionFD) &&
            [self update:kind role:role witness:@{@"owner" : HGCOwner(st)} error:error] && !fchmod(fd, mode) &&
            HGCWrite(fd, bytes);
  if (fd >= 0)
    close(fd);
  return ok || HGCFail(error, @"Cannot durably stage an owned Git metadata image");
}
- (mode_t)modeForRole:(NSString *)role {
  id old = _manifest[@"plan"][@"preimages"][role];
  return old == NSNull.null ? 0600 : [old[@"mode"] intValue] & 0777;
}
- (BOOL)stageOld:(NSDictionary *)oldImages new:(NSDictionary *)newImages error:(NSError **)error {
  if (![self audit:error])
    return NO;
  for (NSString *role in _paths)
    if (oldImages[role] != NSNull.null && ![_journal writeArtifact:oldImages[role]
                                                             named:HGCSlot(@"old", role)
                                                             error:error])
      return NO;
  for (NSString *role in HGCPublications())
    if (![_journal writeArtifact:newImages[role] named:HGCSlot(@"new", role) error:error])
      return NO;
  if (![self prepareDirectories:error])
    return NO;
  for (NSString *role in HGCLocks())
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
- (BOOL)privateInventory:(NSDictionary *)manifest error:(NSError **)error {
  NSMutableSet *names =
      [NSMutableSet setWithArray:@[ @".", @"..", @"lease", @"manifest.json", @"manifest.tmp" ]];
  for (NSString *role in _state[@"locks"])
    if (!_state[@"locks"][role][@"cleanup"])
      [names addObject:HGCSlot(@"lock", role)];
  for (NSString *role in _state[@"publications"])
    if (!_state[@"publications"][role][@"cleanup"])
      [names addObject:HGCSlot(@"publish", role)];
  NSMutableSet *images = [NSMutableSet set];
  for (NSString *role in _paths)
    if (_manifest[@"plan"][@"preimages"][role] != NSNull.null)
      [images addObject:HGCSlot(@"old", role)];
  for (NSString *role in HGCPublications())
    [images addObject:HGCSlot(@"new", role)];
  for (NSDictionary *record in manifest[@"artifacts"]) {
    NSString *name = record[@"name"];
    NSString *phase = manifest[@"artifactProgress"][name];
    if (![images containsObject:name] ||
        (_state[@"ready"] && ![_state[@"phase"] isEqual:@"complete"] && ![phase isEqual:@"ready"]))
      return HGCFail(error, @"Unexpected commit image evidence");
    [images removeObject:name];
    if (![phase isEqual:@"cleaned"]) {
      [names addObject:name];
      struct stat st;
      if (fstatat(_journal.transactionFD, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW)) {
        if (errno != ENOENT || ![phase isEqual:@"cleanup"])
          return HGCFail(error, @"Commit image inode missing");
      } else if (!S_ISREG(st.st_mode) || st.st_nlink != 1 || !HNGUnsignedMatches(record[@"ino"], st.st_ino) ||
                 !HNGUnsignedMatches(record[@"dev"], (unsigned long long)st.st_dev))
        return HGCFail(error, @"Commit image inode replaced");
    }
  }
  if (_state[@"ready"] && images.count)
    return HGCFail(error, @"Missing durable commit images");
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

- (NSDictionary *)inspect:(NSError **)error {
  NSError *failure = nil;
  NSDictionary *layout = nil;
  @autoreleasepool {
    layout = [self inspectMetadata:&failure];
  }
  if (!layout && error)
    *error = failure ?: HNGPathError(EINVAL, @"Commit evidence is invalid");
  return layout;
}
- (NSDictionary *)inspectMetadata:(NSError **)error {
  NSDictionary *manifest = [_journal readState:error];
  if (!manifest || ![HGCProgress(manifest) isEqual:_state] || ![self privateInventory:manifest error:error]) {
    HGCFail(error, @"Commit evidence changed");
    return nil;
  }
  if ([_state[@"phase"] isEqual:@"complete"])
    return @{};
  if (![self directoriesBound:error] || !HGCNoOperation(_journal.gitFD, error))
    return nil;
  NSMutableDictionary *locked = [NSMutableDictionary dictionary], *published = [NSMutableDictionary dictionary];
  BOOL ready = _state[@"ready"] != nil;
  for (NSString *role in HGCLocks()) {
    NSDictionary *liveID = nil, *privateID = nil;
    id live = HGCLiveRead(_journal.gitFD, HGCLockPath(_paths, role), &liveID, error);
    id scratch = HGCRead(_journal.transactionFD, HGCSlot(@"lock", role), &privateID, error);
    NSDictionary *w = _state[@"locks"][role];
    if (!live || !scratch ||
        (live != NSNull.null && (!ready || w[@"cleanup"] || !HGCOwns(liveID, w[@"owner"]) || [live length])) ||
        (scratch != NSNull.null && (!HGCOwns(privateID, w[@"owner"]) || [scratch length] || w[@"cleanup"] ||
                                    (w[@"acquired"] && !w[@"retiring"]))) ||
        (live != NSNull.null && scratch != NSNull.null) ||
        (live == NSNull.null && scratch == NSNull.null && w && !w[@"retiring"])) {
      HGCFail(error, @"Missing, replaced, or foreign Git lock retained");
      return nil;
    }
    locked[role] = @(live != NSNull.null);
  }
  for (NSString *role in _paths) {
    NSDictionary *liveID = nil, *privateID = nil;
    id live = HGCLiveRead(_journal.gitFD, _paths[role], &liveID, error);
    id originalID = manifest[@"plan"][@"preimages"][role];
    if (!live)
      return nil;
    id old = ready && originalID != NSNull.null ? [_journal readArtifactNamed:HGCSlot(@"old", role) error:error]
                                                : originalID;
    if (!old)
      return nil;
    BOOL same = [liveID isEqual:originalID] && (!ready || [live isEqual:old]);
    BOOL target = [HGCPublications() containsObject:role];
    if (!target) {
      if (same)
        continue;
      HGCFail(error, @"Guarded Git metadata changed");
      return nil;
    }
    NSDictionary *w = _state[@"publications"][role];
    id scratch = HGCRead(_journal.transactionFD, HGCSlot(@"publish", role), &privateID, error);
    if (!scratch)
      return nil;
    NSData *image = ready ? [_journal readArtifactNamed:HGCSlot(@"new", role) error:error] : nil;
    if (ready && !image)
      return nil;
    if (ready && [role isEqual:@"ref"] &&
        ![image isEqual:HGCBytes([manifest[@"plan"][@"commitOID"] stringByAppendingString:@"\n"])]) {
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
      if (hasSource || (scratch == NSNull.null && (!w || w[@"retiring"]))) {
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
  NSString *phase = _state[@"phase"];
  if (([phase isEqual:@"abandon"] && any) || ([phase isEqual:@"cleanup"] && gap)) {
    HGCFail(error, @"Commit cleanup disposition changed");
    return nil;
  }
  if ([phase isEqual:@"staged"] && any)
    for (NSString *role in HGCLocks())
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
  for (NSString *role in HGCLocks()) {
    NSDictionary *layout = [self inspect:error];
    if (!layout)
      return NO;
    NSString *path = HGCLockPath(_paths, role), *slot = HGCSlot(@"lock", role);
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
  for (NSString *lock in HGCLocks())
    if (![layout[@"locks"][lock] boolValue])
      return HGCFail(error, @"Commit publication requires all exclusive locks");
  NSString *path = _paths[role], *slot = HGCSlot(@"publish", role);
  int parent = [self parent:path error:error];
  if (parent < 0)
    return NO;
  // Atomic swap retains the displaced preimage (no gap in the live ref or
  // index); exclusive creation is used for packed-only refs and absent logs.
  id expected = _manifest[@"plan"][@"preimages"][role];
  BOOL already = [layout[@"published"][role] boolValue];
  BOOL moved =
      already || (HGCNamedFile(_journal.transactionFD, slot, _state[@"publications"][role][@"owner"], NO) &&
                  HGCNamedFile(parent, path.lastPathComponent, expected, YES) &&
                  renameatx_np(_journal.transactionFD, slot.fileSystemRepresentation, parent,
                               path.lastPathComponent.fileSystemRepresentation,
                               expected == NSNull.null ? RENAME_EXCL : RENAME_SWAP) == 0);
  BOOL ok = moved && !fsync(parent) && !fsync(_journal.transactionFD);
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
- (BOOL)retire:(NSString *)kind role:(NSString *)role error:(NSError **)error {
  NSMutableDictionary *w = [_state[kind][role] mutableCopy];
  if (!w || w[@"cleanup"])
    return YES;
  w[@"retiring"] = @YES;
  if (![self update:kind role:role witness:w error:error])
    return NO;
  NSDictionary *layout = [self inspect:error];
  if (!layout)
    return NO;
  BOOL lock = [kind isEqual:@"locks"];
  NSString *slot = HGCSlot(lock ? @"lock" : @"publish", role);
  id owner = w[@"owner"];
  if (lock) {
    NSString *path = HGCLockPath(_paths, role);
    if ([layout[@"locks"][role] boolValue]) {
      int parent = [self parent:path error:error];
      if (parent < 0)
        return NO;
      // Quarantine before unlinking; a racing name replacement is never
      // removed on the basis of its path, even if its contents are identical.
      BOOL ok = HGCNamedFile(parent, path.lastPathComponent, owner, NO) &&
                renameatx_np(parent, path.lastPathComponent.fileSystemRepresentation, _journal.transactionFD,
                             slot.fileSystemRepresentation, RENAME_EXCL) == 0 &&
                !fsync(parent) && !fsync(_journal.transactionFD);
      close(parent);
      if (!ok || ![self audit:error])
        return HGCFail(error, @"Commit lock retirement is ambiguous");
    } else if ([self directoryOwner:path.stringByDeletingLastPathComponent] != NSNull.null) {
      // Replay may observe a rename before its directory sync completed.
      int parent = [self parent:path error:error];
      if (parent < 0)
        return NO;
      BOOL ok = !fsync(parent);
      close(parent);
      if (!ok)
        return HGCFail(error, @"Cannot flush retiring lock directory");
    }
  } else if ([layout[@"published"][role] boolValue]) {
    owner = _manifest[@"plan"][@"preimages"][role];
  }
  NSDictionary *actual = nil;
  id bytes = HGCRead(_journal.transactionFD, slot, &actual, error);
  if (!bytes || (bytes != NSNull.null && !HGCOwns(actual, owner)) || ![_journal validateFence:error] ||
      !HGCNamedFile(_journal.transactionFD, slot, actual, YES) ||
      (bytes != NSNull.null && unlinkat(_journal.transactionFD, slot.fileSystemRepresentation, 0)) ||
      fsync(_journal.transactionFD))
    return HGCFail(error, @"Cannot remove a verified private commit image");
  w[@"cleanup"] = @YES;
  return [self update:kind role:role witness:w error:error];
}
- (BOOL)finish:(NSString *)phase error:(NSError **)error {
  if (![_state[@"phase"] isEqual:phase] && ![self phase:phase error:error])
    return NO;
  if (![self audit:error])
    return NO;
  if (_checkpoint && [phase isEqual:@"cleanup"])
    _checkpoint(@"commit-cleanup", @"");
  for (NSString *role in HGCPublications())
    if (![self retire:@"publications" role:role error:error])
      return NO;
  for (NSString *role in [HGCLocks() reverseObjectEnumerator])
    if (![self retire:@"locks" role:role error:error])
      return NO;
  return [self audit:error] && [self phase:@"complete" error:error] && [_journal finalizeCompleted:error];
}
- (BOOL)publishPrepared:(HoliPreparedGitTree *)prepared native:(HoliNativeGit *)native error:(NSError **)error {
  if (_checkpoint)
    _checkpoint(@"commit-journal", @"");
  if (![prepared validateWorkingCopyWithError:error] || ![self acquireLocks:error])
    return NO;
  NSData *index = [_journal readArtifactNamed:@"new-index" error:error];
  if (!index || !HGCVerifyObjects(native, _manifest[@"root"], _manifest[@"plan"], index, error) ||
      ![prepared validateWorkingCopyWithError:error] || ![prepared closeWithError:error])
    return NO;
  for (NSString *role in HGCPublications())
    if (![self publish:role error:error])
      return NO;
  return [self finish:@"cleanup" error:error];
}

typedef struct {
  git_odb *odb;
  NSUInteger visits;
} HGCTreeCheck;
static int HGCVerifyTreeEntry(const char *prefix, const git_tree_entry *entry, void *payload) {
  HGCTreeCheck *check = payload;
  if (++check->visits > 20000 || strlen(prefix) > 4096)
    return GIT_EUSER;
  git_filemode_t mode = git_tree_entry_filemode(entry);
  if (mode == GIT_FILEMODE_TREE)
    return 0;
  if (mode != GIT_FILEMODE_BLOB && mode != GIT_FILEMODE_BLOB_EXECUTABLE)
    return GIT_EUSER;
  size_t size;
  git_object_t type;
  return !git_odb_read_header(&size, &type, check->odb, git_tree_entry_id(entry)) && type == GIT_OBJECT_BLOB &&
                 size <= 64 * 1024 * 1024
             ? 0
             : GIT_EUSER;
}

// This re-opens only an isolated metadata snapshot, never a live index or
// working directory. Rebuilding the private index tree checks replay's exact
// index image even when a previous process published the ref but died first.
static BOOL HGCVerifyObjects(HoliNativeGit *native, NSString *root, NSDictionary *plan, NSData *index,
                             NSError **error) {
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo)
    return NO;
  git_oid commitOID, parentOID, treeOID;
  git_commit *commit = NULL, *parent = NULL;
  git_tree *tree = NULL;
  git_odb *odb = NULL;
  git_index *parsed = NULL;
  git_odb_object *raw = NULL;
  git_oid calculated;
  BOOL valid =
      !git_oid_fromstr(&commitOID, [plan[@"commitOID"] UTF8String]) &&
      !git_oid_fromstr(&parentOID, [plan[@"parentOID"] UTF8String]) &&
      !git_oid_fromstr(&treeOID, [plan[@"treeOID"] UTF8String]) && !git_repository_odb(&odb, repo) &&
      !git_odb_read(&raw, odb, &commitOID) && git_odb_object_type(raw) == GIT_OBJECT_COMMIT &&
      !git_odb_hash(&calculated, git_odb_object_data(raw), git_odb_object_size(raw), GIT_OBJECT_COMMIT) &&
      git_oid_equal(&calculated, &commitOID) && !git_commit_lookup(&commit, repo, &commitOID) &&
      git_commit_parentcount(commit) == 1 && git_oid_equal(git_commit_parent_id(commit, 0), &parentOID) &&
      git_oid_equal(git_commit_tree_id(commit), &treeOID) && !git_tree_lookup(&tree, repo, &treeOID) &&
      !git_commit_lookup(&parent, repo, &parentOID);
  NSString *indexPath = [snapshot.path stringByAppendingPathComponent:@"commit-index-image"];
  if (valid && index) {
    HGCTreeCheck check = {odb, 0};
    valid = !git_tree_walk(tree, GIT_TREEWALK_PRE, HGCVerifyTreeEntry, &check) &&
            [index writeToFile:indexPath options:0 error:error] &&
            !git_index_open(&parsed, indexPath.fileSystemRepresentation) && !git_index_has_conflicts(parsed) &&
            git_index_entrycount(parsed) <= 10000 && !git_index_write_tree_to(&calculated, parsed, repo) &&
            git_oid_equal(&calculated, &treeOID);
  }
  git_index_free(parsed);
  git_odb_object_free(raw);
  git_odb_free(odb);
  git_tree_free(tree);
  git_commit_free(parent);
  git_commit_free(commit);
  git_repository_free(repo);
  BOOL closed = [snapshot closeWithError:error];
  return (valid && closed) || HGCFail(error, @"Installed commit or its exact parent/tree is unavailable");
}
- (BOOL)recoverWithGit:(HoliNativeGit *)native root:(NSString *)root error:(NSError **)error {
  NSDictionary *layout = [self inspect:error];
  if (!layout)
    return NO;
  if ([_state[@"phase"] isEqual:@"complete"])
    return [_journal finalizeCompleted:error];
  // No working files are read during recovery. If no branch was published,
  // discard the transaction and let the next capture see the newest work.
  if (![layout[@"published"][@"ref"] boolValue])
    return [self finish:@"abandon" error:error];
  if ([_state[@"phase"] isEqual:@"cleanup"])
    return [self finish:@"cleanup" error:error];
  NSData *index = [_journal readArtifactNamed:@"new-index" error:error];
  if (!index || !HGCVerifyObjects(native, root, _manifest[@"plan"], index, error))
    return NO;
  for (NSString *role in HGCPublications())
    if (![self publish:role error:error])
      return NO;
  return [self finish:@"cleanup" error:error];
}
@end

static NSString *HGCCreateCommit(HoliPreparedGitTree *prepared, NSDictionary *metadata, NSString **actor,
                                 NSError **error) {
  git_oid parentID, treeID, oid;
  git_tree *tree = NULL;
  git_commit *parent = NULL;
  git_signature *sig = NULL;
  git_repository *repo = prepared.repository;
  NSString *name = metadata[@"author"][@"name"], *email = metadata[@"author"][@"email"];
  int rc = git_oid_fromstr(&parentID, [prepared.result[@"parentOID"] UTF8String]);
  if (!rc)
    rc = git_oid_fromstr(&treeID, [prepared.result[@"treeOID"] UTF8String]);
  if (!rc)
    rc = git_commit_lookup(&parent, repo, &parentID);
  if (!rc)
    rc = git_tree_lookup(&tree, repo, &treeID);
  if (!rc)
    rc = git_signature_now(&sig, name.UTF8String, email.UTF8String);
  if (!rc && (strcmp(sig->name, name.UTF8String) || strcmp(sig->email, email.UTF8String)))
    rc = GIT_EINVALIDSPEC;
  const git_commit *parents[] = {parent};
  if (!rc)
    rc = git_commit_create(&oid, repo, NULL, sig, sig, NULL, [metadata[@"message"] UTF8String], tree, 1,
                           parents);
  if (!rc) {
    int offset = sig->when.offset, magnitude = abs(offset);
    *actor = [NSString stringWithFormat:@"%@ <%@> %lld %c%02d%02d", name, email, (long long)sig->when.time,
                                        offset < 0 ? '-' : '+', magnitude / 60, magnitude % 60];
  }
  git_signature_free(sig);
  git_tree_free(tree);
  git_commit_free(parent);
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

@implementation HoliNativeGit (WorkingCopyCommit)
- (BOOL)commitRecoveryPending:(NSString *)root error:(NSError **)error {
  NSError *failure = nil;
  NSDictionary *inventory = [HoliGitIntegrationJournal commitInventoryAtRoot:root error:&failure];
  if (inventory[@"proof"] && !HGCProgress(inventory[@"proof"]))
    HGCFail(&failure, @"Invalid commit reclamation plan");
  if (inventory[@"path"]) {
    HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openCommitAtPath:inventory[@"path"]
                                                                                    readOnly:YES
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
  NSDictionary *inventory = [HoliGitIntegrationJournal commitInventoryAtRoot:root error:error];
  BOOL ok = inventory != nil;
  if (inventory[@"proof"]) {
    ok = HGCProgress(inventory[@"proof"]) != nil &&
         [HoliGitIntegrationJournal resumeCommitReclamationAtRoot:root checkpoint:checkpoint error:error];
  } else if (inventory[@"path"]) {
    HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openCommitAtPath:inventory[@"path"]
                                                                                    readOnly:NO
                                                                                       error:error];
    HGCTransaction *txn = journal ? [[HGCTransaction alloc] initWithJournal:journal error:error] : nil;
    txn.checkpoint = checkpoint;
    journal.checkpoint = checkpoint;
    ok = txn && [txn recoverWithGit:self root:root error:error];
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
  NSDictionary *metadata = HGCMetadata(metadataJSON);
  if (!metadata || !HGCRemote(remote) || !HGCBranch(branch) || !HGCString(root, PATH_MAX - 1) || !policy) {
    HGCFail(error, @"Invalid native commit identity, actor, or message");
    return nil;
  }
  NSString *canonical = [self canonicalRoot:root error:error];
  if (!canonical)
    return nil;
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
  int rootFD = open(canonical.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  int gitFD = rootFD >= 0 ? openat(rootFD, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  HoliPreparedGitTree *prepared = nil;
  HoliGitIntegrationJournal *journal = nil;
  NSDictionary *result = nil;
  BOOL journalStarted = NO;
  do {
    NSDictionary *paths = HGCPaths(branch);
    NSDictionary *before = gitFD >= 0 ? HGCCaptureMetadata(gitFD, paths, error) : nil;
    if (!before || !HGCBinding(canonical, rootFD, gitFD, error))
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
    NSString *actor = nil, *commit = HGCCreateCommit(prepared, metadata, &actor, error);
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
        ![prepared installNewObjectsWithError:error] || !HGCVerifyObjects(self, canonical, plan, nil, error))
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
        ![txn publishPrepared:prepared native:self error:error])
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
