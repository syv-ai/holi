#import "HoliGitCommitInternal.h"
#import "HoliGitIntegration.h"
#import "HoliGitIntegrationJournal.h"
#import "HoliGitIntegrationFiles.h"
#import "HoliGitSafety.h"
#import "HoliManagedIdentity.h"
#import <sys/stat.h>
#import <fcntl.h>
#import <unistd.h>
#import <dirent.h>
#import <errno.h>
#import <stdio.h>

static const NSUInteger HGIMetadataLimit = 16 * 1024 * 1024;
static BOOL HGIWrapFailure(NSError **error, NSString *transaction);
static void HGIInitialize(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{ git_libgit2_init(); });
}
static BOOL HGIFailure(NSError **error, NSString *reason) {
  if (error) *error = [NSError errorWithDomain:@"HoliGitIntegration" code:EBUSY
    userInfo:@{NSLocalizedDescriptionKey:reason}];
  return NO;
}
static NSDictionary *HGIIdentity(struct stat s) {
  return @{@"dev":@((unsigned long long)s.st_dev), @"ino":@((unsigned long long)s.st_ino), @"type":@(s.st_mode & S_IFMT)};
}
static BOOL HGIMatches(struct stat s, id identity) {
  return [identity isKindOfClass:NSDictionary.class] &&
    [identity[@"dev"] isKindOfClass:NSNumber.class] && [identity[@"ino"] isKindOfClass:NSNumber.class] &&
    [identity[@"type"] isKindOfClass:NSNumber.class] &&
    HNGUnsignedMatches(identity[@"dev"], (unsigned long long)s.st_dev) &&
    HNGUnsignedMatches(identity[@"ino"], s.st_ino) &&
    HNGUnsignedMatches(identity[@"type"], s.st_mode & S_IFMT);
}
static BOOL HGIString(id value) {
  return [value isKindOfClass:NSString.class] && [value length] > 0 && [value length] <= 4096 &&
    [value UTF8String] && strlen([value UTF8String]) == [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
}
static BOOL HGIInode(id value, unsigned int type) {
  return [value isKindOfClass:NSDictionary.class] && [value[@"dev"] isKindOfClass:NSNumber.class] &&
    [value[@"ino"] isKindOfClass:NSNumber.class] && [value[@"type"] isKindOfClass:NSNumber.class] &&
    HNGParseUnsigned(value[@"dev"], ULLONG_MAX, NULL) && HNGParseUnsigned(value[@"ino"], ULLONG_MAX, NULL) &&
    HNGUnsignedMatches(value[@"type"], type);
}
static BOOL HGIName(id name) {
  if (![name isKindOfClass:NSString.class] || ![name length] || [name isEqual:@"."] || [name isEqual:@".."] || [name containsString:@"/"]) return NO;
  return [name UTF8String] && strlen([name UTF8String]) == [name lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
}
static BOOL HGIPath(id path) {
  if (![path isKindOfClass:NSString.class] || ![path length] || [path lengthOfBytesUsingEncoding:NSUTF8StringEncoding] >= PATH_MAX) return NO;
  for (NSString *part in [path componentsSeparatedByString:@"/"]) if (!HGIName(part)) return NO;
  return YES;
}
static BOOL HGIWorkingPath(id path) {
  NSArray *parts = nil;
  if (!HGIPath(path) || !HNGPathParts(path,&parts)) return NO;
  for (NSString *part in parts) {
    NSString *folded = [part precomposedStringWithCanonicalMapping].lowercaseString;
    while ([folded hasSuffix:@"."] || [folded hasSuffix:@" "]) folded = [folded substringToIndex:folded.length - 1];
    if ([folded isEqual:@".git"]) return NO;
  }
  return YES;
}
static int HGIRoot(NSString *root, NSError **error) {
  if (!HGIString(root) || !root.isAbsolutePath ||
      ![root isEqual:[NSString pathWithComponents:root.pathComponents]]) { errno = EINVAL; HGIFailure(error,@"Invalid canonical root"); return -1; }
  int fd = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  for (NSString *part in root.pathComponents) {
    if ([part isEqual:@"/"]) continue;
    if (!HGIName(part)) { if (fd >= 0) close(fd); errno = EINVAL; HGIFailure(error,@"Invalid root name"); return -1; }
    int next = fd >= 0 ? openat(fd, part.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
    int saved = errno; if (fd >= 0) close(fd); fd = next;
    if (fd < 0) { errno = saved; if (saved != ENOENT) HGIFailure(error,@"Unsafe or unavailable root"); return -1; }
  }
  return fd;
}
static BOOL HGIMetadataGeneration(struct stat a, struct stat b) {
  return S_ISREG(a.st_mode) && a.st_nlink == 1 && HGIMatches(a,HGIIdentity(b)) &&
    a.st_size == b.st_size && a.st_mode == b.st_mode && a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
    a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
    a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec;
}
static id HGIReadGeneration(int parent, NSString *name, NSDictionary **identity, struct stat *generation, NSError **error) {
  struct stat named, before, after;
  if (fstatat(parent,name.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW)) {
    if (errno == ENOENT) { if (identity) *identity = (id)NSNull.null; return NSNull.null; }
    HGIFailure(error,@"Cannot inspect metadata"); return nil;
  }
  if (!S_ISREG(named.st_mode) || named.st_nlink != 1 || named.st_size < 0 || (unsigned long long)named.st_size > HGIMetadataLimit) { HGIFailure(error,@"Unsafe or oversized metadata"); return nil; }
  int fd = openat(parent,name.fileSystemRepresentation,O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0 || fstat(fd,&before) || !HGIMatches(before,HGIIdentity(named))) { if (fd >= 0) close(fd); HGIFailure(error,@"Metadata changed while opening"); return nil; }
  NSMutableData *data = [NSMutableData data]; uint8_t buffer[16384]; BOOL ok = YES;
  while (ok) {
    ssize_t n = read(fd,buffer,sizeof(buffer));
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) { ok = NO; break; }
    if (!n) break;
    if (data.length + (NSUInteger)n > HGIMetadataLimit) { ok = NO; break; }
    [data appendBytes:buffer length:(NSUInteger)n];
  }
  ok = ok && !fstat(fd,&after) && HGIMetadataGeneration(after,before) && data.length == (NSUInteger)before.st_size &&
    !fstatat(parent,name.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW) && HGIMetadataGeneration(named,after);
  close(fd);
  if (!ok) { HGIFailure(error,@"Metadata changed while reading"); return nil; }
  if (identity) *identity = HGIIdentity(after);
  if (generation) *generation = after;
  return data;
}
static id HGIRead(int parent, NSString *name, NSDictionary **identity, NSError **error) {
  return HGIReadGeneration(parent,name,identity,NULL,error);
}
static NSData *HGIJSON(id object, NSError **error) {
  return [NSJSONSerialization dataWithJSONObject:object options:NSJSONWritingSortedKeys error:error];
}
static BOOL HGIExpectedIdentity(NSDictionary *expected, NSDictionary *actual) {
  if (![expected isKindOfClass:NSDictionary.class] || expected.count != 3) return NO;
  for (NSString *key in @[@"remote",@"branch",@"nativeId"])
    if (![expected[key] isKindOfClass:NSString.class] || ![expected[key] isEqual:actual[key]]) return NO;
  return YES;
}
static NSDictionary *HGIAuthorizationPlan(NSDictionary *plan) {
  NSMutableDictionary *result = [NSMutableDictionary dictionary];
  for (NSString *key in @[@"identity",@"outcome",@"headOid",@"targetOid",@"oldEntries",@"newEntries",@"requiredPaths",@"incomingOid",@"baseOid",@"baseEntries",@"incomingEntries",@"version",@"kind",@"conflicts",@"cleanEntries",@"stagedIndex"])
    if (plan[key]) result[key] = plan[key];
  if ([plan[@"version"] isEqual:@2] && plan[@"preexistingPaths"]) result[@"preexistingPaths"] = plan[@"preexistingPaths"];
  return result;
}
static NSArray *HGIAuthorize(NSDictionary *plan, HoliGitIntegrationAuthorizer authorize, NSError **error) {
  if (!authorize || ![plan isKindOfClass:NSDictionary.class] || ![plan[@"requiredPaths"] isKindOfClass:NSArray.class] ||
      ![plan[@"oldEntries"] isKindOfClass:NSDictionary.class] || ![plan[@"newEntries"] isKindOfClass:NSDictionary.class]) { HGIFailure(error,@"Missing integration authorization plan"); return nil; }
  NSData *json = HGIJSON(plan,error);
  NSDictionary *copy = json ? [NSJSONSerialization JSONObjectWithData:json options:0 error:error] : nil;
  if (!copy) return nil;
  NSArray *paths = authorize(copy);
  if (![paths isKindOfClass:NSArray.class]) { HGIFailure(error,@"Integration authorization denied"); return nil; }
  for (id path in paths) if (!HGIWorkingPath(path)) { HGIFailure(error,@"Invalid authorized path"); return nil; }
  NSSet *set = [NSSet setWithArray:paths];
  if (set.count != paths.count || ![set isEqual:[NSSet setWithArray:plan[@"requiredPaths"]]]) { HGIFailure(error,@"Authorization must name exactly the planned paths"); return nil; }
  return [paths copy];
}

static BOOL HGIOid(id value) {
  git_oid oid;
  return [value isKindOfClass:NSString.class] && [value length] == 40 && [value UTF8String] && git_oid_fromstr(&oid,[value UTF8String]) == 0;
}
static BOOL HGIEntry(id value) {
  if (value == NSNull.null) return YES;
  return [value isKindOfClass:NSDictionary.class] && HGIOid(value[@"oid"]) &&
    [value[@"mode"] isKindOfClass:NSNumber.class] && ([value[@"mode"] intValue] == 33188 || [value[@"mode"] intValue] == 33261);
}
static BOOL HGIDurablePlan(id plan, NSDictionary *manifest) {
  if (![plan isKindOfClass:NSDictionary.class] || (![plan[@"version"] isEqual:@1] && ![plan[@"version"] isEqual:@2]) ||
      ![plan[@"authorization"] isKindOfClass:NSDictionary.class] || ![plan[@"changes"] isKindOfClass:NSArray.class] ||
      ![plan[@"metadata"] isKindOfClass:NSArray.class] || ![plan[@"lockPaths"] isKindOfClass:NSArray.class] ||
      ![plan[@"publications"] isKindOfClass:NSArray.class]) return NO;
  NSDictionary *a = plan[@"authorization"], *identity = a[@"identity"];
  BOOL retained = [plan[@"version"] isEqual:@2];
  if (retained) {
    NSSet *keys = [NSSet setWithArray:@[@"identity",@"outcome",@"headOid",@"targetOid",@"oldEntries",@"newEntries",@"requiredPaths",@"incomingOid",@"baseOid",@"baseEntries",@"incomingEntries",@"version",@"kind",@"conflicts",@"cleanEntries",@"stagedIndex"]];
    NSSet *actualKeys = [NSSet setWithArray:a.allKeys];
    BOOL hasProvenance = a[@"preexistingPaths"] != nil;
    if ((! [actualKeys isEqual:keys] && !(hasProvenance && [actualKeys isEqual:[keys setByAddingObject:@"preexistingPaths"]])) || [a[@"headOid"] isEqual:a[@"incomingOid"]]) return NO;
    for (NSString *key in @[@"oldEntries",@"newEntries",@"baseEntries",@"incomingEntries"]) if (![a[key] isKindOfClass:NSDictionary.class]) return NO;
    if (![a[@"version"] isEqual:@2] || ![a[@"kind"] isEqual:@"retained-conflict"] ||
        ![a[@"outcome"] isEqual:@"retained-conflict"] || ![a[@"targetOid"] isEqual:a[@"headOid"]] ||
        ![a[@"conflicts"] isKindOfClass:NSArray.class] || ![a[@"conflicts"] count] ||
        ![a[@"cleanEntries"] isKindOfClass:NSDictionary.class] || ![a[@"stagedIndex"] isKindOfClass:NSString.class]) return NO;
    NSMutableSet *stages = [NSMutableSet set];
    for (id conflict in a[@"conflicts"]) {
      NSUInteger count = 0;
      if (![conflict isKindOfClass:NSDictionary.class] || [conflict count] != 3) return NO;
      for (NSString *side in @[@"base",@"ours",@"theirs"]) {
        id entry = conflict[side];
        if (entry == NSNull.null) continue;
        count++;
        NSString *inventory = [side isEqual:@"base"] ? @"baseEntries" : ([side isEqual:@"ours"] ? @"oldEntries" : @"incomingEntries");
        if (![entry isKindOfClass:NSDictionary.class] || !HGIWorkingPath(entry[@"path"]) || !HGIEntry(entry) ||
            ![a[inventory][entry[@"path"]] isEqual:@{@"oid":entry[@"oid"],@"mode":entry[@"mode"]}]) return NO;
        NSString *key = [side stringByAppendingFormat:@":%@",entry[@"path"]];
        if ([stages containsObject:key]) return NO;
        [stages addObject:key];
      }
      if (!count) return NO;
    }
  } else for (NSString *key in @[@"version", @"kind", @"conflicts", @"cleanEntries", @"stagedIndex"]) if (a[key]) return NO;
  if (![identity isKindOfClass:NSDictionary.class] || (![a[@"outcome"] isEqual:@"fast-forward"] && ![a[@"outcome"] isEqual:@"merged"] && !retained) ||
      !HGIOid(a[@"headOid"]) || !HGIOid(a[@"targetOid"]) || (!retained && [a[@"headOid"] isEqual:a[@"targetOid"]]) ||
      ![a[@"requiredPaths"] isKindOfClass:NSArray.class] || ![a[@"oldEntries"] isKindOfClass:NSDictionary.class] ||
      ![a[@"newEntries"] isKindOfClass:NSDictionary.class]) return NO;
  for (NSString *key in @[@"remote",@"branch",@"nativeId"]) if (![identity[key] isEqual:manifest[key]]) return NO;
  NSMutableSet *required = [NSMutableSet set];
  BOOL merged = [a[@"outcome"] isEqual:@"merged"] || retained;
  if (merged && (!HGIOid(a[@"incomingOid"]) || !HGIOid(a[@"baseOid"]) ||
      ![a[@"incomingEntries"] isKindOfClass:NSDictionary.class] || ![a[@"baseEntries"] isKindOfClass:NSDictionary.class])) return NO;
  NSArray *inventories = merged ? @[a[@"oldEntries"],a[@"newEntries"],a[@"baseEntries"],a[@"incomingEntries"]] : @[a[@"oldEntries"],a[@"newEntries"]];
  for (NSDictionary *inventory in inventories) {
    for (id path in inventory) {
      NSString *ancestor = [path isKindOfClass:NSString.class] ? [path stringByDeletingLastPathComponent] : nil;
      while (ancestor.length) { if (inventory[ancestor]) return NO; ancestor = [ancestor stringByDeletingLastPathComponent]; }
      if (!HGIWorkingPath(path) || !HGIEntry(inventory[path]) || inventory[path] == NSNull.null) return NO;
      [required addObject:path];
    }
  }
  if (retained) for (id path in a[@"cleanEntries"]) {
    if (!HGIWorkingPath(path) || !HGIEntry(a[@"cleanEntries"][path]) || a[@"cleanEntries"][path] == NSNull.null) return NO;
    [required addObject:path];
  }
  if (a[@"preexistingPaths"]) {
    id preexisting = a[@"preexistingPaths"];
    if (!retained || ![preexisting isKindOfClass:NSArray.class]) return NO;
    NSMutableSet *unique = [NSMutableSet set];
    for (id path in preexisting) if (!HGIWorkingPath(path) || [unique containsObject:path]) return NO; else [unique addObject:path];
  }
  for (id path in a[@"requiredPaths"]) if (!HGIWorkingPath(path)) return NO;
  if (required.count != [a[@"requiredPaths"] count] || ![required isEqual:[NSSet setWithArray:a[@"requiredPaths"]]]) return NO;
  NSMutableSet *changed = [NSMutableSet set];
  for (NSString *path in required) if (![(a[@"oldEntries"][path] ?: NSNull.null) isEqual:(a[@"newEntries"][path] ?: NSNull.null)]) [changed addObject:path];
  NSUInteger i = 0;
  for (id change in plan[@"changes"]) {
    if (![change isKindOfClass:NSDictionary.class] || !HGIPath(change[@"path"]) || ![changed containsObject:change[@"path"]] ||
        ![change[@"old"] isEqual:(a[@"oldEntries"][change[@"path"]] ?: NSNull.null)] ||
        ![change[@"new"] isEqual:(a[@"newEntries"][change[@"path"]] ?: NSNull.null)] ||
        ![change[@"newArtifact"] isEqual:[NSString stringWithFormat:@"new-%lu",(unsigned long)i]] ||
        ![change[@"oldSlot"] isEqual:[NSString stringWithFormat:@"old-%lu",(unsigned long)i]]) return NO;
    [changed removeObject:change[@"path"]]; i++;
  }
  if (changed.count) return NO;
  id permissions = plan[@"premergePermissions"];
  if (permissions) {
    NSDictionary *old = a[@"oldEntries"];
    if (!retained || ![permissions isKindOfClass:NSDictionary.class] || [permissions count] != old.count) return NO;
    for (NSString *path in old) {
      id value = permissions[path];
      unsigned long long parsed;
      if (![value isKindOfClass:NSNumber.class] || !HNGParseUnsigned(value,0777,&parsed) ||
          ((parsed & S_IXUSR) != 0) != [old[path][@"mode"] isEqual:@(GIT_FILEMODE_BLOB_EXECUTABLE)]) return NO;
    }
  }
  NSString *branch = manifest[@"branch"];
  if (!HGIPath(branch)) return NO;
  int validRef = 0; NSString *local = [@"refs/heads/" stringByAppendingString:branch];
  if (git_reference_name_is_valid(&validRef,local.UTF8String) || !validRef) return NO;
  NSString *tracking = [@"refs/remotes/origin/" stringByAppendingString:branch], *log = [@"logs/" stringByAppendingString:local];
  NSArray *paths = @[@"index",@"HEAD",@"config",@"packed-refs",local,tracking,@"holi-managed.json",log,@"logs/HEAD"];
  if ([plan[@"metadata"] count] != paths.count || [plan[@"lockPaths"] count] != paths.count || [plan[@"publications"] count] != (retained ? 1 : 4)) return NO;
  for (i = 0; i < paths.count; i++) {
    id guard = plan[@"metadata"][i];
    if (![guard isKindOfClass:NSDictionary.class] || ![guard[@"path"] isEqual:paths[i]] ||
        (guard[@"oldArtifact"] != NSNull.null && ![guard[@"oldArtifact"] isEqual:[NSString stringWithFormat:@"metadata-old-%lu",(unsigned long)i]]) ||
        ![plan[@"lockPaths"][i] isEqual:[paths[i] stringByAppendingString:@".lock"]]) return NO;
  }
  NSArray *publishPaths = @[@"index",local,log,@"logs/HEAD"];
  NSArray *suffixes = @[@"index",@"ref",@"branch-log",@"head-log"];
  for (i = 0; i < (retained ? 1 : 4); i++) {
    id p = plan[@"publications"][i]; NSString *suffix = suffixes[i];
    if (![p isKindOfClass:NSDictionary.class] || ![p[@"path"] isEqual:publishPaths[i]] ||
        ![p[@"newArtifact"] isEqual:[@"target-" stringByAppendingString:suffix]] ||
        ![p[@"scratch"] isEqual:[@"publish-" stringByAppendingString:suffix]] ||
        ![p[@"oldSlot"] isEqual:[@"displaced-" stringByAppendingString:suffix]]) return NO;
  }
  return YES;
}
static BOOL HGIResolutionEntries(id entries) {
  if (![entries isKindOfClass:NSDictionary.class] || [entries count] > 1000) return NO;
  NSMutableDictionary *names = [NSMutableDictionary dictionary];
  for (id path in entries) {
    id entry = entries[path];
    if (!HGIWorkingPath(path) || ![entry isKindOfClass:NSDictionary.class] || [entry count] != 2 || !HGIOid(entry[@"oid"]) ||
        ![entry[@"oid"] isEqual:[entry[@"oid"] lowercaseString]] || ![entry[@"mode"] isKindOfClass:NSNumber.class] ||
        (!HNGUnsignedMatches(entry[@"mode"],GIT_FILEMODE_BLOB) && !HNGUnsignedMatches(entry[@"mode"],GIT_FILEMODE_BLOB_EXECUTABLE))) return NO;
    NSString *prefix = path;
    while (prefix.length) {
      NSString *folded = prefix.precomposedStringWithCanonicalMapping.lowercaseString;
      if ((names[folded] && ![names[folded] isEqual:prefix]) || (entries[prefix] && ![prefix isEqual:path])) return NO;
      names[folded] = prefix;
      prefix = prefix.stringByDeletingLastPathComponent;
    }
  }
  return YES;
}
static NSDictionary *HGIResolutionAuthorization(NSDictionary *a, NSDictionary *entries) {
  return @{@"identity":a[@"identity"],@"oldEntries":@{},@"newEntries":entries,@"requiredPaths":entries.allKeys};
}
static NSSet *HGIResolutionScope(NSArray *paths, NSDictionary *entries) {
  NSMutableSet *scope = [NSMutableSet set];
  for (NSString *path in [paths arrayByAddingObjectsFromArray:entries.allKeys]) {
    NSString *prefix = path;
    while (prefix.length && ![scope containsObject:prefix]) {
      [scope addObject:prefix];
      prefix = prefix.stringByDeletingLastPathComponent;
    }
  }
  return scope;
}
static NSDictionary *HGIResolutionReceipt(NSDictionary *ack) {
  return @{@"acknowledgmentId":ack[@"id"],@"mergeId":ack[@"mergeId"],@"resultTreeOID":ack[@"treeOid"]};
}
static BOOL HGIResolutionEvidence(NSDictionary *manifest, id ack) {
  NSDictionary *a = manifest[@"plan"][@"authorization"];
  if (![manifest[@"plan"][@"version"] isEqual:@2] || ![ack isKindOfClass:NSDictionary.class] ||
      (ack[@"inverseVersion"] ? (![ack[@"inverseVersion"] isEqual:@2] || [ack count] != 12) : [ack count] != 11) ||
      !HGIString(ack[@"id"]) || ![[NSUUID alloc] initWithUUIDString:ack[@"id"]] || ![ack[@"mergeId"] isEqual:manifest[@"uuid"]] ||
      !HGIOid(ack[@"treeOid"]) || !HGIResolutionEntries(ack[@"entries"]) || !HGIInode(ack[@"indexIdentity"],S_IFREG) ||
      ![ack[@"witnesses"] isKindOfClass:NSDictionary.class]) return NO;
  for (NSString *key in @[@"headOid",@"incomingOid",@"baseOid"]) if (![ack[key] isEqual:a[key]]) return NO;
  NSDictionary *artifacts = @{@"beforeIndex":@"abort-before-",@"resultIndex":@"abort-after-"};
  for (NSString *key in artifacts) if (![ack[key] isEqual:[artifacts[key] stringByAppendingString:ack[@"id"]]]) return NO;
  NSSet *scope = HGIResolutionScope(a[@"requiredPaths"],ack[@"entries"]);
  for (id path in ack[@"witnesses"]) {
    id witness = ack[@"witnesses"][path];
    if (![scope containsObject:path] || !HGIInode(witness,ack[@"entries"][path] ? S_IFREG : S_IFDIR)) return NO;
    if (ack[@"entries"][path] && !HNGParseUnsigned(witness[@"permissions"],0777,NULL)) return NO;
  }
  for (id path in ack[@"entries"]) if (!ack[@"witnesses"][path]) return NO;
  return YES;
}
static NSArray *HGIResolutionInverseChanges(NSDictionary *a, NSDictionary *ack) {
  NSDictionary *entries = ack[@"entries"];
  NSString *prefix = ack[@"inverseVersion"] ? [@"ack-inverse-" stringByAppendingFormat:@"%@-",ack[@"id"]] : @"ack-inverse-";
  NSMutableSet *paths = [NSMutableSet setWithArray:[a[@"oldEntries"] allKeys]];
  NSSet *preexisting = [NSSet setWithArray:a[@"preexistingPaths"] ?: @[]];
  for (NSString *path in entries) {
    BOOL legacyOwned = !a[@"preexistingPaths"] && !a[@"oldEntries"][path] && !a[@"newEntries"][path];
    if (![preexisting containsObject:path] && !legacyOwned) [paths addObject:path];
  }
  NSMutableArray *inverse = [NSMutableArray array];
  for (NSString *path in [paths.allObjects sortedArrayUsingSelector:@selector(compare:)]) {
    id old = entries[path] ?: NSNull.null, new = a[@"oldEntries"][path] ?: NSNull.null;
    if ([old isEqual:new]) continue;
    NSUInteger i = inverse.count;
    [inverse addObject:@{@"path":path,@"old":old,@"new":new,
      @"newArtifact":[NSString stringWithFormat:@"%@new-%lu",prefix,(unsigned long)i],
      @"oldSlot":[NSString stringWithFormat:@"%@old-%lu",prefix,(unsigned long)i]}];
  }
  return inverse;
}
static BOOL HGICoordinatorShape(id progress) {
  if (!progress) return YES;
  if (![progress isKindOfClass:NSDictionary.class]) return NO;
  id c = progress[@"coordinator"]; if (!c) return YES;
  if (![c isKindOfClass:NSDictionary.class] || ![c[@"phase"] isKindOfClass:NSString.class]) return NO;
  for (NSString *key in @[@"directories",@"metadata",@"locks",@"publications"]) if (![c[key] isKindOfClass:NSDictionary.class]) return NO;
  for (id path in c[@"directories"]) if (!HGIPath(path) || !HGIInode(c[@"directories"][path],S_IFDIR)) return NO;
  for (id path in c[@"metadata"]) if (!HGIPath(path) || (c[@"metadata"][path] != NSNull.null && !HGIInode(c[@"metadata"][path],S_IFREG))) return NO;
  if (c[@"abortLocks"] && ![c[@"abortLocks"] isKindOfClass:NSDictionary.class]) return NO;
  for (NSString *group in @[@"locks",@"abortLocks"]) for (id path in c[group]) {
    id w = c[group][path];
    if (!HGIPath(path) || ![w isKindOfClass:NSDictionary.class] || !HGIName(w[@"scratch"]) || !HGIInode(w[@"identity"],S_IFREG)) return NO;
    for (NSString *key in @[@"acquired",@"cleanup"]) if (w[key] && ![w[key] isKindOfClass:NSNumber.class]) return NO;
  }
  for (id path in c[@"publications"]) {
    id w = c[@"publications"][path];
    if (!HGIPath(path) || ![w isKindOfClass:NSDictionary.class] || !HGIInode(w[@"sourceIdentity"],S_IFREG)) return NO;
    for (NSString *key in @[@"done",@"cleanup"]) if (w[key] && ![w[key] isKindOfClass:NSNumber.class]) return NO;
  }
  for (NSString *key in @[@"abortBeforeArtifact",@"abortAfterArtifact",@"abortSourceName",@"abortLockName",@"abortIndexIdentity",@"abortSourceIdentity",@"abortLockIdentity"])
    if (c[key] && !c[@"abortAttempt"]) return NO;
  if (c[@"abortIndexAbsent"] && ![c[@"abortIndexAbsent"] isKindOfClass:NSNumber.class]) return NO;
  if (c[@"abortAttempt"]) {
    if (!HGIString(c[@"abortAttempt"]) || ![[NSUUID alloc] initWithUUIDString:c[@"abortAttempt"]]) return NO;
    NSDictionary *names = @{@"abortBeforeArtifact":@"abort-before-",@"abortAfterArtifact":@"abort-after-",@"abortSourceName":@"abort-source-",@"abortLockName":@"abort-lock-"};
    for (NSString *key in names) if (![c[key] isEqual:[names[key] stringByAppendingString:c[@"abortAttempt"]]]) return NO;
  }
  for (NSString *key in @[@"abortIndexIdentity",@"abortSourceIdentity",@"abortLockIdentity"]) if (c[key] && !HGIInode(c[key],S_IFREG)) return NO;
  return YES;
}

static BOOL HGIProgressForPlan(NSDictionary *manifest) {
  if ((manifest[@"finalized"] && ![manifest[@"finalized"] isKindOfClass:NSNumber.class]) || !HGICoordinatorShape(manifest[@"progress"])) return NO;
  NSDictionary *c = manifest[@"progress"][@"coordinator"], *plan = manifest[@"plan"];
  if (!c) return ![manifest[@"finalized"] boolValue];
  NSString *phase = c[@"phase"];
  if (![@[@"preparing",@"staged",@"locked",@"files",@"metadata",@"committed",@"cleaning",@"complete",@"settling",@"settled",@"acknowledging",@"acknowledgment-cleanup",@"aborting",@"aborted",@"completing"] containsObject:phase]) return NO;
  if (c[@"abandoned"] && ![c[@"abandoned"] isKindOfClass:NSNumber.class]) return NO;
  BOOL retained = [plan[@"version"] isEqual:@2];
  if (!retained && [@[@"settling",@"settled",@"acknowledging",@"acknowledgment-cleanup",@"aborting",@"aborted",@"completing"] containsObject:phase]) return NO;
  BOOL settled = retained && [@[@"settling",@"settled",@"acknowledging",@"acknowledgment-cleanup",@"aborting",@"aborted",@"completing"] containsObject:phase];
  NSDictionary *ack = c[@"acknowledgment"];
  BOOL acknowledging = [@[@"acknowledging",@"acknowledgment-cleanup"] containsObject:phase];
  if (ack && (!(acknowledging || [@[@"settled",@"aborting",@"aborted",@"completing",@"complete"] containsObject:phase]) ||
      !HGIResolutionEvidence(manifest,ack))) return NO;
  if ([phase isEqual:@"completing"]) {
    if (!ack || c[@"abortAttempt"] || [manifest[@"progress"][@"fileDirection"] isEqual:@"inverse"] || !HGCValidateRetainedCommit(manifest)) return NO;
  } else if (c[@"completion"]) return NO;
  if (acknowledging && (!ack || ![c[@"abortAttempt"] isEqual:ack[@"id"]] ||
      ![c[@"abortSourceIdentity"] isEqual:ack[@"indexIdentity"]] || !HGIInode(c[@"abortIndexIdentity"],S_IFREG) ||
      [c[@"abortIndexAbsent"] boolValue] || [c[@"abortLocks"] count] != [plan[@"lockPaths"] count])) return NO;
  BOOL preparing = [phase isEqual:@"preparing"] || ([phase isEqual:@"complete"] && [c[@"abandoned"] boolValue]);
  BOOL committed = [@[@"committed",@"cleaning",@"complete"] containsObject:phase] && !preparing;
  committed = committed || settled;
  if ([manifest[@"finalized"] boolValue] && ![phase isEqual:@"complete"]) return NO;
  NSMutableSet *metadata = [NSMutableSet set], *publications = [NSMutableSet set];
  for (NSDictionary *guard in plan[@"metadata"]) {
    [metadata addObject:guard[@"path"]]; id old = c[@"metadata"][guard[@"path"]];
    if (old && ((old == NSNull.null) != (guard[@"oldArtifact"] == NSNull.null))) return NO;
  }
  if (!preparing && (![metadata isEqual:[NSSet setWithArray:[c[@"metadata"] allKeys]]] ||
      ![[NSSet setWithArray:plan[@"lockPaths"]] isEqual:[NSSet setWithArray:[c[@"locks"] allKeys]]])) return NO;
  if (c[@"abortLocks"]) {
    if (!retained || !c[@"abortAttempt"] || ![[NSSet setWithArray:[c[@"abortLocks"] allKeys]] isSubsetOfSet:[NSSet setWithArray:plan[@"lockPaths"]]]) return NO;
    NSUInteger number = 0;
    for (NSString *path in plan[@"lockPaths"]) {
      NSDictionary *w = c[@"abortLocks"][path];
      NSString *name = [path isEqual:@"index.lock"] ? c[@"abortLockName"] : [NSString stringWithFormat:@"abort-guard-%@-%lu",c[@"abortAttempt"],(unsigned long)number];
      if (w && (![w[@"scratch"] isEqual:name] || ([path isEqual:@"index.lock"] && ![w[@"identity"] isEqual:c[@"abortLockIdentity"]]))) return NO;
      number++;
    }
  }
  NSUInteger i = 0;
  for (NSString *path in plan[@"lockPaths"]) {
    NSDictionary *w = c[@"locks"][path];
    if (w && ![w[@"scratch"] isEqual:[NSString stringWithFormat:@"lock-%lu",(unsigned long)i]]) return NO;
    if (preparing && [w[@"acquired"] boolValue]) return NO;
    if (!preparing && ![phase isEqual:@"staged"] && ![w[@"acquired"] boolValue]) return NO;
    if ([w[@"cleanup"] boolValue] && !committed) return NO;
    if (([phase isEqual:@"complete"] || [@[@"settled",@"acknowledging",@"acknowledgment-cleanup",@"aborting",@"aborted",@"completing"] containsObject:phase]) && !preparing && ![w[@"cleanup"] boolValue]) return NO;
    i++;
  }
  for (NSDictionary *p in plan[@"publications"]) {
    NSString *path = p[@"path"]; [publications addObject:path]; NSDictionary *w = c[@"publications"][path];
    if (committed && ![w[@"done"] boolValue]) return NO;
    if ([w[@"cleanup"] boolValue] && !committed) return NO;
    if ([phase isEqual:@"complete"] && !preparing && ![w[@"cleanup"] boolValue]) return NO;
  }
  NSDictionary *progress = manifest[@"progress"];
  if (progress[@"fileDirection"] && ![@[@"forward",@"inverse"] containsObject:progress[@"fileDirection"]]) return NO;
  if (progress[@"inverseChanges"]) {
    if (!retained || ![progress[@"inverseChanges"] isKindOfClass:NSArray.class]) return NO;
    if (ack) {
      if (![progress[@"inverseChanges"] isEqual:HGIResolutionInverseChanges(plan[@"authorization"],ack)]) return NO;
    } else if ([progress[@"inverseChanges"] count] != [plan[@"changes"] count]) return NO;
    NSUInteger number = 0;
    for (NSDictionary *original in (ack ? @[] : plan[@"changes"])) {
      id inverse = progress[@"inverseChanges"][number];
      NSDictionary *expected = @{@"path":original[@"path"],@"old":original[@"new"],@"new":original[@"old"],
        @"newArtifact":[NSString stringWithFormat:@"inverse-new-%lu",(unsigned long)number],
        @"oldSlot":[NSString stringWithFormat:@"inverse-old-%lu",(unsigned long)number]};
      if (![inverse isEqual:expected]) return NO;
      number++;
    }
  }
  if ([c[@"abortIndexAbsent"] boolValue] && plan[@"metadata"][0][@"oldArtifact"] != NSNull.null) return NO;
  if ([phase isEqual:@"aborting"] || [phase isEqual:@"aborted"]) {
    if (!retained || !progress[@"inverseChanges"]) return NO;
    for (NSString *key in @[@"abortIndexIdentity",@"abortSourceIdentity",@"abortLockIdentity"]) if (!HGIInode(c[key],S_IFREG)) return NO;
  }
  return preparing || [publications isEqual:[NSSet setWithArray:[c[@"publications"] allKeys]]];
}
static BOOL HGIArtifactRecords(NSDictionary *manifest) {
  id records = manifest[@"artifacts"];
  if (![records isKindOfClass:NSArray.class] || [records count] > 1000 ||
      ![manifest[@"artifactProgress"] isKindOfClass:NSDictionary.class] ||
      ![manifest[@"artifactCleanup"] isKindOfClass:NSDictionary.class] ||
      ![manifest[@"owners"] isKindOfClass:NSDictionary.class]) return NO;
  for (id value in [manifest[@"artifactCleanup"] allValues]) if (![value isKindOfClass:NSNumber.class]) return NO;
  NSMutableSet *names = [NSMutableSet set]; NSUInteger total = 0;
  for (id record in records) {
    unsigned long long size;
    if (![record isKindOfClass:NSDictionary.class] || !HGIName(record[@"name"]) ||
        [@[@"manifest.json",@"manifest.tmp",@"lease"] containsObject:[record[@"name"] lowercaseString]] ||
        [names containsObject:[record[@"name"] lowercaseString]] ||
        ![@[@"writing",@"ready",@"cleanup",@"cleaned"] containsObject:manifest[@"artifactProgress"][record[@"name"]]] ||
        ![record[@"dev"] isKindOfClass:NSString.class] || !HNGParseUnsigned(record[@"dev"], ULLONG_MAX, NULL) ||
        ![record[@"ino"] isKindOfClass:NSString.class] || !HNGParseUnsigned(record[@"ino"], ULLONG_MAX, NULL) ||
        ![record[@"size"] isKindOfClass:NSNumber.class] || !HNGParseUnsigned(record[@"size"], HGIMetadataLimit, &size) ||
        ![record[@"sha256"] isKindOfClass:NSString.class] || [record[@"sha256"] length] != 64 ||
        (record[@"preclaimed"] && record[@"preclaimed"] != (__bridge id)kCFBooleanTrue)) return NO;
    [names addObject:[record[@"name"] lowercaseString]]; total += (NSUInteger)size;
  }
  NSDictionary *c = manifest[@"progress"][@"coordinator"], *ack = c[@"acknowledgment"];
  if (ack && ![@[@"aborted",@"complete"] containsObject:c[@"phase"]])
    for (NSString *key in @[@"beforeIndex",@"resultIndex"])
      if (![manifest[@"artifactProgress"][ack[key]] isEqual:@"ready"]) return NO;
  return total <= 128 * 1024 * 1024;
}

static BOOL HGIDirectoryGeneration(struct stat a, struct stat b) {
  return HGIMatches(a,HGIIdentity(b)) && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
    a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec && a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
    a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec;
}
static BOOL HGIReclamationPlan(NSDictionary *m) {
  return [m isKindOfClass:NSDictionary.class] && HGIDurablePlan(m[@"plan"],m) &&
    HGIProgressForPlan(m) && HGIArtifactRecords(m) && [m[@"finalized"] isEqual:@YES] &&
    [m[@"progress"][@"coordinator"][@"phase"] isEqual:@"complete"];
}
static NSArray *HGITransactions(NSString *root, NSError **error) {
  HGIInitialize();
  int r = HGIRoot(root,error); if (r < 0) return errno == ENOENT ? @[] : nil;
  struct stat rootFence, gitFence, baseFence;
  if (fstat(r,&rootFence)) { close(r); HGIFailure(error,@"Cannot fence recovery root"); return nil; }
  int g = openat(r,".git",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC); int saved = errno;
  BOOL gitFenced = g >= 0 && fstat(g,&gitFence) == 0; close(r);
  if (g < 0) { if (saved == ENOENT) return @[]; HGIFailure(error,@"Unsafe Git namespace"); return nil; }
  if (!gitFenced) { close(g); HGIFailure(error,@"Cannot fence Git namespace"); return nil; }
  NSError *proofError = nil;
  NSDictionary *proof = [HoliGitIntegrationJournal reclamationManifestAtRoot:root error:&proofError];
  if (proofError || (proof && !HGIReclamationPlan(proof))) {
    close(g); HGIFailure(error,@"Malformed or rebound reclamation proof"); return nil;
  }
  int b = openat(g,"holi-integration",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC); saved = errno; close(g);
  if (b < 0) { if (saved == ENOENT && !proof) return @[]; HGIFailure(error,@"Unsafe or missing proof transaction namespace"); return nil; }
  if (fstat(b,&baseFence)) { close(b); HGIFailure(error,@"Cannot fence transaction namespace"); return nil; }
  int scan = dup(b); DIR *dir = scan >= 0 ? fdopendir(scan) : NULL;
  if (!dir) { if (scan >= 0) close(scan); close(b); HGIFailure(error,@"Cannot enumerate transactions"); return nil; }
  NSMutableArray *result = [NSMutableArray array]; struct dirent *entry; BOOL ok = YES; NSUInteger count = 0;
  if (proof) [result addObject:@{@"path":[[root stringByAppendingPathComponent:@".git"] stringByAppendingPathComponent:@"holi-integration-reclaim.json"],@"manifest":proof,@"reclamation":@YES}];
  while (YES) {
    errno = 0; entry = readdir(dir); if (!entry) { if (errno) ok = NO; break; }
    NSString *name = [NSString stringWithUTF8String:entry->d_name];
    if ([name isEqual:@"."] || [name isEqual:@".."]) continue;
    if (++count > 4096 || ![name hasPrefix:@"txn-"] || ![[NSUUID alloc] initWithUUIDString:[name substringFromIndex:4]]) { ok = NO; break; }
    int d = openat(b,entry->d_name,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    struct stat heldDirectory, namedDirectory, lease, manifestStat;
    if (proof && [name isEqual:[@"txn-" stringByAppendingString:proof[@"uuid"]]]) {
      ok = d >= 0 && fstat(d,&heldDirectory) == 0 && HGIMatches(heldDirectory,proof[@"owners"][@"transaction"]) &&
        fstatat(b,entry->d_name,&namedDirectory,AT_SYMLINK_NOFOLLOW) == 0 && HGIDirectoryGeneration(heldDirectory,namedDirectory);
      if (d >= 0) close(d);
      if (!ok) break;
      continue;
    }
    BOOL directoryBound = d >= 0 && fstat(d,&heldDirectory) == 0 && fstatat(b,entry->d_name,&namedDirectory,AT_SYMLINK_NOFOLLOW) == 0 &&
      HGIMatches(namedDirectory,HGIIdentity(heldDirectory)) && fstatat(d,"lease",&lease,AT_SYMLINK_NOFOLLOW) == 0 && S_ISREG(lease.st_mode) && lease.st_nlink == 1 &&
      fstatat(d,"manifest.json",&manifestStat,AT_SYMLINK_NOFOLLOW) == 0 && manifestStat.st_size >= 2 && manifestStat.st_size <= 65536;
    id bytes = directoryBound ? HGIRead(d,@"manifest.json",NULL,error) : nil;
    NSDictionary *m = [bytes isKindOfClass:NSData.class] && [bytes length] <= 65536 ? [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil] : nil;
    NSString *path = [[[root stringByAppendingPathComponent:@".git"] stringByAppendingPathComponent:@"holi-integration"] stringByAppendingPathComponent:name];
    struct stat rs, gs; int rr = HGIRoot(root,error), gg = rr >= 0 ? openat(rr,".git",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
    NSDictionary *identity = [[HoliManagedIdentity new] readIdentityAtRoot:root error:error];
    BOOL bound = [m isKindOfClass:NSDictionary.class] && [m[@"version"] isEqual:@1] && [m[@"root"] isEqual:root] &&
      HGIString(m[@"rootDev"]) && HGIString(m[@"rootIno"]) && HGIString(m[@"gitDev"]) && HGIString(m[@"gitIno"]) &&
      HGIString(m[@"nativeId"]) && HGIString(m[@"remote"]) && HGIString(m[@"branch"]) &&
      [m[@"uuid"] isEqual:[name substringFromIndex:4]] && rr >= 0 && gg >= 0 && fstat(rr,&rs) == 0 && fstat(gg,&gs) == 0 &&
      HNGUnsignedMatches(m[@"rootDev"], (unsigned long long)rs.st_dev) && HNGUnsignedMatches(m[@"rootIno"], rs.st_ino) &&
      HNGUnsignedMatches(m[@"gitDev"], (unsigned long long)gs.st_dev) && HNGUnsignedMatches(m[@"gitIno"], gs.st_ino);
    for (NSString *key in @[@"remote",@"branch",@"nativeId"]) bound = bound && [identity[key] isEqual:m[key]];
    if (gg >= 0) close(gg); if (rr >= 0) close(rr);
    if (!bound || ![HGIJSON(m,nil) isEqual:bytes] || !HGIDurablePlan(m[@"plan"],m) || !HGIProgressForPlan(m) || !HGIArtifactRecords(m) ||
        (m[@"finalized"] && ![m[@"finalized"] isKindOfClass:NSNumber.class])) ok = NO;
    if (ok) {
      NSDictionary *o = m[@"owners"];
      struct stat inactive;
      BOOL activeA = HGIMatches(manifestStat,o[@"manifestA"]), activeB = HGIMatches(manifestStat,o[@"manifestB"]);
      ok = HGIInode(o[@"base"],S_IFDIR) && HGIInode(o[@"transaction"],S_IFDIR) &&
        HGIInode(o[@"lease"],S_IFREG) && HGIInode(o[@"manifestA"],S_IFREG) && HGIInode(o[@"manifestB"],S_IFREG) &&
        HGIMatches(baseFence,o[@"base"]) && HGIMatches(heldDirectory,o[@"transaction"]) && HGIMatches(lease,o[@"lease"]) &&
        activeA != activeB && fstatat(d,"manifest.tmp",&inactive,AT_SYMLINK_NOFOLLOW) == 0 && S_ISREG(inactive.st_mode) &&
        inactive.st_nlink == 1 && HGIMatches(inactive,activeA ? o[@"manifestB"] : o[@"manifestA"]);
    }
    if (ok && [m[@"finalized"] boolValue]) {
      BOOL completed = [m[@"progress"][@"coordinator"][@"phase"] isEqual:@"complete"] &&
        [HoliGitIntegrationJournal hasFinalizedOwnershipInDirectory:d base:b manifest:m error:nil];
      if (completed) [result addObject:@{@"path":path,@"manifest":m,@"finalized":@YES}];
      else {
        BOOL allCleaned = YES;
        for (NSDictionary *artifact in m[@"artifacts"])
          allCleaned = allCleaned && [m[@"artifactProgress"][artifact[@"name"]] isEqual:@"cleaned"];
        if (allCleaned) ok = NO;
        else [result addObject:@{@"path":path,@"manifest":m}];
      }
    } else if (ok) [result addObject:@{@"path":path,@"manifest":m}];
    if (ok && (fstatat(b,entry->d_name,&namedDirectory,AT_SYMLINK_NOFOLLOW) || !HGIMatches(namedDirectory,HGIIdentity(heldDirectory)))) ok = NO;
    if (d >= 0) close(d); if (!ok) break;
  }
  int currentRoot = HGIRoot(root,error), currentGit = currentRoot >= 0 ? openat(currentRoot,".git",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  int currentBase = currentGit >= 0 ? openat(currentGit,"holi-integration",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  struct stat cr, cg, cb;
  ok = ok && currentRoot >= 0 && currentGit >= 0 && currentBase >= 0 && fstat(currentRoot,&cr) == 0 && fstat(currentGit,&cg) == 0 && fstat(currentBase,&cb) == 0 &&
    HGIMatches(cr,HGIIdentity(rootFence)) && HGIDirectoryGeneration(cg,gitFence) && HGIDirectoryGeneration(cb,baseFence);
  if (currentBase >= 0) close(currentBase); if (currentGit >= 0) close(currentGit); if (currentRoot >= 0) close(currentRoot);
  closedir(dir); close(b);
  proofError = nil;
  NSDictionary *finalProof = [HoliGitIntegrationJournal reclamationManifestAtRoot:root error:&proofError];
  ok = ok && !proofError && (proof == finalProof || [proof isEqual:finalProof]);
  if (!ok) { HGIFailure(error,@"Malformed, rebound or incomplete transaction namespace"); return nil; }
  return [result sortedArrayUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) { return [a[@"path"] compare:b[@"path"]]; }];
}
BOOL HGIIntegrationRecoveryPending(NSString *root, NSError **error) {
  NSArray *transactions = HGITransactions(root,error);
  if (!transactions) { HGIWrapFailure(error,nil); return NO; }
  for (NSDictionary *record in transactions) if (![record[@"finalized"] boolValue] && ![record[@"manifest"][@"progress"][@"coordinator"][@"phase"] isEqual:@"settled"]) return YES;
  return NO;
}

static NSDictionary *HGIIndexEntries(git_index *index) {
  NSMutableDictionary *entries = [NSMutableDictionary dictionary];
  for (size_t i = 0; i < git_index_entrycount(index); i++) {
    const git_index_entry *entry = git_index_get_byindex(index,i);
    NSString *path = entry->path ? [NSString stringWithUTF8String:entry->path] : nil;
    if (!HGIWorkingPath(path)) return nil;
    NSMutableArray *stages = [entries[path] mutableCopy] ?: [NSMutableArray array];
    [stages addObject:@{@"stage":@(GIT_INDEX_ENTRY_STAGE(entry)),@"mode":@(entry->mode),
      @"flags":@(entry->flags & (GIT_INDEX_ENTRY_VALID | GIT_INDEX_ENTRY_EXTENDED)),@"extended":@(entry->flags_extended),
      @"oid":[NSString stringWithUTF8String:git_oid_tostr_s(&entry->id)]}];
    entries[path] = stages;
  }
  return entries;
}
static BOOL HGIVerifyRetainedIndexImage(HoliGitIntegrationJournal *journal, NSDictionary *a, NSString *scratch, NSError **error) {
  NSData *bytes = [journal readArtifactNamed:@"target-index" error:error];
  NSData *serialized = [[NSData alloc] initWithBase64EncodedString:a[@"stagedIndex"] options:0];
  if (!bytes || ![bytes isEqual:serialized]) return HGIFailure(error,@"Retained index evidence changed");
  if (scratch && ![bytes writeToFile:scratch options:0 error:error]) return NO;
  NSString *path = scratch ?: [journal.transactionPath stringByAppendingPathComponent:@"target-index"];
  git_index *index = NULL;
  int rc = git_index_open(&index,path.fileSystemRepresentation);
  NSDictionary *actual = !rc ? HGIIndexEntries(index) : nil;
  NSMutableDictionary *expected = [NSMutableDictionary dictionary];
  for (NSString *path in a[@"cleanEntries"]) {
    NSDictionary *entry = a[@"cleanEntries"][path];
    expected[path] = @[@{@"stage":@0,@"mode":entry[@"mode"],@"oid":entry[@"oid"],@"flags":@0,@"extended":@0}];
  }
  NSArray *sides = @[@"base",@"ours",@"theirs"];
  for (NSUInteger stage = 0; stage < 3; stage++) for (NSDictionary *conflict in a[@"conflicts"]) {
    id entry = conflict[sides[stage]]; if (entry == NSNull.null) continue;
    NSMutableArray *entries = [expected[entry[@"path"]] mutableCopy] ?: [NSMutableArray array];
    [entries addObject:@{@"stage":@(stage + 1),@"mode":entry[@"mode"],@"oid":entry[@"oid"],@"flags":@0,@"extended":@0}];
    expected[entry[@"path"]] = entries;
  }
  BOOL ok = !rc && git_index_version(index) == 2 && git_index_has_conflicts(index) && [actual isEqual:expected];
  git_index_free(index);
  return ok ? YES : HGIFailure(error,@"Retained stages do not match object evidence");
}
static BOOL HGIVerifyRetainedIndex(HoliGitIntegrationJournal *journal, NSDictionary *a, NSError **error) {
  return HGIVerifyRetainedIndexImage(journal,a,nil,error);
}
static BOOL HGIOverlaps(NSString *a, NSString *b) {
  a = [a precomposedStringWithCanonicalMapping].lowercaseString;
  b = [b precomposedStringWithCanonicalMapping].lowercaseString;
  return [a isEqual:b] || [a hasPrefix:[b stringByAppendingString:@"/"]] || [b hasPrefix:[a stringByAppendingString:@"/"]];
}
static NSArray *HGIResolutionOwnedPaths(NSDictionary *plan, NSDictionary *ack) {
  NSDictionary *a = plan[@"authorization"];
  NSMutableSet *paths = [NSMutableSet set];
  for (NSDictionary *change in HGIResolutionInverseChanges(a,ack)) [paths addObject:change[@"path"]];
  for (NSDictionary *change in plan[@"changes"]) [paths addObject:change[@"path"]];
  for (NSDictionary *conflict in a[@"conflicts"]) for (NSString *side in @[@"base",@"ours",@"theirs"]) {
    NSDictionary *entry = conflict[side];
    if ((id)entry != NSNull.null) [paths addObject:entry[@"path"]];
  }
  return paths.allObjects;
}
static BOOL HGIVerifyResolutionWorking(HoliGitIntegrationJournal *journal, NSDictionary *plan, NSDictionary *ack, NSError **error) {
  NSArray *owned = HGIResolutionOwnedPaths(plan,ack);
  NSMutableDictionary *entries = [NSMutableDictionary dictionary], *expected = [NSMutableDictionary dictionary];
  NSMutableSet *paths = [NSMutableSet setWithArray:owned];
  for (NSString *path in ack[@"entries"]) for (NSString *other in owned) if (HGIOverlaps(path,other)) {
    entries[path] = ack[@"entries"][path]; break;
  }
  [paths addObjectsFromArray:entries.allKeys];
  NSSet *scope = HGIResolutionScope(paths.allObjects,@{});
  NSMutableSet *folded = [NSMutableSet set];
  for (NSString *path in scope) {
    [folded addObject:path.precomposedStringWithCanonicalMapping.lowercaseString];
    if (ack[@"witnesses"][path]) expected[path] = ack[@"witnesses"][path];
  }
  NSDictionary *current = HGICaptureResolutionFiles(journal,entries,scope,expected,^NSInteger(NSString *path) {
    if ([scope containsObject:path]) return 1;
    return [folded containsObject:path.precomposedStringWithCanonicalMapping.lowercaseString] ? -1 : 0;
  },NULL,error);
  return [current isEqual:expected] || HGIFailure(error,@"Newer working content overlaps the acknowledged merge");
}
static NSData *HGIInverseIndex(HoliNativeGit *native, NSString *root, HoliGitIntegrationJournal *journal, NSData *current, BOOL *absent, NSError **error) {
  NSDictionary *state = [journal readState:error];
  BOOL originalAbsent = state && state[@"plan"][@"metadata"][0][@"oldArtifact"] == NSNull.null;
  NSData *original = originalAbsent ? NSData.data : [journal readArtifactNamed:@"metadata-old-0" error:error];
  NSString *ackIndex = state[@"progress"][@"coordinator"][@"acknowledgment"][@"resultIndex"];
  NSString *retainedName = ackIndex ?: @"target-index";
  NSData *retained = [journal readArtifactNamed:retainedName error:error];
  if (!state || !original || !retained) return nil;
  if ([current isEqual:retained]) { if (absent) *absent = originalAbsent; return original; }
  if (absent) *absent = NO;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error];
  git_index *old = NULL, *target = NULL, *now = NULL;
  int rc = repo ? (originalAbsent ? git_index_new(&old) : git_index_open(&old,[[journal.transactionPath stringByAppendingPathComponent:@"metadata-old-0"] fileSystemRepresentation])) : GIT_ERROR;
  if (!rc) rc = git_index_open(&target,[[journal.transactionPath stringByAppendingPathComponent:retainedName] fileSystemRepresentation]);
  if (!rc) rc = git_repository_index(&now,repo);
  if (!rc && ![[NSData dataWithContentsOfFile:[NSString stringWithUTF8String:git_index_path(now)]] isEqual:current]) rc = GIT_EMODIFIED;
  NSDictionary *before = !rc ? HGIIndexEntries(old) : nil, *after = !rc ? HGIIndexEntries(target) : nil, *present = !rc ? HGIIndexEntries(now) : nil;
  NSMutableSet *paths = [NSMutableSet setWithArray:before.allKeys]; [paths addObjectsFromArray:after.allKeys]; [paths addObjectsFromArray:present.allKeys];
  NSMutableArray *owned = [NSMutableArray array], *newer = [NSMutableArray array];
  for (NSString *path in paths) {
    if (![(before[path] ?: @[]) isEqual:(after[path] ?: @[])]) [owned addObject:path];
    if (![(present[path] ?: @[]) isEqual:(after[path] ?: @[])]) [newer addObject:path];
  }
  NSDictionary *ack = state[@"progress"][@"coordinator"][@"acknowledgment"];
  NSArray *protectedPaths = ack ? [owned arrayByAddingObjectsFromArray:HGIResolutionOwnedPaths(state[@"plan"],ack)] : owned;
  BOOL ok = !rc && before && after && present;
  for (NSString *path in protectedPaths) for (NSString *other in newer) if (HGIOverlaps(path,other)) ok = NO;
  if (ok) for (NSString *path in owned) {
    rc = 0;
    for (int stage = 0; stage <= 3; stage++) { int removed = git_index_remove(now,path.UTF8String,stage); if (removed && removed != GIT_ENOTFOUND) rc = removed; }
    for (size_t i = 0; !rc && i < git_index_entrycount(old); i++) {
      const git_index_entry *entry = git_index_get_byindex(old,i);
      if (!strcmp(entry->path,path.UTF8String)) rc = git_index_add(now,entry);
    }
    if (rc) { ok = NO; break; }
  }
  NSData *result = nil;
  if (ok && !git_index_write(now)) result = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:git_index_path(now)] options:0 error:error];
  git_index_free(old); git_index_free(target); git_index_free(now); git_repository_free(repo);
  if (snapshot && ![snapshot closeWithError:error]) return nil;
  if (!result) HGIFailure(error,@"Newer index entries overlap the retained merge");
  return result;
}

static BOOL HGIVerifyMergedPublication(HoliNativeGit *native, NSString *root, NSDictionary *plan, NSError **error);

static NSDictionary *HGIStageZeroEntries(NSDictionary *entries) {
  NSMutableDictionary *index = [NSMutableDictionary dictionary];
  for (NSString *path in entries) {
    NSDictionary *entry = entries[path];
    index[path] = @[@{@"stage":@0,@"mode":entry[@"mode"],@"oid":entry[@"oid"],@"flags":@0,@"extended":@0}];
  }
  return index;
}

static BOOL HGIVerifyResolutionEvidence(HoliNativeGit *native, NSString *root, HoliGitIntegrationJournal *journal,
    NSDictionary *ack, NSDictionary *retained, NSError **error) {
  if (![journal readArtifactNamed:ack[@"beforeIndex"] error:error]) return NO;
  NSData *bytes = [journal readArtifactNamed:ack[@"resultIndex"] error:error];
  if (!bytes) return NO;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo) return NO;
  NSString *path = [snapshot.path stringByAppendingPathComponent:@"acknowledged-index-image"];
  git_index *index = NULL;
  BOOL ok = (!retained || HGIVerifyRetainedIndexImage(journal,retained,[snapshot.path stringByAppendingPathComponent:@"retained-index-image"],error)) &&
    [bytes writeToFile:path options:0 error:error] && !git_index_open(&index,path.fileSystemRepresentation) &&
    git_index_version(index) == 2 && !git_index_has_conflicts(index) &&
    [HGIIndexEntries(index) isEqual:HGIStageZeroEntries(ack[@"entries"])] && git_repository_state(repo) == GIT_REPOSITORY_STATE_NONE &&
    HNGVerifyResultTree(repo,ack[@"treeOid"],ack[@"entries"],error);
  git_index_free(index);
  git_repository_free(repo);
  return [snapshot closeWithError:error] && (ok || HGIFailure(error,@"Acknowledged index or tree evidence changed"));
}

static BOOL HGIVerifyResolutionObjects(HoliNativeGit *native, NSString *root, HoliGitIntegrationJournal *journal,
    NSDictionary *ack, NSError **error) {
  return HGIVerifyResolutionEvidence(native,root,journal,ack,nil,error);
}

static BOOL HGIResolutionInverseArtifacts(HoliGitIntegrationJournal *journal, git_repository *repo, NSArray *inverse,
    NSUInteger *bytes, NSUInteger *records, BOOL write, NSError **error) {
  NSData *plan = HGIJSON(inverse,error);
  if (!plan || plan.length > 32768 || inverse.count > 1000) return HGIFailure(error,@"Resolution exceeds inverse file plan bounds");
  for (NSDictionary *change in inverse) {
    NSDictionary *entry = change[@"new"];
    if ((id)entry == NSNull.null) continue;
    git_blob *blob = NULL;
    git_oid oid, checked;
    int rc = git_oid_fromstr(&oid,[entry[@"oid"] UTF8String]);
    if (!rc) rc = git_blob_lookup(&blob,repo,&oid);
    git_object_size_t size = !rc ? git_blob_rawsize(blob) : 0;
    BOOL ok = !rc && size <= HGIMetadataLimit && *bytes + size <= 128 * 1024 * 1024 && *records < 1000;
    if (ok) {
      *bytes += (NSUInteger)size; (*records)++;
      if (write) {
        const void *raw = git_blob_rawcontent(blob);
        NSData *data = [NSData dataWithBytes:raw length:(NSUInteger)size];
        ok = !git_odb_hash(&checked,data.bytes,data.length,GIT_OBJECT_BLOB) && git_oid_equal(&checked,&oid) &&
          [journal writeArtifact:data named:change[@"newArtifact"] error:error];
      }
    }
    git_blob_free(blob);
    if (!ok) return HGIFailure(error,@"Acknowledged abort preimage is unsafe or exceeds durable bounds");
  }
  return YES;
}

static NSData *HGIBuildResolutionIndex(HoliGitIntegrationJournal *journal, HoliGitSnapshot *snapshot, git_repository *repo,
    NSDictionary *entries, NSData *before, NSDictionary *previous, NSString **treeOid, NSError **error) {
  git_index *index = NULL, *retained = NULL;
  NSString *indexPath = [snapshot.path stringByAppendingPathComponent:@".git/index"];
  if (![[NSData dataWithContentsOfFile:indexPath] isEqual:before]) {
    HGIFailure(error,@"Current index changed during snapshot capture"); return nil;
  }
  int rc = git_index_open(&index,indexPath.fileSystemRepresentation);
  if (!rc && !previous) rc = git_index_open(&retained,[[journal.transactionPath stringByAppendingPathComponent:@"target-index"] fileSystemRepresentation]);
  NSDictionary *actual = !rc ? HGIIndexEntries(index) : nil;
  NSDictionary *staged = !rc ? (previous ? HGIStageZeroEntries(previous) : HGIIndexEntries(retained)) : nil;
  NSDictionary *resolved = HGIStageZeroEntries(entries);
  NSMutableSet *paths = [NSMutableSet setWithArray:staged.allKeys]; [paths addObjectsFromArray:actual.allKeys];
  if (!rc && (!actual || !staged || (previous && ![actual isEqual:staged]))) rc = GIT_EINVALIDSPEC;
  for (NSString *path in paths) {
    NSArray *current = actual[path] ?: @[];
    if (![current isEqual:staged[path] ?: @[]] && ![current isEqual:resolved[path] ?: @[]]) {
      HGIFailure(error,@"Newer staging conflicts with the declaration"); rc = GIT_EMODIFIED;
    }
  }
  if (!rc) rc = git_index_clear(index);
  if (!rc) rc = git_index_set_version(index,2);
  for (NSString *path in entries) {
    if (rc) break;
    git_index_entry entry = {0}; entry.path = path.UTF8String; entry.mode = [entries[path][@"mode"] unsignedIntValue];
    rc = git_oid_fromstr(&entry.id,[entries[path][@"oid"] UTF8String]);
    if (!rc) rc = git_index_add(index,&entry);
  }
  git_oid tree;
  if (!rc) rc = git_index_write_tree_to(&tree,index,repo);
  if (!rc) rc = git_index_write(index);
  git_index_free(index); index = NULL;
  if (!rc) rc = git_index_open(&index,indexPath.fileSystemRepresentation);
  if (!rc && (git_index_version(index) != 2 || git_index_has_conflicts(index) || ![HGIIndexEntries(index) isEqual:resolved])) {
    HGIFailure(error,@"Serialized resolution index does not match the declaration"); rc = GIT_EINVALIDSPEC;
  }
  NSData *data = !rc ? [NSData dataWithContentsOfFile:indexPath options:0 error:error] : nil;
  if (data) *treeOid = [NSString stringWithUTF8String:git_oid_tostr_s(&tree)];
  else if (!(error && *error)) HNGError(error,rc ?: GIT_ERROR);
  git_index_free(retained); git_index_free(index);
  return data;
}

@interface HGITransaction : NSObject
@property(nonatomic, strong) HoliGitIntegrationJournal *journal;
@property(nonatomic, copy) HoliGitIntegrationCheckpoint checkpoint;
- (BOOL)stage:(NSDictionary *)prepared error:(NSError **)error;
- (BOOL)abandonPreparation:(NSError **)error;
- (BOOL)resume:(NSError **)error;
- (BOOL)releaseLocks:(NSError **)error;
- (BOOL)resumeAbort:(NSError **)error;
- (BOOL)resumeAcknowledgment:(NSError **)error;
- (BOOL)prepareAcknowledgment:(HoliNativeGit *)native root:(NSString *)root entries:(NSDictionary *)entries
    policy:(NSInteger (^)(NSString *))policy error:(NSError **)error;
- (BOOL)validateOwnership:(NSError **)error;
- (NSDictionary *)privateOwners:(NSError **)error;
- (BOOL)finishCompletion:(NSError **)error;
- (BOOL)prepareAbort:(HoliNativeGit *)native root:(NSString *)root error:(NSError **)error;
@end

@implementation HGITransaction
- (NSDictionary *)coordinator:(NSError **)error {
  NSDictionary *state = [_journal readState:error];
  if (!state) return nil;
  if (!HGICoordinatorShape(state[@"progress"])) { HGIFailure(error,@"Malformed coordinator progress"); return nil; }
  id c = state[@"progress"][@"coordinator"];
  return [c isKindOfClass:NSDictionary.class] ? c : @{};
}
- (BOOL)store:(NSDictionary *)coordinator error:(NSError **)error {
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  NSMutableDictionary *p = [state[@"progress"] mutableCopy] ?: [NSMutableDictionary dictionary];
  p[@"coordinator"] = [coordinator copy];
  return [_journal replaceProgress:p error:error];
}
- (BOOL)phase:(NSString *)phase error:(NSError **)error {
  NSMutableDictionary *c = [[self coordinator:error] mutableCopy]; if (!c) return NO;
  c[@"phase"] = phase;
  for (NSString *key in @[@"directories",@"metadata",@"locks",@"publications"]) if (!c[key]) c[key] = @{};
  if (![self store:c error:error]) return NO;
  if (_checkpoint) _checkpoint(phase,@"");
  return YES;
}
- (int)parent:(NSString *)path create:(BOOL)create directories:(NSMutableDictionary *)directories error:(NSError **)error {
  if (!HGIPath(path) || ![_journal validateFence:error]) { HGIFailure(error,@"Invalid metadata path"); return -1; }
  NSArray *parts = [path componentsSeparatedByString:@"/"]; NSString *prefix = @"";
  int fd = dup(_journal.gitFD);
  for (NSUInteger i = 0; fd >= 0 && i + 1 < parts.count; i++) {
    NSString *part = parts[i]; prefix = prefix.length ? [prefix stringByAppendingFormat:@"/%@",part] : part;
    int child = openat(fd,part.fileSystemRepresentation,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (child < 0 && create && errno == ENOENT && !directories[prefix]) {
      if (![self fenceParent:fd path:prefix directories:directories error:error]) { close(fd); return -1; }
      NSString *directoryPath = prefix;
      __block NSError *recordError = nil;
      BOOL installed = [_journal stageOwned:part parent:fd mode:0755 bytes:nil record:^BOOL(struct stat st) {
        NSMutableDictionary *c = [[self coordinator:&recordError] mutableCopy];
        if (!c) return NO;
        directories[directoryPath] = HGIIdentity(st);
        c[@"directories"] = [directories copy];
        return [self store:c error:&recordError];
      } error:error];
      if (!installed) { if (error && recordError) *error = recordError; close(fd); return -1; }
      child = openat(fd,part.fileSystemRepresentation,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    }
    struct stat st;
    if (child < 0 || fstat(child,&st) || !HGIMatches(st,directories[prefix])) {
      if (child >= 0) close(child); close(fd); HGIFailure(error,@"Metadata parent namespace changed"); return -1;
    }
    close(fd); fd = child;
  }
  if (fd < 0) HGIFailure(error,@"Cannot retain metadata parent");
  return fd;
}
- (int)parent:(NSString *)path error:(NSError **)error {
  NSDictionary *c = [self coordinator:error]; if (!c) return -1;
  return [self parent:path create:NO directories:[c[@"directories"] mutableCopy] error:error];
}
- (BOOL)fenceParent:(int)parent path:(NSString *)path directories:(NSDictionary *)directories error:(NSError **)error {
  int named = [self parent:path create:NO directories:[directories mutableCopy] error:error];
  struct stat a, b;
  BOOL ok = named >= 0 && fstat(parent,&a) == 0 && fstat(named,&b) == 0 && HGIMatches(a,HGIIdentity(b));
  if (named >= 0) close(named);
  return ok ? YES : HGIFailure(error,@"Retained metadata parent is no longer named");
}
- (BOOL)fenceParent:(int)parent path:(NSString *)path error:(NSError **)error {
  NSDictionary *c = [self coordinator:error]; if (!c) return NO;
  return [self fenceParent:parent path:path directories:c[@"directories"] error:error];
}
- (id)metadata:(NSString *)path identity:(NSDictionary **)identity error:(NSError **)error {
  int parent = [self parent:path error:error]; if (parent < 0) return nil;
  id bytes = HGIRead(parent,path.lastPathComponent,identity,error); close(parent); return bytes;
}
- (BOOL)checkPrivate:(NSString *)name identity:(id)identity allowAbsent:(BOOL)allowAbsent error:(NSError **)error {
  if (!HGIName(name) || ![_journal validateFence:error]) return NO;
  struct stat s;
  if (fstatat(_journal.transactionFD,name.fileSystemRepresentation,&s,AT_SYMLINK_NOFOLLOW))
    return errno == ENOENT && allowAbsent ? YES : HGIFailure(error,@"Owned private inode is missing");
  return S_ISREG(s.st_mode) && s.st_nlink == 1 && HGIMatches(s,identity) ? YES : HGIFailure(error,@"Unknown or replaced private inode retained");
}
- (BOOL)stage:(NSDictionary *)prepared error:(NSError **)error {
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  NSDictionary *plan = state[@"plan"];
  NSMutableDictionary *images = [prepared[@"images"] mutableCopy];
  images[@"target-index"] = prepared[@"newIndex"];
  images[@"target-ref"] = [[prepared[@"plan"][@"targetOid"] stringByAppendingString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding];
  [images addEntriesFromDictionary:prepared[@"coordinatorImages"]];
  for (NSString *name in [[images allKeys] sortedArrayUsingSelector:@selector(compare:)])
    if (![_journal writeArtifact:images[name] named:name error:error]) return NO;
  if ([plan[@"version"] isEqual:@2] && !HGIVerifyRetainedIntegrationFiles(_journal,YES,error)) return NO;
  if (!HGIPreflightIntegrationFiles(_journal,plan[@"changes"],error)) return NO;
  NSMutableDictionary *directories = [prepared[@"capturedDirectories"] mutableCopy];
  NSMutableDictionary *c = [@{@"directories":[directories copy],@"metadata":@{},@"locks":@{},@"publications":@{},@"phase":@"preparing"} mutableCopy];
  if (![self store:c error:error]) return NO;
  for (NSString *path in plan[@"lockPaths"]) {
    int fd = [self parent:path create:YES directories:directories error:error]; if (fd < 0) return NO; close(fd);
  }
  c[@"directories"] = [directories copy];
  NSMutableDictionary *metadata = [NSMutableDictionary dictionary];
  for (NSDictionary *guard in plan[@"metadata"]) {
    NSString *path = guard[@"path"]; NSDictionary *identity = nil;
    id bytes = [self metadata:path identity:&identity error:error];
    id expected = guard[@"oldArtifact"] == NSNull.null ? NSNull.null : [_journal readArtifactNamed:guard[@"oldArtifact"] error:error];
    if (!bytes || !expected || ![bytes isEqual:expected] || ![identity isEqual:prepared[@"metadataIdentities"][path]]) return HGIFailure(error,@"Original metadata changed during staging");
    metadata[path] = identity;
  }
  c[@"metadata"] = metadata;
  if (![self store:c error:error]) return NO;
  NSMutableDictionary *locks = [NSMutableDictionary dictionary];
  NSUInteger number = 0;
  for (NSString *path in plan[@"lockPaths"]) {
    NSString *scratch = [NSString stringWithFormat:@"lock-%lu",(unsigned long)number++];
    __block NSError *recordError = nil;
    BOOL installed = [_journal stageOwned:scratch parent:_journal.transactionFD mode:0600 bytes:NSData.data
                                    record:^BOOL(struct stat st) {
      locks[path] = @{@"scratch":scratch,@"identity":HGIIdentity(st)};
      c[@"locks"] = [locks copy];
      return [self store:c error:&recordError];
    } error:error];
    if (!installed) { if (error && recordError) *error = recordError; return NO; }
  }
  NSMutableDictionary *publications = [NSMutableDictionary dictionary];
  for (NSDictionary *publication in plan[@"publications"]) {
    NSData *bytes = [_journal readArtifactNamed:publication[@"newArtifact"] error:error]; if (!bytes) return NO;
    __block NSError *recordError = nil;
    BOOL installed = [_journal stageOwned:publication[@"scratch"] parent:_journal.transactionFD mode:0600 bytes:bytes
                                    record:^BOOL(struct stat st) {
      publications[publication[@"path"]] = @{@"sourceIdentity":HGIIdentity(st)};
      c[@"publications"] = [publications copy];
      return [self store:c error:&recordError];
    } error:error];
    if (!installed) { if (error && recordError) *error = recordError; return NO; }
  }
  if (!HGIPreflightIntegrationFiles(_journal,plan[@"changes"],error)) return NO;
  state = [_journal readState:error]; NSData *manifest = state ? HGIJSON(state,error) : nil;
  NSUInteger reserve = 8192;
  for (NSDictionary *change in plan[@"changes"]) reserve += 2048 + 6 * [change[@"path"] lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
  if (!manifest || manifest.length + reserve > 65536) return HGIFailure(error,@"Transaction exceeds the durable witness budget");
  return [self phase:@"staged" error:error];
}
- (BOOL)locks:(BOOL)acquire cleaning:(BOOL)cleaning error:(NSError **)error {
  NSDictionary *c = [self coordinator:error]; if (!c) return NO;
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  NSString *key = c[@"abortLocks"] && [@[@"aborting",@"aborted",@"acknowledging",@"acknowledgment-cleanup"] containsObject:c[@"phase"]] ? @"abortLocks" : @"locks";
  for (NSString *path in state[@"plan"][@"lockPaths"]) {
    NSDictionary *w = c[key][path]; if (![w isKindOfClass:NSDictionary.class]) return HGIFailure(error,@"Missing durable lock ownership");
    int parent = [self parent:path error:error]; if (parent < 0) return NO;
    struct stat s; BOOL exists = fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&s,AT_SYMLINK_NOFOLLOW) == 0;
    int saved = errno;
    if ([w[@"cleanup"] boolValue]) {
      if (!cleaning || (exists && (!S_ISREG(s.st_mode) || s.st_nlink != 1 || !HGIMatches(s,w[@"identity"]))) || (!exists && saved != ENOENT)) { close(parent); return HGIFailure(error,@"Lock cleanup namespace changed"); }
    } else if (exists) {
      if (!S_ISREG(s.st_mode) || s.st_nlink != 1 || !HGIMatches(s,w[@"identity"])) { close(parent); return HGIFailure(error,@"Preexisting or replaced Git lock retained"); }
      struct stat source;
      if (fstatat(_journal.transactionFD,[w[@"scratch"] fileSystemRepresentation],&source,AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT) { close(parent); return HGIFailure(error,@"Lock source was not consumed exactly once"); }
    } else if (!acquire || saved != ENOENT || [w[@"acquired"] boolValue] || cleaning) { close(parent); return HGIFailure(error,@"Owned Git lock disappeared"); }
    else {
      if (![self checkPrivate:w[@"scratch"] identity:w[@"identity"] allowAbsent:NO error:error] || ![self fenceParent:parent path:path error:error] ||
          renameatx_np(_journal.transactionFD,[w[@"scratch"] fileSystemRepresentation],parent,path.lastPathComponent.fileSystemRepresentation,RENAME_EXCL) ||
          fsync(parent) || fsync(_journal.transactionFD)) { close(parent); return HGIFailure(error,@"Cannot exclusively acquire Git lock"); }
      if (fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&s,AT_SYMLINK_NOFOLLOW) || !HGIMatches(s,w[@"identity"]) || s.st_nlink != 1) { close(parent); return HGIFailure(error,@"Git lock identity changed"); }
    }
    if (exists && (fsync(parent) || fsync(_journal.transactionFD))) { close(parent); return HGIFailure(error,@"Recovered lock names are not durable"); }
    close(parent);
    if (![w[@"acquired"] boolValue] && !cleaning) {
      NSMutableDictionary *next = [[self coordinator:error] mutableCopy]; if (!next) return NO;
      NSMutableDictionary *all = [next[key] mutableCopy], *owned = [w mutableCopy]; owned[@"acquired"] = @YES; all[path] = owned; next[key] = all;
      if (![self store:next error:error]) return NO;
      c = next; if (_checkpoint) _checkpoint(@"lock-acquired",path);
    }
  }
  return YES;
}
- (BOOL)validateMetadata:(BOOL)cleaning error:(NSError **)error {
  NSDictionary *state = [_journal readState:error], *c = [self coordinator:error]; if (!state || !c) return NO;
  NSDictionary *plan = state[@"plan"]; NSMutableDictionary *published = [NSMutableDictionary dictionary];
  for (NSDictionary *p in plan[@"publications"]) published[p[@"path"]] = p;
  for (NSDictionary *guard in plan[@"metadata"]) {
    NSString *path = guard[@"path"]; NSDictionary *currentIdentity = nil;
    id bytes = [self metadata:path identity:&currentIdentity error:error]; if (!bytes) return NO;
    id oldIdentity = c[@"metadata"][path]; if (!oldIdentity) return HGIFailure(error,@"Missing original metadata witness");
    NSDictionary *p = published[path], *w = c[@"publications"][path];
    if (!p) {
      id old = guard[@"oldArtifact"] == NSNull.null ? NSNull.null : [_journal readArtifactNamed:guard[@"oldArtifact"] error:error];
      if (!old || ![bytes isEqual:old] || ![currentIdentity isEqual:oldIdentity]) return HGIFailure(error,@"Guarded metadata changed");
      continue;
    }
    if (![w isKindOfClass:NSDictionary.class] || !w[@"sourceIdentity"]) return HGIFailure(error,@"Missing metadata source witness");
    BOOL isNew = [currentIdentity isEqual:w[@"sourceIdentity"]];
    BOOL isOld = [currentIdentity isEqual:oldIdentity] && bytes != NSNull.null;
    struct stat source; BOOL hasSource = fstatat(_journal.transactionFD,[p[@"scratch"] fileSystemRepresentation],&source,AT_SYMLINK_NOFOLLOW) == 0;
    int sourceError = errno;
    if ((hasSource && (!HGIMatches(source,w[@"sourceIdentity"]) || source.st_nlink != 1 || !S_ISREG(source.st_mode))) || (!hasSource && sourceError != ENOENT) || (isNew == hasSource)) return HGIFailure(error,@"Metadata source consumption is ambiguous");
    BOOL backupGone = cleaning && [w[@"cleanup"] boolValue];
    struct stat slot; BOOL hasSlot = fstatat(_journal.transactionFD,[p[@"oldSlot"] fileSystemRepresentation],&slot,AT_SYMLINK_NOFOLLOW) == 0;
    int slotError = errno;
    if (hasSlot && (oldIdentity == NSNull.null || !HGIMatches(slot,oldIdentity) || !S_ISREG(slot.st_mode) || slot.st_nlink != 1)) return HGIFailure(error,@"Unexpected displaced metadata retained");
    if (hasSlot) {
      id displaced = HGIRead(_journal.transactionFD,p[@"oldSlot"],NULL,error);
      id original = [_journal readArtifactNamed:guard[@"oldArtifact"] error:error];
      if (!displaced || !original || ![displaced isEqual:original]) return HGIFailure(error,@"Modified displaced metadata retained");
    }
    if (!hasSlot && slotError != ENOENT) return HGIFailure(error,@"Cannot inspect displaced metadata");
    if (oldIdentity != NSNull.null && !isOld && !hasSlot && !backupGone) return HGIFailure(error,@"Displaced metadata witness is missing");
    if (isOld && hasSlot) return HGIFailure(error,@"Original metadata exists at two names");
    if (!isNew && !isOld && bytes != NSNull.null) return HGIFailure(error,@"Newer metadata retained");
    if (isOld || (oldIdentity == NSNull.null && !isNew)) {
      id old = guard[@"oldArtifact"] == NSNull.null ? NSNull.null : [_journal readArtifactNamed:guard[@"oldArtifact"] error:error];
      if (!old || ![bytes isEqual:old]) return HGIFailure(error,@"Original metadata content changed");
    }
    if ([w[@"done"] boolValue] && !isNew) return HGIFailure(error,@"Published metadata was removed or replaced");
    if (isNew) {
      NSData *expected = [_journal readArtifactNamed:p[@"newArtifact"] error:error];
      if (!expected || ![bytes isEqual:expected]) return HGIFailure(error,@"Published metadata content changed");
    } else {
      NSData *sourceBytes = HGIRead(_journal.transactionFD,p[@"scratch"],NULL,error);
      NSData *expected = [_journal readArtifactNamed:p[@"newArtifact"] error:error];
      if (!expected || ![sourceBytes isEqual:expected]) return HGIFailure(error,@"Prepared metadata source changed");
    }
  }
  return YES;
}
- (BOOL)verifyFiles:(NSError **)error {
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  NSDictionary *plan = state[@"plan"];
  NSMutableDictionary *unchanged = [plan[@"authorization"][@"oldEntries"] mutableCopy];
  for (NSDictionary *change in plan[@"changes"]) [unchanged removeObjectForKey:change[@"path"]];
  if (!HNGVerifyTrackedIntegrationFiles(state[@"root"],unchanged,error)) return NO;
  return HGIApplyIntegrationFiles(_journal,plan[@"changes"],nil,error);
}
- (BOOL)publish:(NSDictionary *)publication error:(NSError **)error {
  if (![self locks:NO cleaning:NO error:error] || ![self validateMetadata:NO error:error] || ![self verifyFiles:error]) return NO;
  NSString *path = publication[@"path"];
  NSDictionary *c = [self coordinator:error], *w = c[@"publications"][path]; if (!c) return NO;
  NSDictionary *currentIdentity = nil; id bytes = [self metadata:path identity:&currentIdentity error:error]; if (!bytes) return NO;
  id oldIdentity = c[@"metadata"][path];
  int parent = [self parent:path error:error]; if (parent < 0) return NO;
  if (bytes != NSNull.null && [currentIdentity isEqual:oldIdentity]) {
    struct stat named;
    if (![self fenceParent:parent path:path error:error] || fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW) || !HGIMatches(named,oldIdentity) || named.st_nlink != 1 ||
        renameatx_np(parent,path.lastPathComponent.fileSystemRepresentation,_journal.transactionFD,[publication[@"oldSlot"] fileSystemRepresentation],RENAME_EXCL) || fsync(parent) || fsync(_journal.transactionFD)) { close(parent); return HGIFailure(error,@"Metadata displacement failed; evidence retained"); }
    struct stat displaced;
    if (fstatat(_journal.transactionFD,[publication[@"oldSlot"] fileSystemRepresentation],&displaced,AT_SYMLINK_NOFOLLOW) || !HGIMatches(displaced,oldIdentity)) { close(parent); return HGIFailure(error,@"Unexpected metadata displacement retained"); }
    if (_checkpoint) _checkpoint(@"metadata-displaced",path);
    bytes = NSNull.null;
  }
  if (bytes == NSNull.null) {
    if (![self checkPrivate:publication[@"scratch"] identity:w[@"sourceIdentity"] allowAbsent:NO error:error] || ![self fenceParent:parent path:path error:error] ||
        renameatx_np(_journal.transactionFD,[publication[@"scratch"] fileSystemRepresentation],parent,path.lastPathComponent.fileSystemRepresentation,RENAME_EXCL) || fsync(parent) || fsync(_journal.transactionFD)) { close(parent); return HGIFailure(error,@"Exclusive metadata publication failed"); }
  }
  struct stat live;
  BOOL ok = fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&live,AT_SYMLINK_NOFOLLOW) == 0 && HGIMatches(live,w[@"sourceIdentity"]) && live.st_nlink == 1 &&
    fsync(parent) == 0 && fsync(_journal.transactionFD) == 0;
  close(parent);
  if (!ok) return HGIFailure(error,@"Published metadata inode changed");
  NSMutableDictionary *next = [[self coordinator:error] mutableCopy]; if (!next) return NO;
  NSMutableDictionary *all = [next[@"publications"] mutableCopy], *done = [w mutableCopy]; done[@"done"] = @YES; all[path] = done; next[@"publications"] = all;
  if (![self store:next error:error]) return NO;
  if (_checkpoint) _checkpoint(@"metadata-published",path);
  return YES;
}
- (BOOL)removePrivate:(NSString *)name identity:(id)identity error:(NSError **)error {
  if (![self checkPrivate:name identity:identity allowAbsent:YES error:error] || ![_journal validateFence:error]) return NO;
  if (unlinkat(_journal.transactionFD,name.fileSystemRepresentation,0) && errno != ENOENT) return HGIFailure(error,@"Cannot remove owned private inode");
  return fsync(_journal.transactionFD) == 0 ? YES : HGIFailure(error,@"Private cleanup is not durable");
}
- (BOOL)cleanup:(NSError **)error {
  if (![self locks:NO cleaning:YES error:error] || ![self validateMetadata:YES error:error]) return NO;
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  if (!HGICleanupIntegrationFiles(_journal,error)) return NO;
  for (NSDictionary *p in state[@"plan"][@"publications"]) {
    NSMutableDictionary *c = [[self coordinator:error] mutableCopy]; if (!c) return NO;
    NSMutableDictionary *all = [c[@"publications"] mutableCopy], *w = [all[p[@"path"]] mutableCopy];
    w[@"cleanup"] = @YES; all[p[@"path"]] = w; c[@"publications"] = all;
    if (![self store:c error:error]) return NO;
    id old = c[@"metadata"][p[@"path"]];
    if (old != NSNull.null) {
      id displaced = HGIRead(_journal.transactionFD,p[@"oldSlot"],NULL,error);
      NSDictionary *guard = nil;
      for (NSDictionary *g in state[@"plan"][@"metadata"]) if ([g[@"path"] isEqual:p[@"path"]]) guard = g;
      NSData *expected = [_journal readArtifactNamed:guard[@"oldArtifact"] error:error];
      if (!displaced || !expected || (displaced != NSNull.null && ![displaced isEqual:expected])) return HGIFailure(error,@"Modified displaced metadata retained at cleanup");
      if (![self removePrivate:p[@"oldSlot"] identity:old error:error]) return NO;
      if (_checkpoint) _checkpoint(@"metadata-cleaned",p[@"path"]);
    }
  }
  if (![self releaseLocks:error]) return NO;
  if (![self phase:@"complete" error:error]) return NO;
  return [_journal finalizeCompleted:error];
}
- (BOOL)releaseLocks:(NSError **)error {
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  NSDictionary *coordinator = [self coordinator:error]; if (!coordinator) return NO;
  NSString *key = coordinator[@"abortLocks"] && [@[@"aborted",@"acknowledgment-cleanup"] containsObject:coordinator[@"phase"]] ? @"abortLocks" : @"locks";
  for (NSString *path in state[@"plan"][@"lockPaths"]) {
    NSMutableDictionary *c = [[self coordinator:error] mutableCopy]; if (!c) return NO;
    NSMutableDictionary *all = [c[key] mutableCopy], *w = [all[path] mutableCopy];
    w[@"cleanup"] = @YES; all[path] = w; c[key] = all;
    if (![self store:c error:error]) return NO;
    int parent = [self parent:path error:error]; if (parent < 0) return NO;
    struct stat live; BOOL exists = fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&live,AT_SYMLINK_NOFOLLOW) == 0; int saved = errno;
    if ((exists && (!HGIMatches(live,w[@"identity"]) || live.st_nlink != 1 || !S_ISREG(live.st_mode))) || (!exists && saved != ENOENT)) { close(parent); return HGIFailure(error,@"Replaced Git lock retained during cleanup"); }
    NSString *retired = [w[@"scratch"] stringByAppendingString:@".retired"];
    if (exists) {
      if (![self fenceParent:parent path:path error:error] ||
          renameatx_np(parent,path.lastPathComponent.fileSystemRepresentation,_journal.transactionFD,retired.fileSystemRepresentation,RENAME_EXCL)) {
        close(parent); return HGIFailure(error,@"Owned lock retirement failed; evidence retained");
      }
    }
    BOOL ok = fsync(parent) == 0 && fsync(_journal.transactionFD) == 0; close(parent);
    if (!ok) return HGIFailure(error,@"Lock retirement is not durable");
    if (_checkpoint) _checkpoint(@"lock-retired",path);
    if (![self removePrivate:retired identity:w[@"identity"] error:error]) return NO;
    if (_checkpoint) _checkpoint(@"lock-cleaned",path);
  }
  return YES;
}
- (BOOL)settle:(NSError **)error {
  if (![self releaseLocks:error]) return NO;
  return [self phase:@"settled" error:error];
}
- (BOOL)abandonPreparation:(NSError **)error {
  NSDictionary *state = [_journal readState:error], *c = [self coordinator:error]; if (!state || !c) return NO;
  for (NSString *path in state[@"plan"][@"lockPaths"]) {
    if (!HGIPath(path)) return HGIFailure(error,@"Malformed preparation lock path");
    NSDictionary *w = c[@"locks"][path];
    if (w && ![self removePrivate:w[@"scratch"] identity:w[@"identity"] error:error]) return NO;
  }
  for (NSDictionary *p in state[@"plan"][@"publications"]) {
    NSDictionary *w = c[@"publications"][p[@"path"]];
    if (w && ![self removePrivate:p[@"scratch"] identity:w[@"sourceIdentity"] error:error]) return NO;
  }
  NSMutableDictionary *abandoned = [[self coordinator:error] mutableCopy]; if (!abandoned) return NO;
  abandoned[@"abandoned"] = @YES;
  for (NSString *key in @[@"directories",@"metadata",@"locks",@"publications"]) if (!abandoned[key]) abandoned[key] = @{};
  abandoned[@"phase"] = @"preparing";
  if (![self store:abandoned error:error] || ![self phase:@"complete" error:error]) return NO;
  return [_journal finalizeCompleted:error];
}
- (BOOL)retainedGuards:(NSError **)error {
  NSDictionary *state = [_journal readState:error], *c = [self coordinator:error];
  if (!state || !c) return NO;
  for (NSDictionary *guard in state[@"plan"][@"metadata"]) {
    if ([guard[@"path"] isEqual:@"index"]) continue;
    NSDictionary *identity = nil;
    id bytes = [self metadata:guard[@"path"] identity:&identity error:error];
    id expected = guard[@"oldArtifact"] == NSNull.null ? NSNull.null : [_journal readArtifactNamed:guard[@"oldArtifact"] error:error];
    if (!bytes || !expected || ![bytes isEqual:expected] || ![identity isEqual:c[@"metadata"][guard[@"path"]]]) return HGIFailure(error,@"Merge identity or guarded metadata changed");
  }
  return YES;
}
- (NSDictionary *)privateOwners:(NSError **)error {
  NSDictionary *state = [_journal readState:error], *c = state[@"progress"][@"coordinator"];
  NSMutableDictionary *owners = [HGIIntegrationFileOwners(state,error) mutableCopy];
  if (!state || !owners) return nil;
  for (NSString *key in @[@"locks",@"abortLocks"]) for (NSDictionary *w in [c[key] allValues]) {
    owners[w[@"scratch"]] = w[@"identity"];
    owners[[w[@"scratch"] stringByAppendingString:@".retired"]] = w[@"identity"];
  }
  for (NSDictionary *p in state[@"plan"][@"publications"]) {
    id source = c[@"publications"][p[@"path"]][@"sourceIdentity"], old = c[@"metadata"][p[@"path"]];
    if (source) owners[p[@"scratch"]] = source;
    if (old && old != NSNull.null) owners[p[@"oldSlot"]] = old;
  }
  for (NSString *kind in @[@"Source",@"Lock"]) {
    id name = c[[@"abort" stringByAppendingFormat:@"%@Name",kind]], identity = c[[@"abort" stringByAppendingFormat:@"%@Identity",kind]];
    if (name && identity) owners[name] = identity;
  }
  if (c[@"abortIndexIdentity"]) owners[@"abort-displaced-index"] = c[@"abortIndexIdentity"];
  if (c[@"abortLockIdentity"]) owners[@"abort-lock-retired"] = c[@"abortLockIdentity"];
  return owners;
}
- (BOOL)validateOwnership:(NSError **)error {
  NSDictionary *owners = [self privateOwners:error];
  return owners && [_journal validateOwnedEntries:owners error:error];
}
- (BOOL)finishCompletion:(NSError **)error {
  NSDictionary *state = [_journal readState:error];
  NSMutableDictionary *c = [state[@"progress"][@"coordinator"] mutableCopy];
  if (![c[@"completion"][@"publisher"][@"published"] isEqual:@YES]) return HGIFailure(error,@"Merge commit was not published");
  if (![self validateOwnership:error] || !HGICleanupIntegrationFiles(_journal,error)) return NO;
  for (NSDictionary *p in state[@"plan"][@"publications"]) {
    NSDictionary *guard = state[@"plan"][@"metadata"][0];
    id old = c[@"metadata"][p[@"path"]];
    NSMutableDictionary *publications = [c[@"publications"] mutableCopy], *w = [publications[p[@"path"]] mutableCopy];
    if (old != NSNull.null) {
      NSData *expected = [_journal readArtifactNamed:guard[@"oldArtifact"] error:error];
      NSDictionary *identity = nil;
      id bytes = HGIRead(_journal.transactionFD,p[@"oldSlot"],&identity,error);
      if (!expected || !bytes || (bytes == NSNull.null ? ![w[@"cleanup"] boolValue] :
          (![bytes isEqual:expected] || ![identity isEqual:old])))
        return HGIFailure(error,@"Retained displaced index changed before completion cleanup");
    }
    w[@"cleanup"] = @YES; publications[p[@"path"]] = w; c[@"publications"] = publications;
    if (![self store:c error:error] || ![self removePrivate:p[@"oldSlot"] identity:old error:error]) return NO;
  }
  if (![self validateOwnership:error]) return NO;
  [c removeObjectForKey:@"completion"];
  c[@"phase"] = @"complete";
  return [self store:c error:error] && [_journal finalizeCompleted:error];
}
- (BOOL)prepareReplacementLocks:(NSError **)error {
  NSDictionary *state = [_journal readState:error];
  NSMutableDictionary *c = [[self coordinator:error] mutableCopy];
  if (!state || !c) return NO;
  NSString *attempt = c[@"abortAttempt"];
  __block NSError *recordError = nil;
  NSMutableDictionary *locks = [c[@"abortLocks"] mutableCopy] ?: [NSMutableDictionary dictionary];
  NSUInteger number = 0;
  for (NSString *path in state[@"plan"][@"lockPaths"]) {
    NSString *scratch = [path isEqual:@"index.lock"] ? c[@"abortLockName"] : [NSString stringWithFormat:@"abort-guard-%@-%lu",attempt,(unsigned long)number];
    number++;
    if (locks[path]) continue;
    if ([path isEqual:@"index.lock"]) {
      locks[path] = @{@"scratch":scratch,@"identity":c[@"abortLockIdentity"]};
      c[@"abortLocks"] = [locks copy];
      if (![self store:c error:error]) return NO;
    } else if (![_journal stageOwned:scratch parent:_journal.transactionFD mode:0600 bytes:NSData.data record:^BOOL(struct stat st) {
      locks[path] = @{@"scratch":scratch,@"identity":HGIIdentity(st)};
      c[@"abortLocks"] = [locks copy];
      return [self store:c error:&recordError];
    } error:error]) { if (error && recordError) *error = recordError; return NO; }
  }
  return YES;
}
- (BOOL)discardIndexPreparation:(NSError **)error {
  NSDictionary *previous = [self coordinator:error];
  for (NSDictionary *w in [previous[@"abortLocks"] allValues])
    if (![self removePrivate:w[@"scratch"] identity:w[@"identity"] error:error]) return NO;
  for (NSString *kind in @[@"Source",@"Lock"]) {
    NSString *name = previous[[@"abort" stringByAppendingFormat:@"%@Name",kind]], *identityKey = [@"abort" stringByAppendingFormat:@"%@Identity",kind];
    if (name && ![self removePrivate:name identity:previous[identityKey] error:error]) return NO;
  }
  return previous != nil;
}
- (BOOL)noForeignLocks:(NSError **)error {
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  for (NSString *path in state[@"plan"][@"lockPaths"]) {
    int parent = [self parent:path error:error]; if (parent < 0) return NO;
    struct stat st; BOOL absent = fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW) && errno == ENOENT;
    close(parent); if (!absent) return HGIFailure(error,@"Foreign Git lock prevents index replacement");
  }
  return YES;
}
- (BOOL)stageIndexReplacementFrom:(NSData *)current identity:(NSDictionary *)identity to:(NSData *)inverse
    absent:(BOOL)inverseAbsent attempt:(NSString *)attempt error:(NSError **)error {
  NSMutableDictionary *c = [[self coordinator:error] mutableCopy]; if (!c) return NO;
  c[@"abortAttempt"] = attempt;
  [c removeObjectForKey:@"abortLocks"];
  c[@"abortIndexAbsent"] = @(inverseAbsent);
  c[@"abortBeforeArtifact"] = [@"abort-before-" stringByAppendingString:attempt];
  c[@"abortAfterArtifact"] = [@"abort-after-" stringByAppendingString:attempt];
  c[@"abortSourceName"] = [@"abort-source-" stringByAppendingString:attempt];
  c[@"abortLockName"] = [@"abort-lock-" stringByAppendingString:attempt];
  [c removeObjectForKey:@"abortSourceIdentity"]; [c removeObjectForKey:@"abortLockIdentity"];
  c[@"abortIndexIdentity"] = identity;
  if (![self store:c error:error] || ![_journal writeArtifact:current named:c[@"abortBeforeArtifact"] error:error] ||
      ![_journal writeArtifact:inverse named:c[@"abortAfterArtifact"] error:error]) return NO;
  __block NSError *recordError = nil;
  for (NSString *name in @[c[@"abortSourceName"],c[@"abortLockName"]]) {
    NSData *bytes = [name isEqual:c[@"abortLockName"]] ? NSData.data : inverse;
    NSString *key = [name isEqual:c[@"abortLockName"]] ? @"abortLockIdentity" : @"abortSourceIdentity";
    if (![_journal stageOwned:name parent:_journal.transactionFD mode:0600 bytes:bytes record:^BOOL(struct stat st) {
      c[key] = HGIIdentity(st); return [self store:c error:&recordError];
    } error:error]) { if (error && recordError) *error = recordError; return NO; }
  }
  return [self prepareReplacementLocks:error];
}
- (BOOL)resetInversePreparation:(NSError **)error {
  NSMutableDictionary *progress = [[_journal readState:error][@"progress"] mutableCopy];
  if (!progress) return NO;
  if (![@"inverse" isEqual:progress[@"fileDirection"]] && !progress[@"inverseChanges"]) return YES;
  progress[@"fileDirection"] = @"forward";
  for (NSString *key in @[@"inverseChanges",@"inverse-files",@"inverse-fileDirectories",@"inverse-filesPrepared"]) [progress removeObjectForKey:key];
  return [_journal replaceProgress:progress error:error];
}
- (BOOL)prepareAcknowledgment:(HoliNativeGit *)native root:(NSString *)root entries:(NSDictionary *)entries
    policy:(NSInteger (^)(NSString *))policy error:(NSError **)error {
  if (![self validateOwnership:error] || ![self retainedGuards:error] || ![self noForeignLocks:error]) return NO;
  NSDictionary *state = [_journal readState:error], *a = state[@"plan"][@"authorization"];
  NSDictionary *coordinator = state[@"progress"][@"coordinator"], *previous = coordinator[@"acknowledgment"];
  if (!state || !HGIVerifyRetainedIndex(_journal,a,error) || !HGIVerifyMergedPublication(native,root,a,error)) return NO;
  NSDictionary *identity = nil;
  id before = [self metadata:@"index" identity:&identity error:error];
  if (![before isKindOfClass:NSData.class]) return HGIFailure(error,@"Acknowledgment requires a valid current index");
  NSData *accepted = [_journal readArtifactNamed:previous[@"resultIndex"] ?: @"target-index" error:error];
  if (!accepted) return NO;
  BOOL sameIndex = [before isEqual:accepted];
  if (previous ? (!sameIndex || ![identity isEqual:previous[@"indexIdentity"]]) :
      (sameIndex && ![identity isEqual:coordinator[@"publications"][@"index"][@"sourceIdentity"]]))
    return HGIFailure(error,@"Retained index changed since consent");
  NSSet *scope = HGIResolutionScope(a[@"requiredPaths"],entries);
  NSMutableDictionary *spellings = [NSMutableDictionary dictionary];
  for (NSString *path in scope) {
    NSString *folded = path.precomposedStringWithCanonicalMapping.lowercaseString;
    if (spellings[folded] && ![spellings[folded] isEqual:path]) return HGIFailure(error,@"Resolution aliases a retained path");
    spellings[folded] = path;
  }
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo) return NO;
  NSString *tree = nil;
  NSSet *objects = HNGLooseObjects(snapshot.path);
  NSDictionary *witnesses = git_repository_state(repo) == GIT_REPOSITORY_STATE_NONE ? HGICaptureResolutionFiles(_journal,entries,scope,nil,policy,repo,error) : nil;
  if ([entries isEqual:previous[@"entries"]] && [witnesses isEqual:previous[@"witnesses"]]) {
    git_repository_free(repo);
    if (![snapshot closeWithError:error] || !HGIVerifyResolutionObjects(native,root,_journal,previous,error)) return NO;
    NSDictionary *currentIdentity = nil;
    id current = [self metadata:@"index" identity:&currentIdentity error:error];
    return ([current isEqual:accepted] && [currentIdentity isEqual:identity] && [self retainedGuards:error] && [self noForeignLocks:error] &&
      [HGICaptureResolutionFiles(_journal,entries,scope,witnesses,policy,NULL,error) isEqual:witnesses]) ||
      HGIFailure(error,@"Resolution changed before acknowledgment replay");
  }
  NSData *after = witnesses ? HGIBuildResolutionIndex(_journal,snapshot,repo,entries,before,previous[@"entries"],&tree,error) : nil;
  NSString *attempt = NSUUID.UUID.UUIDString;
  NSMutableDictionary *ack = after ? [@{@"id":attempt,@"mergeId":state[@"uuid"],@"headOid":a[@"headOid"],@"incomingOid":a[@"incomingOid"],
    @"baseOid":a[@"baseOid"],@"treeOid":tree,@"entries":entries,@"witnesses":witnesses,@"inverseVersion":@2,
    @"beforeIndex":[@"abort-before-" stringByAppendingString:attempt],@"resultIndex":[@"abort-after-" stringByAppendingString:attempt]} mutableCopy] : nil;
  NSUInteger budget = [before length] + after.length, records = [state[@"artifacts"] count] + 4;
  for (NSDictionary *artifact in state[@"artifacts"]) budget += [artifact[@"size"] unsignedIntegerValue];
  NSArray *inverse = ack ? HGIResolutionInverseChanges(a,ack) : nil;
  BOOL ok = ack && records <= 1000 && budget <= 128 * 1024 * 1024 &&
    HGIVerifyAcknowledgedInversePermissions(state,inverse,error) &&
    HGIResolutionInverseArtifacts(_journal,repo,inverse,&budget,&records,NO,error) &&
    HNGVerifyResultTree(repo,tree,entries,error);
  NSUInteger manifestBudget = HGIJSON(state,error).length + (ack ? HGIJSON(ack,error).length : 0) + 8192 + inverse.count * 3072 + records * 256;
  if (ok && manifestBudget > 65536) ok = HGIFailure(error,@"Acknowledgment exceeds durable evidence bounds");
  ok = ok && [_journal validateFence:error] && HNGInstallTreeObjects(snapshot.path,objects,_journal.rootFD,_journal.gitFD,repo,error);
  git_repository_free(repo);
  if (![snapshot closeWithError:error]) return NO;
  if (!ok) return (error && *error) ? NO : HGIFailure(error,@"Cannot prepare the authorized merge resolution");
  if (![self resetInversePreparation:error] || ![self discardIndexPreparation:error] ||
      ![self stageIndexReplacementFrom:before identity:identity to:after absent:NO attempt:attempt error:error]) return NO;
  NSMutableDictionary *c = [[self coordinator:error] mutableCopy];
  if (!c) return NO;
  ack[@"indexIdentity"] = c[@"abortSourceIdentity"];
  NSDictionary *currentIdentity = nil;
  id current = [self metadata:@"index" identity:&currentIdentity error:error];
  if (![before isEqual:current] || ![identity isEqual:currentIdentity] || ![self retainedGuards:error] || ![self noForeignLocks:error] ||
      !HGIVerifyResolutionObjects(native,root,_journal,ack,error) ||
      ![HGICaptureResolutionFiles(_journal,entries,scope,witnesses,policy,NULL,error) isEqual:witnesses])
    return HGIFailure(error,@"Resolution changed before acknowledgment");
  c[@"acknowledgment"] = ack;
  c[@"phase"] = @"acknowledging";
  if (![self store:c error:error]) return NO;
  if (_checkpoint) _checkpoint(@"acknowledging",@"");
  return YES;
}
- (BOOL)resumeAcknowledgment:(NSError **)error {
  if (![self validateOwnership:error] || ![self retainedGuards:error]) return NO;
  NSDictionary *c = [self coordinator:error]; if (!c) return NO;
  if ([c[@"phase"] isEqual:@"acknowledging"] &&
      (![self replaceWitnessedIndexUndoingFiles:NO event:@"acknowledgment" error:error] || ![self phase:@"acknowledgment-cleanup" error:error])) return NO;
  NSDictionary *displacedIdentity = nil;
  id displaced = HGIRead(_journal.transactionFD,@"abort-displaced-index",&displacedIdentity,error);
  NSData *original = [_journal readArtifactNamed:c[@"acknowledgment"][@"beforeIndex"] error:error];
  if (!displaced || !original || (displaced != NSNull.null &&
      (![displacedIdentity isEqual:c[@"abortIndexIdentity"]] || ![displaced isEqual:original])))
    return HGIFailure(error,@"Acknowledgment displaced index changed before cleanup");
  if (![self removePrivate:@"abort-displaced-index" identity:c[@"abortIndexIdentity"] error:error] || ![self releaseLocks:error]) return NO;
  NSMutableDictionary *settled = [[self coordinator:error] mutableCopy]; if (!settled) return NO;
  for (NSString *key in settled.allKeys) if ([key hasPrefix:@"abort"]) [settled removeObjectForKey:key];
  settled[@"phase"] = @"settled";
  if (![self store:settled error:error]) return NO;
  if (_checkpoint) _checkpoint(@"acknowledged",@"");
  return YES;
}
- (BOOL)prepareAbort:(HoliNativeGit *)native root:(NSString *)root error:(NSError **)error {
  if (![self validateOwnership:error] || ![self retainedGuards:error] || ![self noForeignLocks:error] ||
      ![self resetInversePreparation:error] || ![self discardIndexPreparation:error]) return NO;
  NSDictionary *state = [_journal readState:error]; if (!state) return NO;
  NSDictionary *coordinator = state[@"progress"][@"coordinator"], *ack = coordinator[@"acknowledgment"];
  if (ack && (!HGIVerifyMergedPublication(native,root,state[@"plan"][@"authorization"],error) ||
      !HGIVerifyResolutionObjects(native,root,_journal,ack,error))) return NO;
  if (ack ? !HGIVerifyResolutionWorking(_journal,state[@"plan"],ack,error) : !HGIPreflightAbortIntegrationFiles(_journal,error)) return NO;
  NSDictionary *identity = nil; id current = [self metadata:@"index" identity:&identity error:error];
  if (![current isKindOfClass:NSData.class]) return HGIFailure(error,@"Abort requires a valid current index");
  NSData *retainedIndex = [_journal readArtifactNamed:ack[@"resultIndex"] ?: @"target-index" error:error];
  if (!retainedIndex || !coordinator) return NO;
  if ([current isEqual:retainedIndex] && ![identity isEqual:ack[@"indexIdentity"] ?: coordinator[@"publications"][@"index"][@"sourceIdentity"]]) return HGIFailure(error,@"Retained index inode was replaced");
  BOOL inverseAbsent = NO;
  NSData *inverse = HGIInverseIndex(native,root,_journal,current,&inverseAbsent,error); if (!inverse) return NO;
  state = [_journal readState:error]; if (!state) return NO;
  NSUInteger bytesBudget = [current length] + inverse.length, recordsBudget = [state[@"artifacts"] count] + 2;
  for (NSDictionary *artifact in state[@"artifacts"]) bytesBudget += [artifact[@"size"] unsignedIntegerValue];
  NSArray *changes = ack ? HGIResolutionInverseChanges(state[@"plan"][@"authorization"],ack) : state[@"plan"][@"changes"];
  for (NSDictionary *change in (ack ? @[] : changes)) if (change[@"old"] != NSNull.null) {
    struct stat st;
    if (fstatat(_journal.transactionFD,[change[@"oldSlot"] fileSystemRepresentation],&st,AT_SYMLINK_NOFOLLOW) || st.st_size < 0) return HGIFailure(error,@"Abort preimage unavailable");
    bytesBudget += (NSUInteger)st.st_size; recordsBudget++;
  }
  NSUInteger manifestBudget = HGIJSON(state,error).length + 8192 + changes.count * 3072 + recordsBudget * 256;
  if (bytesBudget > 128 * 1024 * 1024 || recordsBudget > 1000 || manifestBudget > 65536) return HGIFailure(error,@"Abort exceeds durable evidence bounds");
  if (ack) {
    if (!HGIVerifyAcknowledgedInversePermissions(state,changes,error)) return NO;
    HoliGitSnapshot *snapshot = nil;
    git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error];
    if (!repo) return NO;
    BOOL ok = HGIResolutionInverseArtifacts(_journal,repo,changes,&bytesBudget,&recordsBudget,YES,error);
    git_repository_free(repo);
    if (![snapshot closeWithError:error] || !ok) return NO;
    NSMutableDictionary *progress = [[_journal readState:error][@"progress"] mutableCopy]; if (!progress) return NO;
    progress[@"inverseChanges"] = changes;
    progress[@"fileDirection"] = @"inverse";
    if (![_journal replaceProgress:progress error:error] || !HGIPreflightIntegrationFiles(_journal,changes,error) ||
        !HGIVerifyResolutionWorking(_journal,state[@"plan"],ack,error)) return NO;
  } else if (!HGIPrepareAbortIntegrationFiles(_journal,error)) return NO;
  return [self stageIndexReplacementFrom:current identity:identity to:inverse absent:inverseAbsent attempt:NSUUID.UUID.UUIDString error:error] &&
    [self phase:@"aborting" error:error];
}
- (BOOL)replacementLocksAreOwnedOrAbsent:(NSError **)error {
  NSDictionary *state = [_journal readState:error], *c = [self coordinator:error]; if (!state || !c) return NO;
  for (NSString *path in state[@"plan"][@"lockPaths"]) {
    int parent = [self parent:path error:error]; if (parent < 0) return NO;
    struct stat lock;
    BOOL exists = !fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&lock,AT_SYMLINK_NOFOLLOW);
    int saved = errno; close(parent);
    if (exists ? (!HGIMatches(lock,c[@"abortLocks"][path][@"identity"] ?: ([path isEqual:@"index.lock"] ? c[@"abortLockIdentity"] : nil)) || !S_ISREG(lock.st_mode) || lock.st_nlink != 1) : saved != ENOENT)
      return HGIFailure(error,@"Foreign Git lock prevents index replay");
  }
  return YES;
}
- (BOOL)replaceWitnessedIndexUndoingFiles:(BOOL)undo event:(NSString *)event error:(NSError **)error {
  NSDictionary *c = [self coordinator:error]; if (!c || ![self replacementLocksAreOwnedOrAbsent:error]) return NO;
  if (![self prepareReplacementLocks:error] || ![self locks:YES cleaning:NO error:error] || ![self retainedGuards:error]) return NO;
  NSDictionary *currentIdentity = nil; id bytes = [self metadata:@"index" identity:&currentIdentity error:error];
  NSData *before = [_journal readArtifactNamed:c[@"abortBeforeArtifact"] error:error], *after = [_journal readArtifactNamed:c[@"abortAfterArtifact"] error:error];
  if (!before || !after || !bytes) return NO;
  BOOL installed = ![c[@"abortIndexAbsent"] boolValue] && [currentIdentity isEqual:c[@"abortSourceIdentity"]] && [bytes isEqual:after];
  BOOL original = [currentIdentity isEqual:c[@"abortIndexIdentity"]] && [bytes isEqual:before];
  struct stat displaced;
  BOOL hasDisplaced = !fstatat(_journal.transactionFD,"abort-displaced-index",&displaced,AT_SYMLINK_NOFOLLOW);
  if (!hasDisplaced && errno != ENOENT) return HGIFailure(error,@"Cannot inspect displaced index");
  if (original && hasDisplaced) return HGIFailure(error,@"Original index appears at two names");
  if (![c[@"abortIndexAbsent"] boolValue] && !installed) {
    NSDictionary *source = nil;
    id sourceBytes = HGIRead(_journal.transactionFD,c[@"abortSourceName"],&source,error);
    if (![source isEqual:c[@"abortSourceIdentity"]] || ![sourceBytes isEqual:after]) return HGIFailure(error,@"Prepared index replacement changed");
  }
  if ([c[@"abortIndexAbsent"] boolValue] && hasDisplaced && bytes == NSNull.null) installed = YES;
  if (hasDisplaced && !HGIMatches(displaced,c[@"abortIndexIdentity"])) return HGIFailure(error,@"Displaced index changed");
  if (hasDisplaced) {
    id displacedBytes = HGIRead(_journal.transactionFD,@"abort-displaced-index",NULL,error);
    if (![displacedBytes isEqual:before]) return HGIFailure(error,@"Displaced index content changed");
  }
  if (!installed && !original && !(bytes == NSNull.null && hasDisplaced)) return HGIFailure(error,@"Newer index prevents replay");
  if (![self locks:NO cleaning:NO error:error] || (undo && !HGIApplyAbortIntegrationFiles(_journal,_checkpoint,error))) return NO;
  NSDictionary *checkedIdentity = nil; id checkedBytes = [self metadata:@"index" identity:&checkedIdentity error:error];
  if (!checkedBytes || ![checkedIdentity isEqual:currentIdentity] || ![checkedBytes isEqual:bytes] || ![self locks:NO cleaning:NO error:error] || ![self retainedGuards:error]) return HGIFailure(error,@"Index changed during publication");
  if (original) {
    if (![_journal validateFence:error] || renameatx_np(_journal.gitFD,"index",_journal.transactionFD,"abort-displaced-index",RENAME_EXCL) || fsync(_journal.gitFD) || fsync(_journal.transactionFD)) return HGIFailure(error,@"Witnessed index displacement failed");
    if (_checkpoint) _checkpoint([event stringByAppendingString:@"-index-displaced"],@"index");
  }
  if (!installed) {
    NSDictionary *displacedIdentity = nil;
    id displacedBytes = HGIRead(_journal.transactionFD,@"abort-displaced-index",&displacedIdentity,error);
    if (![displacedIdentity isEqual:c[@"abortIndexIdentity"]] || ![displacedBytes isEqual:before]) return HGIFailure(error,@"Displacement captured a different index");
    if (![self locks:NO cleaning:NO error:error] || ![self retainedGuards:error]) return NO;
    if (![c[@"abortIndexAbsent"] boolValue]) {
      NSDictionary *identity = nil;
      struct stat verified, named;
      NSString *name = c[@"abortSourceName"];
      id source = HGIReadGeneration(_journal.transactionFD,name,&identity,&verified,error);
      if (![source isEqual:after] || ![identity isEqual:c[@"abortSourceIdentity"]] || ![_journal validateFence:error] ||
          fstatat(_journal.transactionFD,name.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW) || !HGIMetadataGeneration(named,verified) ||
          renameatx_np(_journal.transactionFD,name.fileSystemRepresentation,_journal.gitFD,"index",RENAME_EXCL) ||
          fsync(_journal.gitFD) || fsync(_journal.transactionFD)) return HGIFailure(error,@"Witnessed index publication failed");
    }
    if (_checkpoint) _checkpoint([event stringByAppendingString:@"-index-published"],@"index");
  }
  NSDictionary *publishedIdentity = nil; id publishedBytes = [self metadata:@"index" identity:&publishedIdentity error:error];
  if ([c[@"abortIndexAbsent"] boolValue] ? publishedBytes != NSNull.null : (![publishedIdentity isEqual:c[@"abortSourceIdentity"]] || ![publishedBytes isEqual:after])) return HGIFailure(error,@"Published index changed");
  return YES;
}
- (BOOL)resumeAbort:(NSError **)error {
  if (![self validateOwnership:error]) return NO;
  NSDictionary *state = [_journal readState:error], *c = [self coordinator:error]; if (!state || !c) return NO;
  if (![self retainedGuards:error]) return NO;
  if (![c[@"phase"] isEqual:@"aborted"]) {
    if (c[@"acknowledgment"] && !HGIVerifyAcknowledgedInversePermissions(state,state[@"progress"][@"inverseChanges"],error)) return NO;
    if (![self replaceWitnessedIndexUndoingFiles:YES event:@"abort" error:error]) return NO;
    if (![self phase:@"aborted" error:error]) return NO;
  }
  if (!HGICleanupAbortedIntegrationFiles(_journal,error)) return NO;
  if ([c[@"abortIndexAbsent"] boolValue] && ![self removePrivate:c[@"abortSourceName"] identity:c[@"abortSourceIdentity"] error:error]) return NO;
  if (![self removePrivate:@"abort-displaced-index" identity:c[@"abortIndexIdentity"] error:error]) return NO;
  if ([self coordinator:error][@"abortLocks"]) {
    if (![self releaseLocks:error]) return NO;
  } else {
    struct stat lock;
    if (!fstatat(_journal.gitFD,"index.lock",&lock,AT_SYMLINK_NOFOLLOW)) {
      if (!HGIMatches(lock,c[@"abortLockIdentity"]) || !S_ISREG(lock.st_mode) || lock.st_nlink != 1 || ![_journal validateFence:error] ||
          renameatx_np(_journal.gitFD,"index.lock",_journal.transactionFD,"abort-lock-retired",RENAME_EXCL) || fsync(_journal.gitFD) || fsync(_journal.transactionFD)) return HGIFailure(error,@"Abort lock retirement failed");
    } else if (errno != ENOENT) return HGIFailure(error,@"Cannot inspect abort lock");
    if (![self removePrivate:@"abort-lock-retired" identity:c[@"abortLockIdentity"] error:error]) return NO;
  }
  for (NSDictionary *p in state[@"plan"][@"publications"]) {
    id old = c[@"metadata"][p[@"path"]];
    if (old != NSNull.null && ![self removePrivate:p[@"oldSlot"] identity:old error:error]) return NO;
    NSMutableDictionary *next = [[self coordinator:error] mutableCopy], *all = [next[@"publications"] mutableCopy], *w = [all[p[@"path"]] mutableCopy];
    w[@"cleanup"] = @YES; all[p[@"path"]] = w; next[@"publications"] = all;
    if (![self store:next error:error]) return NO;
  }
  if (![self phase:@"complete" error:error]) return NO;
  return [_journal finalizeCompleted:error];
}
- (BOOL)resume:(NSError **)error {
  NSDictionary *state = [_journal readState:error], *c = [self coordinator:error]; if (!state || !c) return NO;
  NSString *phase = c[@"phase"]; NSDictionary *plan = state[@"plan"];
  if (!HGIDurablePlan(plan,state) || !HGIProgressForPlan(state) || !HGIArtifactRecords(state)) return HGIFailure(error,@"Malformed durable integration plan or ownership progress");
  if (!phase || [phase isEqual:@"preparing"]) return [self abandonPreparation:error];
  if ([phase isEqual:@"settled"]) return YES;
  if ([@[@"aborting",@"aborted"] containsObject:phase] && ![self validateOwnership:error]) return NO;
  if ([plan[@"version"] isEqual:@2] && phase && ![phase isEqual:@"preparing"] && ![phase isEqual:@"complete"] && ![phase isEqual:@"aborted"] && !HGIVerifyRetainedIndex(_journal,plan[@"authorization"],error)) return NO;
  if ([phase isEqual:@"settling"]) return [self settle:error];
  if ([@[@"acknowledging",@"acknowledgment-cleanup"] containsObject:phase]) return [self resumeAcknowledgment:error];
  if ([phase isEqual:@"aborting"] || [phase isEqual:@"aborted"]) return [self resumeAbort:error];
  if ([phase isEqual:@"complete"]) return [_journal finalizeCompleted:error];
  if ([phase isEqual:@"cleaning"] || [phase isEqual:@"committed"]) return [self cleanup:error];
  if (![@[@"staged",@"locked",@"files",@"metadata"] containsObject:phase]) return HGIFailure(error,@"Unknown transaction phase");
  if (![self locks:YES cleaning:NO error:error] || ![self validateMetadata:NO error:error]) return NO;
  if ([phase isEqual:@"staged"] && ![self phase:@"locked" error:error]) return NO;
  if ([phase isEqual:@"staged"] || [phase isEqual:@"locked"] || [phase isEqual:@"files"]) {
    if (![phase isEqual:@"files"] && plan[@"premergePermissions"] &&
        ![HGICapturePremergePermissions(_journal.rootFD,plan[@"authorization"][@"oldEntries"],error) isEqual:plan[@"premergePermissions"]])
      return HGIFailure(error,@"Original working permissions changed before publication");
    NSMutableDictionary *unchanged = [plan[@"authorization"][@"oldEntries"] mutableCopy];
    for (NSDictionary *change in plan[@"changes"]) [unchanged removeObjectForKey:change[@"path"]];
    if (!HNGVerifyTrackedIntegrationFiles(state[@"root"],unchanged,error) || !HGIPreflightIntegrationFiles(_journal,plan[@"changes"],error)) return NO;
    if (![self phase:@"files" error:error]) return NO;
    if (!HGIApplyIntegrationFiles(_journal,plan[@"changes"],^(NSString *p, NSString *path) { if (self.checkpoint) self.checkpoint([@"file-" stringByAppendingString:p],path); },error)) return NO;
    if (![self phase:@"metadata" error:error]) return NO;
  }
  for (NSDictionary *publication in plan[@"publications"]) if (![self publish:publication error:error]) return NO;
  if ([plan[@"version"] isEqual:@2]) {
    if (![self validateMetadata:NO error:error] || ![self verifyFiles:error] || ![self phase:@"settling" error:error]) return NO;
    return [self settle:error];
  }
  if (![self validateMetadata:NO error:error] || ![self verifyFiles:error] || ![self phase:@"committed" error:error] || ![self phase:@"cleaning" error:error]) return NO;
  return [self cleanup:error];
}
@end

static BOOL HGIVerifyMergedPublication(HoliNativeGit *native, NSString *root, NSDictionary *plan, NSError **error) {
  if ([plan[@"outcome"] isEqual:@"retained-conflict"]) {
    HoliGitSnapshot *snapshot = nil;
    git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error]; if (!repo) return NO;
    git_oid head, incoming, base;
    BOOL ok = !git_oid_fromstr(&head,[plan[@"headOid"] UTF8String]) && !git_oid_fromstr(&incoming,[plan[@"incomingOid"] UTF8String]) &&
      !git_merge_base(&base,repo,&head,&incoming) && [plan[@"baseOid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&base)]] &&
      HNGVerifyCommitTree(repo,plan[@"headOid"],plan[@"oldEntries"],error) && HNGVerifyCommitTree(repo,plan[@"incomingOid"],plan[@"incomingEntries"],error) &&
      HNGVerifyCommitTree(repo,plan[@"baseOid"],plan[@"baseEntries"],error);
    git_repository_free(repo);
    return [snapshot closeWithError:error] && (ok ? YES : HGIFailure(error,@"Retained commit evidence changed"));
  }
  if (![plan[@"outcome"] isEqual:@"merged"]) return YES;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo) return NO;
  git_oid target, head, incoming, base;
  git_commit *commit = NULL;
  int rc = git_oid_fromstr(&target, [plan[@"targetOid"] UTF8String]);
  if (rc == 0) rc = git_oid_fromstr(&head, [plan[@"headOid"] UTF8String]);
  if (rc == 0) rc = git_oid_fromstr(&incoming, [plan[@"incomingOid"] UTF8String]);
  if (rc == 0) rc = git_merge_base(&base, repo, &head, &incoming);
  if (rc == 0 && ![plan[@"baseOid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&base)]]) rc = GIT_EINVALIDSPEC;
  if (rc == 0) rc = git_commit_lookup(&commit, repo, &target);
  BOOL ok = rc == 0 && git_commit_parentcount(commit) == 2 &&
    git_oid_equal(git_commit_parent_id(commit, 0), &head) && git_oid_equal(git_commit_parent_id(commit, 1), &incoming) &&
    HNGVerifyCommitTree(repo, plan[@"headOid"], plan[@"oldEntries"], error) &&
    HNGVerifyCommitTree(repo, plan[@"incomingOid"], plan[@"incomingEntries"], error) &&
    HNGVerifyCommitTree(repo, plan[@"baseOid"], plan[@"baseEntries"], error) &&
    HNGVerifyCommitTree(repo, plan[@"targetOid"], plan[@"newEntries"], error);
  git_commit_free(commit); git_repository_free(repo);
  BOOL closed = [snapshot closeWithError:error];
  return ok && closed ? YES : HGIFailure(error,@"Merged publication objects changed");
}
static BOOL HGISafeRecoveryRepository(HoliNativeGit *native, NSString *root, NSError **error) {
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [native openSafeRepository:root snapshot:&snapshot error:error]; if (!repo) return NO;
  BOOL ok = git_repository_state(repo) == GIT_REPOSITORY_STATE_NONE;
  git_repository_free(repo);
  return [snapshot closeWithError:error] && (ok ? YES : HGIFailure(error,@"Repository operation prevents recovery"));
}
static BOOL HGIWrapFailure(NSError **error, NSString *transaction) {
  NSError *underlying = error ? *error : nil;
  if (error) *error = [NSError errorWithDomain:@"HoliGitIntegration" code:EBUSY userInfo:@{
    NSLocalizedDescriptionKey:@"Native integration needs recovery; retain the checkout, authorize the recorded plan and retry recoverIntegration",
    @"recoveryNeeded":@YES,@"transactionPath":transaction ?: @"",NSUnderlyingErrorKey:underlying ?: HNGPathError(EIO,@"Integration incomplete")}];
  return NO;
}
static NSArray *HGIUnfinished(NSArray *inventory) {
  NSMutableArray *unfinished = [NSMutableArray array];
  for (NSDictionary *record in inventory)
    if (![record[@"finalized"] boolValue] && ![record[@"reclamation"] boolValue]) [unfinished addObject:record];
  return unfinished;
}
static BOOL HGICompactCompleted(NSString *root, HoliGitMutationLease *lease, NSArray *inventory, HoliGitIntegrationCheckpoint checkpoint, NSError **error) {
  if (![HoliGitIntegrationJournal resumeReclamationAtRoot:root lease:lease checkpoint:checkpoint error:error]) return NO;
  for (NSDictionary *record in inventory) {
    if (![record[@"finalized"] boolValue]) continue;
    HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openAtPath:record[@"path"] lease:lease error:error];
    if (!journal) return NO;
    journal.checkpoint = checkpoint;
    NSDictionary *state = [journal readState:error];
    BOOL ok = [state isEqual:record[@"manifest"]] && [journal finalizeCompleted:error];
    [journal close];
    if (!ok) return HGIFailure(error,@"Completed transaction changed during reclamation");
  }
  NSArray *remaining = HGITransactions(root,error);
  if (!remaining) return NO;
  for (NSDictionary *record in remaining)
    if ([record[@"finalized"] boolValue] || [record[@"reclamation"] boolValue])
      return HGIFailure(error,@"New completed evidence appeared during reclamation");
  return YES;
}
static BOOL HGINoPendingCommit(NSString *root, NSError **error) {
  NSDictionary *commit = [HoliGitIntegrationJournal commitInventoryAtRoot:root error:error];
  return (commit && !commit.count) || HGIFailure(error,@"Recover the pending commit before integrating");
}
BOOL HGIRecoverIntegration(HoliNativeGit *native, NSString *root, HoliGitIntegrationAuthorizer authorize, HoliGitIntegrationCheckpoint checkpoint, NSError **error) {
  BOOL absent = NO;
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease =
    [HoliGitMutationLease acquireAtRoot:root absent:&absent error:error];
  if (absent) return YES;
  if (!lease || !HGINoPendingCommit(root,error)) return HGIWrapFailure(error,nil);
  NSArray *inventory = HGITransactions(root,error); if (!inventory) return HGIWrapFailure(error,nil);
  NSArray *transactions = HGIUnfinished(inventory);
  if (transactions.count > 1) { HGIFailure(error,@"Multiple unfinished transactions need inspection"); return HGIWrapFailure(error,nil); }
  if (!HGICompactCompleted(root,lease,inventory,checkpoint,error)) return HGIWrapFailure(error,nil);
  NSArray *fresh = HGITransactions(root,error);
  if (!fresh || ![HGIUnfinished(fresh) isEqual:transactions]) {
    HGIFailure(error,@"Unfinished evidence changed during reclamation"); return HGIWrapFailure(error,nil);
  }
  for (NSDictionary *record in transactions) {
    NSDictionary *plan = record[@"manifest"][@"plan"];
    NSDictionary *manifest = record[@"manifest"], *c = manifest[@"progress"][@"coordinator"], *ack = c[@"acknowledgment"];
    if ([c[@"phase"] isEqual:@"settled"]) continue;
    if ((![plan[@"version"] isEqual:@1] && ![plan[@"version"] isEqual:@2]) || !HGIAuthorize(plan[@"authorization"],authorize,error)) return HGIWrapFailure(error,record[@"path"]);
    if (ack && !HGIAuthorize(HGIResolutionAuthorization(plan[@"authorization"],ack[@"entries"]),authorize,error)) return HGIWrapFailure(error,record[@"path"]);
    HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openAtPath:record[@"path"] lease:lease error:error];
    if (!journal) return HGIWrapFailure(error,record[@"path"]);
    if ([c[@"phase"] isEqual:@"completing"]) {
      HGITransaction *transaction = [HGITransaction new];
      transaction.journal = journal; transaction.checkpoint = checkpoint; journal.checkpoint = checkpoint;
      NSDictionary *owners = [transaction privateOwners:error];
      BOOL ok = owners && [[journal readState:error] isEqual:manifest];
      if (ok) {
        HGCRetainedDisposition disposition = HGCRecoverRetainedCommit(native,journal,owners,^BOOL(NSError **validationError) {
          return HGIVerifyMergedPublication(native,root,plan[@"authorization"],validationError) &&
            HGIVerifyResolutionEvidence(native,root,journal,ack,plan[@"authorization"],validationError);
        },error);
        switch (disposition) {
          case HGCRetainedAbandoned: ok = HGCClearAbandonedCommit(journal,error); break;
          case HGCRetainedPublished: ok = [transaction finishCompletion:error]; break;
          case HGCRetainedRefused: ok = NO; break;
        }
      }
      [journal close];
      if (!ok) return HGIWrapFailure(error,record[@"path"]);
      continue;
    }
    HGITransaction *ownership = [HGITransaction new]; ownership.journal = journal;
    if (![ownership validateOwnership:error] ||
        (ack && ![ownership replacementLocksAreOwnedOrAbsent:error]) || !HGISafeRecoveryRepository(native,root,error) || !HGIVerifyMergedPublication(native,root,plan[@"authorization"],error) ||
        (ack && ![@[@"aborted",@"complete"] containsObject:c[@"phase"]] && !HGIVerifyResolutionObjects(native,root,journal,ack,error))) {
      [journal close]; return HGIWrapFailure(error,record[@"path"]);
    }
    NSDictionary *state = [journal readState:error];
    if (!state || ![state isEqual:manifest]) { [journal close]; HGIFailure(error,@"Transaction changed during authorization"); return HGIWrapFailure(error,record[@"path"]); }
    HGITransaction *transaction = [HGITransaction new]; transaction.journal = journal; transaction.checkpoint = checkpoint; journal.checkpoint = checkpoint;
    BOOL ok = [transaction resume:error]; [journal close];
    if (!ok) return HGIWrapFailure(error,record[@"path"]);
  }
  transactions = HGITransactions(root,error);
  if (transactions) {
    BOOL settled = YES;
    for (NSDictionary *record in transactions) settled = settled && [record[@"manifest"][@"progress"][@"coordinator"][@"phase"] isEqual:@"settled"];
    if (settled) return YES;
  }
  HGIFailure(error,@"Unowned transaction remnants retained"); return HGIWrapFailure(error,nil);
}

NSDictionary *HGIIntegrateManaged(HoliNativeGit *native, NSString *root, NSString *identityJSON, HoliGitIntegrationAuthorizer authorize, HoliGitIntegrationCheckpoint checkpoint, NSError **error) {
  return HGIIntegrateManagedWithMetadata(native, root, identityJSON, nil, authorize, checkpoint, error);
}
NSDictionary *HGIIntegrateManagedWithMetadata(HoliNativeGit *native, NSString *root, NSString *identityJSON, NSString *metadata, HoliGitIntegrationAuthorizer authorize, HoliGitIntegrationCheckpoint checkpoint, NSError **error) {
  if (metadata && !HNGCommitMetadata(metadata)) { HGIFailure(error,@"Invalid integration commit metadata"); return nil; }
  NSData *json = [identityJSON isKindOfClass:NSString.class] ? [identityJSON dataUsingEncoding:NSUTF8StringEncoding] : nil;
  NSDictionary *expected = json && json.length <= 16384 ? [NSJSONSerialization JSONObjectWithData:json options:0 error:error] : nil;
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease =
    [HoliGitMutationLease acquireAtRoot:root absent:NULL error:error];
  if (!lease || !HGINoPendingCommit(root,error)) { HGIWrapFailure(error,nil); return nil; }
  NSDictionary *identity = [[HoliManagedIdentity new] readIdentityAtRoot:root error:error];
  if (!identity || !HGIExpectedIdentity(expected,identity)) { HGIFailure(error,@"Expected managed identity changed"); return nil; }
  NSArray *pending = HGITransactions(root,error); if (!pending) { HGIWrapFailure(error,nil); return nil; }
  NSArray *unfinished = HGIUnfinished(pending);
  if (unfinished.count) {
    if ([unfinished[0][@"manifest"][@"progress"][@"coordinator"][@"phase"] isEqual:@"settled"]) HGIFailure(error,@"Abort the retained merge before integrating again");
    else { HGIFailure(error,@"Recover the unfinished integration before planning another"); HGIWrapFailure(error,unfinished[0][@"path"]); }
    return nil;
  }
  if (!HGICompactCompleted(root,lease,pending,checkpoint,error)) { HGIWrapFailure(error,nil); return nil; }
  identity = [native managedIdentity:root error:error];
  if (!identity || !HGIExpectedIdentity(expected,identity)) { HGIFailure(error,@"Expected managed identity changed"); return nil; }
  NSDictionary *plan = [native integrationPlan:root identity:identity[@"remote"] error:error]; if (!plan) return nil;
  if (!HGIExpectedIdentity(expected,plan[@"identity"])) { HGIFailure(error,@"Managed identity changed while planning"); return nil; }
  NSDictionary *authorization = HGIAuthorizationPlan(plan);
  NSArray *paths = HGIAuthorize(authorization,authorize,error); if (!paths) return nil;
  NSDictionary *prepared = [native prepareIntegration:root plan:plan authorizedPaths:paths metadata:metadata error:error]; if (!prepared) return nil;
  plan = prepared[@"plan"];
  BOOL retained = [plan[@"outcome"] isEqual:@"retained-conflict"];
  authorization = HGIAuthorizationPlan(plan);
  if (!HGIAuthorize(authorization,authorize,error) || !HGIVerifyMergedPublication(native,root,authorization,error)) return nil;
  NSMutableDictionary *receipt = [@{@"outcome":plan[@"outcome"],@"headOid":plan[@"headOid"],@"targetOid":plan[@"targetOid"],@"identity":identity} mutableCopy];
  if (plan[@"incomingOid"]) receipt[@"incomingOid"] = plan[@"incomingOid"];
  if (![plan[@"outcome"] isEqual:@"fast-forward"] && ![plan[@"outcome"] isEqual:@"merged"] && !retained) return receipt;
  NSString *branch = identity[@"branch"], *local = [@"refs/heads/" stringByAppendingString:branch];
  NSString *tracking = [@"refs/remotes/origin/" stringByAppendingString:branch];
  NSString *branchLog = [@"logs/" stringByAppendingString:local];
  NSArray *metadataPaths = @[@"index",@"HEAD",@"config",@"packed-refs",local,tracking,@"holi-managed.json",branchLog,@"logs/HEAD"];
  NSMutableArray *lockPaths = [NSMutableArray array];
  for (NSString *path in metadataPaths) [lockPaths addObject:[path stringByAppendingString:@".lock"]];
  int rootFD = HGIRoot(root,error), gitFD = rootFD >= 0 ? openat(rootFD,".git",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  if (rootFD >= 0) close(rootFD);
  if (gitFD < 0) { HGIFailure(error,@"Git namespace unavailable"); return nil; }
  if (![lease validateGitFD:gitFD error:error]) { close(gitFD); return nil; }
  NSMutableDictionary *images = [NSMutableDictionary dictionary], *identities = [NSMutableDictionary dictionary], *oldImages = [NSMutableDictionary dictionary];
  NSMutableArray *guards = [NSMutableArray array]; BOOL valid = YES; NSUInteger total = 0;
  NSMutableDictionary *capturedDirectories = [NSMutableDictionary dictionary];
  for (NSUInteger i = 0; i < metadataPaths.count; i++) {
    NSString *path = metadataPaths[i]; NSArray *parts = [path componentsSeparatedByString:@"/"]; int parent = dup(gitFD); NSString *prefix = @"";
    for (NSUInteger p = 0; parent >= 0 && p + 1 < parts.count; p++) {
      int next = openat(parent,[parts[p] fileSystemRepresentation],O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC); int e = errno; close(parent); parent = next;
      if (parent < 0) { if (e != ENOENT) valid = NO; break; }
      prefix = prefix.length ? [prefix stringByAppendingFormat:@"/%@",parts[p]] : parts[p];
      struct stat directory;
      if (fstat(parent,&directory) || (capturedDirectories[prefix] && !HGIMatches(directory,capturedDirectories[prefix]))) { valid = NO; break; }
      capturedDirectories[prefix] = HGIIdentity(directory);
    }
    NSDictionary *inode = nil; id bytes = parent >= 0 ? HGIRead(parent,path.lastPathComponent,&inode,error) : NSNull.null;
    if (parent >= 0) {
      NSString *lock = [path.lastPathComponent stringByAppendingString:@".lock"]; struct stat existingLock;
      if (fstatat(parent,lock.fileSystemRepresentation,&existingLock,AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT) valid = NO;
      close(parent);
    }
    if (!bytes) { valid = NO; break; }
    inode = inode ?: (id)NSNull.null; identities[path] = inode; oldImages[path] = bytes;
    id planned = plan[@"metadataImages"][path];
    if (planned && ![planned isEqual:(bytes == NSNull.null ? NSNull.null : [bytes base64EncodedStringWithOptions:0])]) { valid = NO; break; }
    NSString *artifact = [NSString stringWithFormat:@"metadata-old-%lu",(unsigned long)i];
    if (bytes != NSNull.null) { images[artifact] = bytes; total += [bytes length]; }
    [guards addObject:@{@"path":path,@"oldArtifact":bytes == NSNull.null ? NSNull.null : artifact}];
  }
  close(gitFD);
  if (!valid) { HGIFailure(error,@"Original metadata is unsafe or changed"); return nil; }
  NSString *line = [NSString stringWithFormat:@"%@ %@ Holi <holi@localhost> %lld +0000\tholi: %@\n",plan[@"headOid"],plan[@"targetOid"],(long long)[NSDate.date timeIntervalSince1970],plan[@"outcome"]];
  if (!retained) for (NSString *path in @[branchLog,@"logs/HEAD"]) {
    id old = oldImages[path]; NSData *bytes = old == NSNull.null ? NSData.data : old;
    if (bytes.length) {
      NSString *text = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
      NSArray *lines = [text componentsSeparatedByString:@"\n"];
      NSString *last = lines.count >= 2 ? lines[lines.count - 2] : nil;
      NSArray *fields = [last componentsSeparatedByString:@" "];
      if (!text || [text containsString:@"\0"] || ((const uint8_t *)bytes.bytes)[bytes.length - 1] != '\n' ||
          fields.count < 3 || !HGIOid(fields[0]) || ![fields[1] isEqual:plan[@"headOid"]] || ![last containsString:@"\t"]) {
        HGIFailure(error,@"Malformed or incoherent selected reflog"); return nil;
      }
    }
    NSMutableData *next = [bytes mutableCopy]; [next appendData:[line dataUsingEncoding:NSUTF8StringEncoding]];
    if (next.length > HGIMetadataLimit) { HGIFailure(error,@"Reflog exceeds artifact limit"); return nil; }
    images[[path isEqual:branchLog] ? @"target-branch-log" : @"target-head-log"] = next; total += next.length;
  }
  NSArray *publications = @[
    @{@"path":@"index",@"newArtifact":@"target-index",@"scratch":@"publish-index",@"oldSlot":@"displaced-index"},
    @{@"path":local,@"newArtifact":@"target-ref",@"scratch":@"publish-ref",@"oldSlot":@"displaced-ref"},
    @{@"path":branchLog,@"newArtifact":@"target-branch-log",@"scratch":@"publish-branch-log",@"oldSlot":@"displaced-branch-log"},
    @{@"path":@"logs/HEAD",@"newArtifact":@"target-head-log",@"scratch":@"publish-head-log",@"oldSlot":@"displaced-head-log"}];
  if (retained) publications = @[publications[0]];
  NSMutableDictionary *durablePlan = [@{@"version":retained ? @2 : @1,@"authorization":authorization,@"changes":prepared[@"changes"],@"metadata":guards,@"lockPaths":lockPaths,@"publications":publications} mutableCopy];
  if (retained) {
    int directory = HGIRoot(root,error);
    if (directory < 0) return nil;
    NSDictionary *permissions = HGICapturePremergePermissions(directory,authorization[@"oldEntries"],error);
    close(directory);
    if (!permissions) return nil;
    durablePlan[@"premergePermissions"] = permissions;
  }
  if (!HGIDurablePlan(durablePlan,identity)) { HGIFailure(error,@"Invalid durable integration plan"); return nil; }
  NSData *planBytes = HGIJSON(durablePlan,error);
  for (NSData *image in [prepared[@"images"] allValues]) total += image.length;
  total += [prepared[@"newIndex"] length] + 41;
  NSUInteger artifactCount = images.count + [prepared[@"images"] count] + 2;
  NSUInteger witnessBudget = 20000 + artifactCount * 256;
  NSMutableSet *parentPrefixes = [NSMutableSet set];
  for (NSString *path in lockPaths) {
    NSArray *parts = [path componentsSeparatedByString:@"/"]; NSString *prefix = @"";
    for (NSUInteger i = 0; i + 1 < parts.count; i++) {
      prefix = prefix.length ? [prefix stringByAppendingFormat:@"/%@",parts[i]] : parts[i]; [parentPrefixes addObject:prefix];
    }
    witnessBudget += 4 * [path lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
  }
  for (NSString *prefix in parentPrefixes) witnessBudget += 256 + [prefix lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
  for (NSDictionary *change in prepared[@"changes"]) witnessBudget += 2048 + 6 * [change[@"path"] lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
  if (!planBytes || planBytes.length > 32768 || planBytes.length + witnessBudget > 65536 || total > 128 * 1024 * 1024 ||
      ![prepared[@"newIndex"] isKindOfClass:NSData.class] || [prepared[@"newIndex"] length] > HGIMetadataLimit) { HGIFailure(error,@"Integration exceeds manifest or artifact bounds"); return nil; }
  HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] createAtRoot:root lease:lease remote:identity[@"remote"] branch:branch nativeId:identity[@"nativeId"] plan:planBytes error:error];
  if (!journal) { HGIWrapFailure(error,nil); return nil; }
  NSDictionary *created = [journal readState:error], *guard = plan[@"rootGuard"];
  BOOL sameRoot = created && [guard[@"root"] isEqual:created[@"root"]];
  for (NSString *key in @[@"rootDev",@"rootIno",@"gitDev",@"gitIno"]) {
    unsigned long long planned;
    sameRoot = sameRoot && [guard[key] isKindOfClass:NSNumber.class] && HNGParseUnsigned(guard[key], ULLONG_MAX, &planned) &&
      [created[key] isKindOfClass:NSString.class] && HNGUnsignedMatches(created[key], planned);
  }
  if (!sameRoot) { NSString *path = journal.transactionPath; [journal close]; HGIWrapFailure(error,path); return nil; }
  HGITransaction *transaction = [HGITransaction new]; transaction.journal = journal; transaction.checkpoint = checkpoint; journal.checkpoint = checkpoint;
  NSMutableDictionary *staging = [prepared mutableCopy]; staging[@"coordinatorImages"] = images; staging[@"metadataIdentities"] = identities; staging[@"capturedDirectories"] = capturedDirectories;
  BOOL staged = [transaction stage:staging error:error];
  if (!staged) {
    NSError *refusal = error ? *error : nil, *cleanupError = nil;
    NSDictionary *state = [journal readState:&cleanupError];
    NSString *phase = state[@"progress"][@"coordinator"][@"phase"];
    if (state && (!phase || [phase isEqual:@"preparing"]) &&
        [transaction abandonPreparation:&cleanupError]) {
      [journal close];
      if (error) *error = refusal;
      return nil;
    }
    if (error && cleanupError) *error = cleanupError;
  }
  BOOL ok = staged && [transaction resume:error];
  NSString *transactionPath = journal.transactionPath; [journal close];
  if (!ok) { HGIWrapFailure(error,transactionPath); return nil; }
  pending = HGITransactions(root,error);
  if (!pending || (!retained && pending.count)) { HGIWrapFailure(error,transactionPath); return nil; }
  if (retained) receipt[@"mergeId"] = created[@"uuid"];
  return receipt;
}

NSDictionary *HGIRetainedMergeStatus(NSString *root, NSError **error) {
  NSArray *inventory = HGITransactions(root,error); if (!inventory) return nil;
  NSArray *unfinished = HGIUnfinished(inventory);
  if (unfinished.count > 1) { HGIFailure(error,@"Multiple active integrations"); return nil; }
  for (NSDictionary *record in unfinished) {
    NSDictionary *manifest = record[@"manifest"], *plan = manifest[@"plan"], *a = plan[@"authorization"];
    if ([plan[@"version"] isEqual:@2]) {
      int directory = HGIRoot(root,error);
      if (directory < 0) return nil;
      NSDictionary *ack = manifest[@"progress"][@"coordinator"][@"acknowledgment"];
      NSSet *paths = HGIResolutionScope(a[@"requiredPaths"],ack[@"entries"] ?: @{});
      struct stat held, named;
      BOOL safe = !fstat(directory,&held) && HNGUnsignedMatches(manifest[@"rootDev"],(unsigned long long)held.st_dev) &&
        HNGUnsignedMatches(manifest[@"rootIno"],held.st_ino) && HGIFenceRetainedWorkingPaths(directory,paths,error);
      int current = safe ? HGIRoot(root,error) : -1;
      safe = safe && current >= 0 && !fstat(current,&named) && HGIDirectoryGeneration(held,named);
      if (current >= 0) close(current);
      close(directory);
      if (!safe) { HGIFailure(error,@"Unsafe or changed retained working paths"); return nil; }
      NSDictionary *identity = a[@"identity"];
      NSDictionary *coordinator = manifest[@"progress"][@"coordinator"];
      NSDictionary *acknowledgment = coordinator[@"acknowledgment"];
      NSMutableDictionary *merge = [@{@"id":manifest[@"uuid"], @"remote":identity[@"remote"],
        @"branch":identity[@"branch"], @"nativeId":identity[@"nativeId"],
        @"headOID":a[@"headOid"], @"incomingOID":a[@"incomingOid"], @"baseOID":a[@"baseOid"],
        @"conflicts":a[@"conflicts"], @"oursEntries":a[@"oldEntries"], @"theirsEntries":a[@"incomingEntries"],
        @"cleanEntries":a[@"cleanEntries"],
        @"acknowledged":acknowledgment ? @YES : @NO, @"acknowledgmentId":acknowledgment[@"id"] ?: NSNull.null,
        @"acknowledgedEntries":acknowledgment[@"entries"] ?: NSNull.null} mutableCopy];
      return @{@"merge":merge};
    }
  }
  return @{@"merge":NSNull.null};
}
static NSDictionary *HGIWithRetainedInspection(HoliNativeGit *native, NSString *root, NSString *identityJSON,
    NSString *mergeId, HoliGitIntegrationAuthorizer authorize,
    NSDictionary *(^read)(HoliGitIntegrationJournal *, NSDictionary *, git_repository *, NSError **), NSError **error) {
  if (!HGIString(identityJSON) || !HGIString(mergeId) || ![[NSUUID alloc] initWithUUIDString:mergeId]) {
    HGIFailure(error,@"Invalid retained inspection request"); return nil;
  }
  root = [native canonicalRoot:root error:error];
  if (!root) return nil;
  NSData *bytes = [identityJSON dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *expected = bytes.length <= 16384 ? [NSJSONSerialization JSONObjectWithData:bytes options:0 error:error] : nil;
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease = [HoliGitMutationLease acquireAtRoot:root absent:NULL error:error];
  NSDictionary *identity = lease ? [[HoliManagedIdentity new] readIdentityAtRoot:root error:error] : nil;
  if (!identity || !HGIExpectedIdentity(expected,identity) || !HGINoPendingCommit(root,error)) {
    HGIFailure(error,@"Retained inspection binding changed or recovery is pending"); return nil;
  }
  NSArray *inventory = HGITransactions(root,error), *active = inventory ? HGIUnfinished(inventory) : nil;
  NSDictionary *record = active.count == 1 ? active.firstObject : nil, *state = record[@"manifest"];
  NSDictionary *plan = state[@"plan"], *a = plan[@"authorization"], *c = state[@"progress"][@"coordinator"];
  if (inventory.count != 1 || ![plan[@"version"] isEqual:@2] || ![c[@"phase"] isEqual:@"settled"] ||
      c[@"abortAttempt"] || [state[@"progress"][@"fileDirection"] isEqual:@"inverse"] ||
      ![state[@"uuid"] isEqual:mergeId] || !HGIExpectedIdentity(expected,a[@"identity"])) {
    HGIFailure(error,@"The exact settled retained merge is required"); return nil;
  }
  HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openAtPath:record[@"path"] lease:lease error:error];
  if (!journal) return nil;
  HGITransaction *transaction = [HGITransaction new]; transaction.journal = journal;
  BOOL (^validate)(NSError **) = ^BOOL(NSError **validationError) {
    NSDictionary *live = [[HoliManagedIdentity new] readIdentityAtRoot:root error:validationError];
    NSArray *current = HGITransactions(root,validationError);
    return live && HGIExpectedIdentity(expected,live) && HGINoPendingCommit(root,validationError) &&
      [current isEqual:inventory] && [[journal readState:validationError] isEqual:state] &&
      [transaction validateOwnership:validationError] && [transaction retainedGuards:validationError] &&
      [transaction noForeignLocks:validationError] && [journal validateFence:validationError];
  };
  BOOL ok = validate(error) && HGIAuthorize(a,authorize,error);
  for (NSString *key in @[@"oldEntries",@"incomingEntries",@"baseEntries"]) {
    if (ok) ok = HGIAuthorize(HGIResolutionAuthorization(a,a[key]),authorize,error) != nil;
  }
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = ok ? [native openSafeRepository:root snapshot:&snapshot error:error] : NULL;
  ok = repo && HNGVerifyCommitTree(repo,a[@"headOid"],a[@"oldEntries"],error) &&
    HNGVerifyCommitTree(repo,a[@"incomingOid"],a[@"incomingEntries"],error) &&
    HNGVerifyCommitTree(repo,a[@"baseOid"],a[@"baseEntries"],error) && validate(error);
  NSDictionary *result = ok ? read(journal,a,repo,error) : nil;
  if (repo) git_repository_free(repo);
  if (snapshot && ![snapshot closeWithError:error]) result = nil;
  if (result && !validate(error)) result = nil;
  [journal close];
  if (!result && !(error && *error)) HGIFailure(error,@"Retained inspection evidence changed");
  return result;
}

NSDictionary *HGIReadRetainedMergeSide(HoliNativeGit *native, NSString *root, NSString *identityJSON, NSString *mergeId, NSString *path, NSString *side, HoliGitIntegrationAuthorizer authorize, NSError **error) {
  if (!HGIWorkingPath(path) || ![@[@"base",@"ours",@"theirs"] containsObject:side]) {
    HGIFailure(error,@"Invalid retained side read"); return nil;
  }
  return HGIWithRetainedInspection(native,root,identityJSON,mergeId,authorize,
    ^NSDictionary *(HoliGitIntegrationJournal *journal, NSDictionary *a, git_repository *repo, NSError **readError) {
      NSDictionary *selected = nil;
      for (NSDictionary *conflict in a[@"conflicts"]) {
        BOOL matches = NO;
        for (NSString *key in @[@"base",@"ours",@"theirs"]) {
          id stage = conflict[key];
          if (stage != NSNull.null && [stage[@"path"] isEqual:path]) matches = YES;
        }
        if (matches) {
          if (selected) { HGIFailure(readError,@"Ambiguous recorded conflict path"); return nil; }
          selected = conflict;
        }
      }
      if (!selected) { HGIFailure(readError,@"Path is not a recorded conflict"); return nil; }
      id entry = selected[side];
      if (entry == NSNull.null) return @{ @"present":@NO, @"bytes":NSNull.null, @"mode":NSNull.null };
      NSString *treeKey = [@{@"base":@"baseEntries",@"ours":@"oldEntries",@"theirs":@"incomingEntries"} objectForKey:side];
      NSDictionary *image = @{ @"oid":entry[@"oid"], @"mode":entry[@"mode"] };
      if (![a[treeKey][entry[@"path"]] isEqual:image] || !HGIAuthorize(HGIResolutionAuthorization(a,@{entry[@"path"]:image}),authorize,readError)) return nil;
      git_oid oid; git_blob *blob = NULL;
      int rc = git_oid_fromstr(&oid,[entry[@"oid"] UTF8String]);
      if (!rc) rc = git_blob_lookup(&blob,repo,&oid);
      if (rc) { HGIFailure(readError,@"Recorded merge object is unavailable"); return nil; }
      if (git_blob_rawsize(blob) > 16 * 1024 * 1024) { git_blob_free(blob); HGIFailure(readError,@"Recorded merge side exceeds the byte budget"); return nil; }
      NSData *data = [NSData dataWithBytes:git_blob_rawcontent(blob) length:git_blob_rawsize(blob)];
      NSDictionary *result = @{ @"present":@YES, @"path":entry[@"path"], @"bytes":[data base64EncodedStringWithOptions:0],
        @"mode":entry[@"mode"], @"oid":entry[@"oid"] };
      git_blob_free(blob);
      return result;
    },error);
}

NSDictionary *HGICaptureRetainedMergeResult(HoliNativeGit *native, NSString *root, NSString *identityJSON, NSString *mergeId, NSInteger (^policy)(NSString *), HoliGitIntegrationAuthorizer authorize, NSError **error) {
  if (!policy) { HGIFailure(error,@"Missing capture policy"); return nil; }
  return HGIWithRetainedInspection(native,root,identityJSON,mergeId,authorize,
    ^NSDictionary *(HoliGitIntegrationJournal *journal, NSDictionary *a, git_repository *repo, NSError **readError) {
      NSDictionary *entries = HGIDiscoverResolutionFiles(journal,policy,^BOOL(NSDictionary *candidates, NSError **authorizationError) {
        return HGIAuthorize(HGIResolutionAuthorization(a,candidates),authorize,authorizationError) != nil;
      },readError);
      return entries ? @{ @"mergeId":mergeId, @"entries":entries } : nil;
    },error);
}

NSDictionary *HGIAcknowledgeRetainedMerge(HoliNativeGit *native, NSString *root, NSString *identityJSON, NSString *mergeId,
    NSString *resultJSON, NSInteger (^policy)(NSString *), HoliGitIntegrationAuthorizer authorize,
    HoliGitIntegrationCheckpoint checkpoint, NSError **error) {
  if (!HGIString(identityJSON) || !HGIString(mergeId) || ![[NSUUID alloc] initWithUUIDString:mergeId] || ![resultJSON isKindOfClass:NSString.class] || !policy) {
    HGIFailure(error,@"Invalid acknowledgment request"); return nil;
  }
  NSData *identityBytes = [identityJSON dataUsingEncoding:NSUTF8StringEncoding], *resultBytes = [resultJSON dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *expected = identityBytes.length <= 16384 ? [NSJSONSerialization JSONObjectWithData:identityBytes options:0 error:error] : nil;
  NSDictionary *entries = resultBytes.length <= 32768 ? [NSJSONSerialization JSONObjectWithData:resultBytes options:0 error:error] : nil;
  if (!HGIResolutionEntries(entries)) { HGIFailure(error,@"Invalid resolution inventory"); return nil; }
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease = [HoliGitMutationLease acquireAtRoot:root absent:NULL error:error];
  NSDictionary *identity = lease ? [[HoliManagedIdentity new] readIdentityAtRoot:root error:error] : nil;
  if (!identity || !HGIExpectedIdentity(expected,identity) || !HGINoPendingCommit(root,error)) { HGIFailure(error,@"Acknowledgment managed identity changed"); return nil; }
  NSArray *inventory = HGITransactions(root,error); if (!inventory) return nil;
  NSArray *active = HGIUnfinished(inventory);
  NSDictionary *record = active.count == 1 ? active.firstObject : nil, *manifest = record[@"manifest"], *plan = manifest[@"plan"], *a = plan[@"authorization"];
  if (![plan[@"version"] isEqual:@2] || ![manifest[@"uuid"] isEqual:mergeId] || !HGIExpectedIdentity(expected,a[@"identity"])) {
    HGIFailure(error,@"The requested merge is not active in this checkout"); return nil;
  }
  if (!HGIAuthorize(a,authorize,error) || !HGIAuthorize(HGIResolutionAuthorization(a,entries),authorize,error)) return nil;
  for (NSString *path in entries) if (policy(path) != 1) { HGIFailure(error,@"Resolution contains a protected path"); return nil; }
  HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openAtPath:record[@"path"] lease:lease error:error];
  if (!journal) return nil;
  HGITransaction *transaction = [HGITransaction new]; transaction.journal = journal; transaction.checkpoint = checkpoint; journal.checkpoint = checkpoint;
  NSDictionary *state = [journal readState:error], *c = state[@"progress"][@"coordinator"], *ack = c[@"acknowledgment"];
  NSString *phase = c[@"phase"];
  BOOL ok = [state isEqual:manifest] && [transaction validateOwnership:error];
  BOOL settled = [phase isEqual:@"settled"], replay = [@[@"acknowledging",@"acknowledgment-cleanup"] containsObject:phase];
  if (ok && !settled && !replay) ok = HGIFailure(error,@"Merge cannot accept an acknowledgment in its current state");
  if (ok && replay) {
    NSSet *scope = HGIResolutionScope(a[@"requiredPaths"],entries);
    NSDictionary *witnesses = ack[@"witnesses"];
    ok = [ack[@"entries"] isEqual:entries] && [transaction retainedGuards:error] &&
      [transaction replacementLocksAreOwnedOrAbsent:error] && HGIVerifyRetainedIndex(journal,a,error) &&
      HGIVerifyMergedPublication(native,root,a,error) && HGIVerifyResolutionObjects(native,root,journal,ack,error) &&
      [HGICaptureResolutionFiles(journal,entries,scope,witnesses,policy,NULL,error) isEqual:witnesses];
    if (ok && [phase isEqual:@"acknowledgment-cleanup"]) {
      NSDictionary *identity = nil;
      id current = [transaction metadata:@"index" identity:&identity error:error];
      ok = [current isEqual:[journal readArtifactNamed:ack[@"resultIndex"] error:error]] && [identity isEqual:ack[@"indexIdentity"]];
    }
  }
  if (ok && settled) ok = [transaction prepareAcknowledgment:native root:root entries:entries policy:policy error:error];
  if (ok) ok = [transaction resume:error];
  state = [journal readState:nil]; c = state[@"progress"][@"coordinator"];
  ack = c[@"acknowledgment"];
  [journal close];
  if (!ok) {
    if ([@[@"acknowledging",@"acknowledgment-cleanup"] containsObject:c[@"phase"]]) HGIWrapFailure(error,record[@"path"]);
    else if (!(error && *error)) HGIFailure(error,@"Retained merge evidence changed");
    return nil;
  }
  if (!ack || ![c[@"phase"] isEqual:@"settled"]) { HGIWrapFailure(error,record[@"path"]); return nil; }
  return HGIResolutionReceipt(ack);
}
NSDictionary *HGICompleteRetainedMerge(HoliNativeGit *native, NSString *root, NSString *identityJSON, NSString *mergeId,
    NSString *acknowledgmentId, NSString *metadataJSON, NSInteger (^policy)(NSString *), HoliGitIntegrationAuthorizer authorize,
    HoliGitIntegrationCheckpoint checkpoint, NSError **error) {
  NSDictionary *metadata = HNGCommitMetadata(metadataJSON);
  if (!metadata || !HGIString(identityJSON) || !HGIString(mergeId) || ![[NSUUID alloc] initWithUUIDString:mergeId] ||
      !HGIString(acknowledgmentId) || ![[NSUUID alloc] initWithUUIDString:acknowledgmentId] || !policy) {
    HGIFailure(error,@"Invalid merge completion request"); return nil;
  }
  root = [native canonicalRoot:root error:error];
  if (!root) return nil;
  NSData *identityBytes = [identityJSON dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *expected = identityBytes.length <= 16384 ? [NSJSONSerialization JSONObjectWithData:identityBytes options:0 error:error] : nil;
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease = [HoliGitMutationLease acquireAtRoot:root absent:NULL error:error];
  NSDictionary *identity = lease ? [[HoliManagedIdentity new] readIdentityAtRoot:root error:error] : nil;
  if (!identity || !HGIExpectedIdentity(expected,identity) || !HGINoPendingCommit(root,error)) {
    HGIFailure(error,@"Completion managed identity changed"); return nil;
  }
  NSArray *inventory = HGITransactions(root,error); if (!inventory) return nil;
  NSArray *active = HGIUnfinished(inventory);
  NSDictionary *record = active.count == 1 ? active.firstObject : nil, *state = record[@"manifest"], *plan = state[@"plan"], *a = plan[@"authorization"];
  NSDictionary *c = state[@"progress"][@"coordinator"], *ack = c[@"acknowledgment"];
  if (inventory.count != 1 || ![c[@"phase"] isEqual:@"settled"] || c[@"abortAttempt"] || [state[@"progress"][@"fileDirection"] isEqual:@"inverse"] ||
      ![state[@"uuid"] isEqual:mergeId] || ![ack[@"id"] isEqual:acknowledgmentId] || !HGIExpectedIdentity(expected,a[@"identity"])) {
    HGIFailure(error,@"The exact settled merge acknowledgment is required"); return nil;
  }
  if (!HGIAuthorize(a,authorize,error) || !HGIAuthorize(HGIResolutionAuthorization(a,ack[@"entries"]),authorize,error)) return nil;
  for (NSString *path in ack[@"entries"]) if (policy(path) != 1) { HGIFailure(error,@"Resolution contains a protected path"); return nil; }
  HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openAtPath:record[@"path"] lease:lease error:error];
  if (!journal) return nil;
  HGITransaction *transaction = [HGITransaction new];
  transaction.journal = journal; transaction.checkpoint = checkpoint; journal.checkpoint = checkpoint;
  NSDictionary *receipt = nil, *owners = [transaction privateOwners:error];
  if (owners && [[journal readState:error] isEqual:state] && [transaction validateOwnership:error] &&
      [transaction retainedGuards:error] && [transaction noForeignLocks:error] &&
      HGIVerifyMergedPublication(native,root,a,error) && HGIVerifyResolutionEvidence(native,root,journal,ack,a,error)) {
    NSData *index = [journal readArtifactNamed:ack[@"resultIndex"] error:error];
    NSSet *scope = HGIResolutionScope(a[@"requiredPaths"],ack[@"entries"]);
    BOOL (^validate)(NSError **) = ^BOOL(NSError **validationError) {
      NSDictionary *liveIdentity = nil;
      id current = [transaction metadata:@"index" identity:&liveIdentity error:validationError];
      return ([current isEqual:index] && [liveIdentity isEqual:ack[@"indexIdentity"]] && [transaction retainedGuards:validationError] &&
        [[journal readArtifactNamed:ack[@"resultIndex"] error:validationError] isEqual:index] &&
        [HGICaptureResolutionFiles(journal,ack[@"entries"],scope,ack[@"witnesses"],policy,NULL,validationError) isEqual:ack[@"witnesses"]]) ||
        HGIFailure(validationError,@"Acknowledged resolution changed before completion");
    };
    if (index) receipt = HGCCompleteRetainedCommit(native,journal,ack,metadata,index,owners,validate,error);
    if (receipt && ![transaction finishCompletion:error]) receipt = nil;
  }
  NSDictionary *latest = receipt ? nil : [journal readState:nil];
  [journal close];
  if (!receipt) {
    if (!error || !*error) HGIFailure(error,@"Cannot safely complete the acknowledged merge");
    if (!latest || ![latest[@"progress"][@"coordinator"][@"phase"] isEqual:@"settled"]) HGIWrapFailure(error,record[@"path"]);
  }
  return receipt;
}

BOOL HGIAbortRetainedMerge(HoliNativeGit *native, NSString *root, NSString *identityJSON, NSString *mergeId, HoliGitIntegrationAuthorizer authorize, HoliGitIntegrationCheckpoint checkpoint, NSError **error) {
  if (![identityJSON isKindOfClass:NSString.class] || !HGIString(mergeId) || ![[NSUUID alloc] initWithUUIDString:mergeId]) return HGIFailure(error,@"Invalid merge identity");
  NSData *bytes = [identityJSON dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *expected = bytes.length <= 16384 ? [NSJSONSerialization JSONObjectWithData:bytes options:0 error:error] : nil;
  __attribute__((objc_precise_lifetime)) HoliGitMutationLease *lease = [HoliGitMutationLease acquireAtRoot:root absent:NULL error:error];
  NSDictionary *identity = lease ? [[HoliManagedIdentity new] readIdentityAtRoot:root error:error] : nil;
  if (!identity || !HGIExpectedIdentity(expected,identity) || !HGINoPendingCommit(root,error)) return HGIFailure(error,@"Abort managed identity changed");
  NSArray *inventory = HGITransactions(root,error); if (!inventory) return NO;
  NSArray *active = HGIUnfinished(inventory);
  if (active.count > 1) return HGIFailure(error,@"Multiple active integrations prevent abort");
  if (!active.count) {
    NSDictionary *live = [native managedIdentity:root error:error];
    if (!live || !HGIExpectedIdentity(expected,live)) return HGIFailure(error,@"Abort live identity changed");
    return HGICompactCompleted(root,lease,inventory,checkpoint,error);
  }
  NSDictionary *record = active[0], *manifest = record[@"manifest"], *plan = manifest[@"plan"];
  if (![plan[@"version"] isEqual:@2] || ![manifest[@"uuid"] isEqual:mergeId]) return HGIFailure(error,@"A different merge is active");
  NSDictionary *ack = manifest[@"progress"][@"coordinator"][@"acknowledgment"];
  if (!HGIAuthorize(plan[@"authorization"],authorize,error) ||
      (ack && !HGIAuthorize(HGIResolutionAuthorization(plan[@"authorization"],ack[@"entries"]),authorize,error))) return NO;
  HoliGitIntegrationJournal *journal = [[HoliGitIntegrationJournal alloc] openAtPath:record[@"path"] lease:lease error:error];
  if (!journal) return NO;
  HGITransaction *transaction = [HGITransaction new]; transaction.journal = journal; transaction.checkpoint = checkpoint; journal.checkpoint = checkpoint;
  NSDictionary *state = [journal readState:error];
  NSString *phase = state[@"progress"][@"coordinator"][@"phase"];
  BOOL prepared = [phase isEqual:@"aborting"] || [phase isEqual:@"aborted"] || [phase isEqual:@"complete"];
  BOOL ok = [state isEqual:manifest];
  if (ok && !prepared) ok = [phase isEqual:@"settled"] && [transaction prepareAbort:native root:root error:error];
  if (ok) ok = [transaction resume:error];
  state = [journal readState:nil];
  BOOL interrupted = ![state[@"progress"][@"coordinator"][@"phase"] isEqual:@"settled"];
  [journal close];
  if (!ok && interrupted) return HGIWrapFailure(error,record[@"path"]);
  return ok;
}
