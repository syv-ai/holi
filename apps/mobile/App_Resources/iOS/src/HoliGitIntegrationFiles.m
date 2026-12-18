#import "HoliGitIntegrationFiles.h"
#import "HoliGitSafety.h"
#import <errno.h>
#import <dirent.h>
#import <fcntl.h>
#import <git2.h>
#import <limits.h>
#import <stdio.h>
#import <string.h>
#import <sys/stat.h>
#import <unistd.h>

static BOOL HGIFail(NSError **error, int code, NSString *message) {
  if (error)
    *error = [NSError errorWithDomain:@"HoliGitIntegrationFiles"
                                 code:code
                             userInfo:@{NSLocalizedDescriptionKey : message}];
  errno = code;
  return NO;
}
static BOOL HGIName(id value) {
  if (![value isKindOfClass:NSString.class] || ![value length] || [value isEqual:@"."] ||
      [value isEqual:@".."] || [value containsString:@"/"])
    return NO;
  const char *bytes = [value UTF8String];
  return bytes && strlen(bytes) <= NAME_MAX &&
         strlen(bytes) == [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
}
static BOOL HGIPath(id value) {
  if (![value isKindOfClass:NSString.class] || ![value length] ||
      [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding] >= PATH_MAX)
    return NO;
  NSArray *parts = [value componentsSeparatedByString:@"/"];
  if (parts.count > 64)
    return NO;
  if ([parts.firstObject caseInsensitiveCompare:@".git"] == NSOrderedSame)
    return NO;
  for (NSString *part in parts)
    if (!HGIName(part))
      return NO;
  return YES;
}
static NSDictionary *HGIIdentity(struct stat st) {
  return @{
    @"dev" : @((unsigned long long)st.st_dev),
    @"ino" : @((unsigned long long)st.st_ino),
    @"type" : @((unsigned long long)(st.st_mode & S_IFMT))
  };
}
static BOOL HGIValidIdentity(id identity) {
  return [identity isKindOfClass:NSDictionary.class] &&
         [identity[@"dev"] isKindOfClass:NSNumber.class] &&
         [identity[@"ino"] isKindOfClass:NSNumber.class] &&
         [identity[@"type"] isKindOfClass:NSNumber.class] &&
         HNGParseUnsigned(identity[@"dev"], ULLONG_MAX, NULL) &&
         HNGParseUnsigned(identity[@"ino"], ULLONG_MAX, NULL) &&
         HNGParseUnsigned(identity[@"type"], S_IFMT, NULL);
}
static BOOL HGIMatches(struct stat st, id identity) {
  return HGIValidIdentity(identity) && HNGUnsignedMatches(identity[@"dev"], (unsigned long long)st.st_dev) &&
         HNGUnsignedMatches(identity[@"ino"], st.st_ino) &&
         HNGUnsignedMatches(identity[@"type"], st.st_mode & S_IFMT);
}
static BOOL HGISame(struct stat a, struct stat b) { return HGIMatches(a, HGIIdentity(b)); }
static BOOL HGIUnchanged(struct stat a, struct stat b) {
  return HGISame(a, b) && a.st_nlink == 1 && b.st_nlink == 1 && a.st_size == b.st_size &&
         a.st_mode == b.st_mode && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
         a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec &&
         a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
         a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec;
}
static BOOL HGIValidState(id state) {
  if (state == NSNull.null)
    return YES;
  if (![state isKindOfClass:NSDictionary.class] || ![state[@"oid"] isKindOfClass:NSString.class] ||
      [state[@"oid"] length] != 40 || ![state[@"mode"] isKindOfClass:NSNumber.class])
    return NO;
  int mode = [state[@"mode"] intValue];
  git_oid oid;
  return (mode == 33188 || mode == 33261) && git_oid_fromstr(&oid, [state[@"oid"] UTF8String]) == 0;
}
static id HGIReadFileState(int directory, NSString *name, struct stat *identity, NSData **contents, NSError **error) {
  struct stat named, opened, final;
  if (fstatat(directory, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW)) {
    if (errno == ENOENT)
      return NSNull.null;
    HGIFail(error, errno, @"Cannot inspect publication entry");
    return nil;
  }
  if (identity)
    *identity = named;
  if (S_ISDIR(named.st_mode))
    return @"directory";
  if (!S_ISREG(named.st_mode) || named.st_nlink != 1) {
    HGIFail(error, EPERM, @"Publication entry is not a single-link regular file");
    return nil;
  }
  int fd = openat(directory, name.fileSystemRepresentation,
                  O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0 || fstat(fd, &opened) || !HGISame(named, opened) || opened.st_nlink != 1) {
    if (fd >= 0)
      close(fd);
    HGIFail(error, EPERM, @"Publication entry changed while opening");
    return nil;
  }
  NSMutableData *data = [NSMutableData data];
  unsigned char buffer[65536];
  BOOL ok = YES;
  while (ok) {
    ssize_t n = read(fd, buffer, sizeof(buffer));
    if (n < 0 && errno == EINTR)
      continue;
    if (n < 0) {
      ok = NO;
      break;
    }
    if (!n)
      break;
    if (data.length + (NSUInteger)n > 16 * 1024 * 1024) {
      ok = NO;
      break;
    }
    [data appendBytes:buffer length:(NSUInteger)n];
  }
  ok = ok && fstat(fd, &final) == 0 && HGIUnchanged(opened, final) &&
       data.length == (NSUInteger)final.st_size &&
       fstatat(directory, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
       HGIUnchanged(final, named);
  close(fd);
  if (!ok) {
    HGIFail(error, EAGAIN, @"Publication entry changed while reading");
    return nil;
  }
  git_oid oid;
  if (git_odb_hash(&oid, data.bytes, data.length, GIT_OBJECT_BLOB)) {
    HGIFail(error, EIO, @"Cannot hash publication entry");
    return nil;
  }
  if (identity)
    *identity = final;
  if (contents) *contents = data;
  return @{
    @"oid" : [NSString stringWithUTF8String:git_oid_tostr_s(&oid)],
    @"mode" : @((final.st_mode & S_IXUSR) ? 33261 : 33188)
  };
}
static id HGIFileState(int directory, NSString *name, struct stat *identity, NSError **error) {
  return HGIReadFileState(directory,name,identity,NULL,error);
}

static BOOL HGIInspectWorkingPath(int directory, NSArray *parts, NSUInteger index, struct stat *leaf) {
  const char *name = [parts[index] fileSystemRepresentation];
  struct stat named, opened, current;
  if (fstatat(directory,name,&named,AT_SYMLINK_NOFOLLOW)) return !leaf && errno == ENOENT;
  if (S_ISREG(named.st_mode) && named.st_nlink == 1) {
    if (leaf && index + 1 != parts.count) return NO;
    if (leaf) *leaf = named;
    return YES;
  }
  if (!S_ISDIR(named.st_mode)) return NO;
  if (index + 1 == parts.count) return !leaf;
  int fd = openat(directory,name,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  BOOL ok = fd >= 0 && !fstat(fd,&opened) && HGISame(named,opened) &&
    HGIInspectWorkingPath(fd,parts,index + 1,leaf) &&
    !fstatat(directory,name,&current,AT_SYMLINK_NOFOLLOW) && HGISame(opened,current);
  if (fd >= 0) close(fd);
  return ok;
}

BOOL HGIFenceRetainedWorkingPaths(int root, NSSet<NSString *> *paths, NSError **error) {
  for (NSString *path in paths)
    if (!HGIPath(path) || !HGIInspectWorkingPath(root,[path componentsSeparatedByString:@"/"],0,NULL))
      return HGIFail(error,EBUSY,@"Unsafe retained working path");
  return YES;
}

NSDictionary *HGICapturePremergePermissions(int root, NSDictionary *entries, NSError **error) {
  NSMutableDictionary *permissions = [NSMutableDictionary dictionary];
  for (NSString *path in entries) {
    struct stat leaf;
    if (!HGIPath(path) || !HGIInspectWorkingPath(root,[path componentsSeparatedByString:@"/"],0,&leaf) ||
        ((leaf.st_mode & S_IXUSR) != 0) != [entries[path][@"mode"] isEqual:@(GIT_FILEMODE_BLOB_EXECUTABLE)]) {
      HGIFail(error,EBUSY,@"Cannot witness original working permissions");
      return nil;
    }
    permissions[path] = @(leaf.st_mode & 0777);
  }
  return [permissions copy];
}

static BOOL HGIOriginalPermissions(NSDictionary *state, NSDictionary *change, unsigned long long *permissions) {
  NSString *path = change[@"path"];
  NSDictionary *plan = state[@"plan"], *progress = state[@"progress"];
  id original = plan[@"premergePermissions"][path];
  if (!original && !plan[@"premergePermissions"]) {
    id w = [progress[@"files"] isKindOfClass:NSDictionary.class] ? progress[@"files"][path] : nil;
    if ([w isKindOfClass:NSDictionary.class] && HGIValidIdentity(w[@"oldIdentity"]) && [w[@"oldIdentity"][@"type"] isEqual:@(S_IFREG)]) original = w[@"oldPermissions"];
    id retained = [progress[@"retainedFiles"] isKindOfClass:NSDictionary.class] ? progress[@"retainedFiles"][path] : nil;
    if (!original && HGIValidIdentity(retained) && [retained[@"type"] isEqual:@(S_IFREG)]) original = retained[@"permissions"];
  }
  return [original isKindOfClass:NSNumber.class] && HNGParseUnsigned(original,0777,permissions) &&
    ((*permissions & S_IXUSR) != 0) == [change[@"new"][@"mode"] isEqual:@(GIT_FILEMODE_BLOB_EXECUTABLE)];
}

BOOL HGIVerifyAcknowledgedInversePermissions(NSDictionary *state, NSArray *changes, NSError **error) {
  for (NSDictionary *change in changes) {
    if (change[@"new"] == NSNull.null) continue;
    unsigned long long permissions;
    if (!HGIOriginalPermissions(state,change,&permissions))
      return HGIFail(error,EBUSY,@"Acknowledged inverse lacks original working permissions");
  }
  return YES;
}

static BOOL HGIConflictBlock(NSData *bytes) {
  if (git_blob_data_is_binary(bytes.bytes,bytes.length)) return NO;
  const uint8_t *text = bytes.bytes;
  NSUInteger width = 0;
  BOOL separated = NO;
  NSUInteger start = 0;
  while (start < bytes.length) {
    NSUInteger end = start;
    while (end < bytes.length && text[end] != '\n' && text[end] != '\r') end++;
    uint8_t marker = text[start];
    if (marker == '<' || marker == '=' || marker == '>') {
      NSUInteger next = start;
      while (next < end && text[next] == marker) next++;
      NSUInteger count = next - start;
      BOOL label = next == end || text[next] == ' ' || text[next] == '\t';
      if (marker == '<' && count >= 7 && label) { width = count; separated = NO; }
      if (marker == '=' && width && count == width && next == end) separated = YES;
      if (marker == '>' && separated && count == width && label) return YES;
    }
    start = end + 1;
  }
  return NO;
}

static NSDictionary *HGIGeneration(struct stat st) {
  return @{ @"dev": @((unsigned long long)st.st_dev), @"ino": @((unsigned long long)st.st_ino),
    @"mode": @(st.st_mode), @"links": @(st.st_nlink), @"size": @(st.st_size),
    @"mtime": @(st.st_mtimespec.tv_sec), @"mtimeNS": @(st.st_mtimespec.tv_nsec),
    @"ctime": @(st.st_ctimespec.tv_sec), @"ctimeNS": @(st.st_ctimespec.tv_nsec) };
}

typedef NS_ENUM(NSInteger, HGIResolutionMode) {
  HGIResolutionVerify,
  HGIResolutionDiscover,
  HGIResolutionInventory,
  HGIResolutionRevalidate
};

@interface HGIResolutionCapture : NSObject
@property(nonatomic, strong) NSDictionary *entries;
@property(nonatomic, strong) NSSet *witnessPaths;
@property(nonatomic, strong) NSDictionary *expected;
@property(nonatomic, strong) NSMutableDictionary *witnesses;
@property(nonatomic, copy) NSInteger (^policy)(NSString *);
@property(nonatomic, assign) git_repository *repo;
@property(nonatomic, assign) HGIResolutionMode inventoryMode;
@property(nonatomic, strong) NSMutableDictionary *candidates;
@property(nonatomic, strong) NSMutableDictionary *generations;
@property(nonatomic, strong) NSDictionary *requiredGenerations;
@property(nonatomic, strong) NSMutableDictionary *capturedEntries;
@property(nonatomic, assign) NSUInteger visits;
@property(nonatomic, assign) NSUInteger bytes;
@property(nonatomic, assign) NSUInteger files;
- (BOOL)scan:(int)fd prefix:(NSString *)prefix depth:(NSUInteger)depth error:(NSError **)error;
@end

@implementation HGIResolutionCapture
- (BOOL)scan:(int)fd prefix:(NSString *)prefix depth:(NSUInteger)depth error:(NSError **)error {
  struct stat before, after;
  if (depth > 64 || fstat(fd,&before)) return HGIFail(error,EBUSY,@"Resolution directory exceeds bounds or changed");
  if (_inventoryMode) {
    NSDictionary *generation = HGIGeneration(before);
    if (_requiredGenerations && ![generation isEqual:_requiredGenerations[prefix]]) return HGIFail(error,EBUSY,@"Resolution directory changed");
    _generations[prefix] = generation;
  }
  int scanFD = openat(fd,".",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  DIR *scan = scanFD >= 0 ? fdopendir(scanFD) : NULL;
  if (!scan) { if (scanFD >= 0) close(scanFD); return HGIFail(error,EBUSY,@"Cannot scan resolution directory"); }
  BOOL ok = YES;
  while (ok) {
    errno = 0;
    struct dirent *entry = readdir(scan);
    if (!entry) { ok = errno == 0; break; }
    if (!strcmp(entry->d_name,".") || !strcmp(entry->d_name,"..") || (!depth && !strcmp(entry->d_name,".git"))) continue;
    NSString *part = [NSString stringWithUTF8String:entry->d_name];
    NSString *path = part ? (depth ? [prefix stringByAppendingFormat:@"/%@",part] : part) : nil;
    if (!path || ++_visits > 10000) { ok = NO; break; }
    NSInteger decision = _policy(path);
    if (decision == 0) continue;
    if (decision != 1 || !HGIPath(path) || [part caseInsensitiveCompare:@".git"] == NSOrderedSame) { ok = NO; break; }
    struct stat named, opened;
    if (fstatat(fd,entry->d_name,&named,AT_SYMLINK_NOFOLLOW)) { ok = NO; break; }
    if (_inventoryMode) {
      NSDictionary *generation = HGIGeneration(named);
      if (_requiredGenerations && ![generation isEqual:_requiredGenerations[path]]) { ok = NO; break; }
      _generations[path] = generation;
    }
    if (_expected && [_witnessPaths containsObject:path] && !HGIMatches(named,_expected[path])) { ok = NO; break; }
    if (S_ISDIR(named.st_mode) && (_inventoryMode || !_entries[path])) {
      int child = openat(fd,entry->d_name,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      ok = child >= 0 && !fstat(child,&opened) && HGISame(opened,named) &&
        [self scan:child prefix:path depth:depth + 1 error:error] &&
        !fstatat(fd,entry->d_name,&opened,AT_SYMLINK_NOFOLLOW) && HGISame(opened,named);
      if (child >= 0) close(child);
      if (ok && [_witnessPaths containsObject:path]) _witnesses[path] = HGIIdentity(named);
      continue;
    }
    if ((!_inventoryMode && !_entries[path]) || !S_ISREG(named.st_mode) || named.st_nlink != 1) { ok = NO; break; }
    if (_inventoryMode) {
      if (named.st_size < 0 || named.st_size > 16 * 1024 * 1024 || _bytes + (NSUInteger)named.st_size > 128 * 1024 * 1024) { ok = NO; break; }
      _candidates[path] = @{ @"mode": @((named.st_mode & S_IXUSR) ? 33261 : 33188) };
      if (_inventoryMode != HGIResolutionInventory) { _bytes += (NSUInteger)named.st_size; _files++; continue; }
    }
    NSData *bytes = nil;
    id image = HGIReadFileState(fd,part,&opened,&bytes,error);
    if (!image || (!_inventoryMode && ![image isEqual:_entries[path]]) || !HGIUnchanged(named,opened) || _bytes + bytes.length > 128 * 1024 * 1024) { ok = NO; break; }
    _bytes += bytes.length;
    if (_inventoryMode) _capturedEntries[path] = image;
    if (_repo) {
      if (HGIConflictBlock(bytes)) { closedir(scan); return HGIFail(error,EINVAL,@"Resolution still contains a conflict block"); }
      git_oid oid;
      if (git_blob_create_frombuffer(&oid,_repo,bytes.bytes,bytes.length) || ![_entries[path][@"oid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&oid)]]) { ok = NO; break; }
    }
    NSMutableDictionary *owner = [HGIIdentity(opened) mutableCopy]; owner[@"permissions"] = @(opened.st_mode & 0777);
    _witnesses[path] = owner;
    _files++;
  }
  closedir(scan);
  ok = ok && !fstat(fd,&after) && (!_inventoryMode || [HGIGeneration(before) isEqual:HGIGeneration(after)]) && HGISame(before,after) && before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec &&
    before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec && before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec && before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec;
  return ok ? YES : HGIFail(error,EBUSY,@"Working resolution does not match the authorized inventory");
}
@end

NSDictionary *HGICaptureResolutionFiles(HoliGitIntegrationJournal *journal, NSDictionary *entries, NSSet *witnessPaths,
    NSDictionary *expected, NSInteger (^policy)(NSString *), git_repository *repo, NSError **error) {
  if (![journal validateFence:error]) return nil;
  HGIResolutionCapture *capture = [HGIResolutionCapture new];
  capture.entries = entries; capture.witnessPaths = witnessPaths; capture.policy = policy; capture.repo = repo; capture.expected = expected;
  capture.witnesses = [NSMutableDictionary dictionary];
  if (![capture scan:journal.rootFD prefix:@"" depth:0 error:error] || ![journal validateFence:error]) return nil;
  if (capture.files != entries.count) { HGIFail(error,EBUSY,@"Declared resolution file is missing or aliased"); return nil; }
  return [capture.witnesses copy];
}

NSDictionary *HGIDiscoverResolutionFiles(HoliGitIntegrationJournal *journal, NSInteger (^policy)(NSString *),
    BOOL (^authorize)(NSDictionary *, NSError **), NSError **error) {
  NSDictionary *generations = nil, *candidates = nil, *entries = nil;
  for (HGIResolutionMode mode = HGIResolutionDiscover; mode <= HGIResolutionRevalidate; mode++) {
    if (![journal validateFence:error]) return nil;
    HGIResolutionCapture *capture = [HGIResolutionCapture new];
    capture.inventoryMode = mode; capture.policy = policy;
    capture.candidates = [NSMutableDictionary dictionary]; capture.generations = [NSMutableDictionary dictionary];
    capture.capturedEntries = [NSMutableDictionary dictionary]; capture.witnesses = [NSMutableDictionary dictionary];
    capture.requiredGenerations = generations;
    if (![capture scan:journal.rootFD prefix:@"" depth:0 error:error] || ![journal validateFence:error]) return nil;
    if (mode == HGIResolutionDiscover) {
      generations = [capture.generations copy]; candidates = [capture.candidates copy];
      if (!authorize(candidates,error)) return nil;
    } else {
      if (![capture.generations isEqual:generations] || ![capture.candidates isEqual:candidates]) {
        HGIFail(error,EBUSY,@"Complete resolution inventory changed"); return nil;
      }
      if (mode == HGIResolutionInventory) {
        entries = [capture.capturedEntries copy];
        if (!authorize(entries,error)) return nil;
      }
    }
  }
  return entries;
}

static NSDictionary *HGIProgress(HoliGitIntegrationJournal *journal, NSError **error) {
  NSDictionary *state = [journal readState:error];
  if (!state)
    return nil;
  id p = state[@"progress"];
  if (p && ![p isKindOfClass:NSDictionary.class]) {
    HGIFail(error, EINVAL, @"Invalid integration progress");
    return nil;
  }
  if ([p[@"fileDirection"] isEqual:@"inverse"]) {
    NSMutableDictionary *view = [p mutableCopy];
    for (NSString *key in @[@"files", @"fileDirectories", @"filesPrepared"]) {
      [view removeObjectForKey:key];
      id value = p[[@"inverse-" stringByAppendingString:key]];
      if (value) view[key] = value;
    }
    p = view;
  }
  if (p && ![p isKindOfClass:NSDictionary.class]) {
    HGIFail(error, EINVAL, @"Invalid integration progress");
    return nil;
  }
  for (NSString *key in @[ @"files", @"fileDirectories" ]) {
    id records = p[key];
    if (records && ![records isKindOfClass:NSDictionary.class]) {
      HGIFail(error, EINVAL, @"Invalid file progress records");
      return nil;
    }
    for (id path in records) {
      id w = records[path];
      if (!HGIPath(path) || ![w isKindOfClass:NSDictionary.class]) {
        HGIFail(error, EINVAL, @"Invalid progress witness");
        return nil;
      }
      for (NSString *field in @[
             @"identity", @"oldIdentity", @"oldDirectoryIdentity", @"scratchIdentity",
             @"publishedIdentity"
           ])
        if (w[field] && !HGIValidIdentity(w[field])) {
          HGIFail(error, EINVAL, @"Invalid progress inode");
          return nil;
        }
      for (NSString *field in @[@"oldPermissions",@"newPermissions"])
        if (w[field] && !HNGParseUnsigned(w[field],0777,NULL)) { HGIFail(error,EINVAL,@"Invalid working permissions"); return nil; }
      for (NSString *field in @[
             @"original", @"removed", @"removeIntent", @"createIntent", @"prepared",
             @"displaceIntent", @"displaced", @"consumeIntent", @"scratchConsumed", @"scratchReady",
             @"oldCleaned", @"oldCleanupIntent", @"scratchCleaned", @"scratchCleanupIntent"
           ])
        if (w[field] && ![w[field] isKindOfClass:NSNumber.class]) {
          HGIFail(error, EINVAL, @"Invalid progress phase");
          return nil;
        }
    }
  }
  if (p[@"filesPrepared"] && ![p[@"filesPrepared"] isKindOfClass:NSNumber.class]) {
    HGIFail(error, EINVAL, @"Invalid preflight phase");
    return nil;
  }
  return p ?: @{};
}
static BOOL HGIStore(HoliGitIntegrationJournal *journal, NSMutableDictionary *progress,
                     NSDictionary *files, NSDictionary *directories, NSError **error) {
  NSDictionary *state = [journal readState:error];
  if (!state) return NO;
  NSMutableDictionary *stored = [state[@"progress"] mutableCopy] ?: [NSMutableDictionary dictionary];
  NSString *prefix = [stored[@"fileDirection"] isEqual:@"inverse"] ? @"inverse-" : @"";
  stored[[prefix stringByAppendingString:@"filesPrepared"]] = @YES;
  stored[[prefix stringByAppendingString:@"files"]] = [files copy];
  stored[[prefix stringByAppendingString:@"fileDirectories"]] = [directories copy];
  if (![journal replaceProgress:stored error:error]) return NO;
  [progress setDictionary:HGIProgress(journal,error)];
  return YES;
}
static NSString *HGIAncestor(NSString *path, NSArray *changes, BOOL newFile) {
  for (NSDictionary *c in changes)
    if (c[newFile ? @"new" : @"old"] != NSNull.null &&
        [path hasPrefix:[c[@"path"] stringByAppendingString:@"/"]])
      return c[@"path"];
  return nil;
}
static int HGIParent(HoliGitIntegrationJournal *journal, NSString *path,
                     NSMutableDictionary *directories, BOOL capture, NSString **leaf,
                     NSError **error) {
  if (![journal validateFence:error])
    return -1;
  NSArray *parts = [path componentsSeparatedByString:@"/"];
  int fd = dup(journal.rootFD);
  NSString *prefix = @"";
  if (fd < 0) {
    HGIFail(error, errno, @"Cannot retain root");
    return -1;
  }
  for (NSUInteger i = 0; i + 1 < parts.count; i++) {
    prefix = prefix.length ? [prefix stringByAppendingFormat:@"/%@", parts[i]] : parts[i];
    int child = openat(fd, [parts[i] fileSystemRepresentation],
                       O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (child < 0) {
      int saved = errno;
      close(fd);
      HGIFail(error, saved, @"Cannot traverse publication parent");
      return -1;
    }
    struct stat st, named;
    BOOL ok = fstat(child, &st) == 0 &&
              fstatat(fd, [parts[i] fileSystemRepresentation], &named, AT_SYMLINK_NOFOLLOW) == 0 &&
              HGISame(st, named);
    NSDictionary *w = directories[prefix];
    if (ok && !w && capture) {
      directories[prefix] = @{@"identity" : HGIIdentity(st), @"original" : @YES};
      w = directories[prefix];
    }
    ok = ok && w && ![w[@"removed"] boolValue] && HGIMatches(st, w[@"identity"]);
    close(fd);
    if (!ok) {
      close(child);
      HGIFail(error, EPERM, @"Publication parent identity changed or is unclaimed");
      return -1;
    }
    fd = child;
  }
  *leaf = parts.lastObject;
  return fd;
}
static BOOL HGIParentFence(HoliGitIntegrationJournal *journal, NSString *path, int retained,
                           NSMutableDictionary *directories, NSError **error) {
  NSString *leaf = nil;
  int current = HGIParent(journal, path, directories, NO, &leaf, error);
  struct stat a, b;
  BOOL ok = current >= 0 && fstat(current, &a) == 0 && fstat(retained, &b) == 0 && HGISame(a, b);
  if (current >= 0)
    close(current);
  return ok ? YES : HGIFail(error, EPERM, @"Retained publication parent was detached");
}
static BOOL HGIPlan(HoliGitIntegrationJournal *journal, NSArray *changes, NSError **error) {
  NSDictionary *state = [journal readState:error];
  if (!state)
    return NO;
  if (![changes isKindOfClass:NSArray.class] || changes.count > 1000 ||
      ![([state[@"progress"][@"fileDirection"] isEqual:@"inverse"] ? state[@"progress"][@"inverseChanges"] : state[@"plan"][@"changes"]) isEqual:changes])
    return HGIFail(error, EINVAL, @"Changes do not match the immutable plan");
  NSMutableSet *paths = [NSMutableSet set],
               *names =
                   [NSMutableSet setWithArray:@[ @"lease", @"manifest.json", @"manifest.tmp" ]];
  for (id c in changes) {
    if (![c isKindOfClass:NSDictionary.class] || !HGIPath(c[@"path"]) ||
        !HGIValidState(c[@"old"]) || !HGIValidState(c[@"new"]) || !HGIName(c[@"newArtifact"]) ||
        !HGIName(c[@"oldSlot"]))
      return HGIFail(error, EINVAL, @"Invalid file change");
    NSString *key = [[c[@"path"] precomposedStringWithCanonicalMapping] lowercaseString];
    if ([paths containsObject:key])
      return HGIFail(error, EINVAL, @"Duplicate publication path");
    [paths addObject:key];
    for (NSString *name in @[
           c[@"newArtifact"], c[@"oldSlot"], [c[@"newArtifact"] stringByAppendingString:@".publish"]
         ]) {
      key = name.lowercaseString;
      if (!HGIName(name) || [names containsObject:key])
        return HGIFail(error, EINVAL, @"Aliased transaction artifact");
      [names addObject:key];
    }
  }
  for (NSDictionary *c in changes)
    for (NSDictionary *other in changes)
      if (other != c) {
        NSString *path = [[c[@"path"] precomposedStringWithCanonicalMapping] lowercaseString],
                 *ancestor =
                     [[other[@"path"] precomposedStringWithCanonicalMapping] lowercaseString];
        if ([path hasPrefix:[ancestor stringByAppendingString:@"/"]] &&
            ((c[@"old"] != NSNull.null && other[@"old"] != NSNull.null) ||
             (c[@"new"] != NSNull.null && other[@"new"] != NSNull.null)))
          return HGIFail(error, EINVAL, @"Plan contains overlapping file images");
      }
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:changes options:0 error:error];
  return encoded && encoded.length <= 32768
             ? YES
             : HGIFail(error, EFBIG, @"File plan exceeds recovery budget");
}
static BOOL HGICheckSlot(HoliGitIntegrationJournal *journal, NSDictionary *c,
                         NSMutableDictionary *w, NSError **error) {
  struct stat slot;
  if (fstatat(journal.transactionFD, [c[@"oldSlot"] fileSystemRepresentation], &slot,
              AT_SYMLINK_NOFOLLOW) == 0) {
    if (![w[@"displaceIntent"] boolValue] || !HGIMatches(slot, w[@"oldIdentity"]) ||
        !S_ISREG(slot.st_mode) || slot.st_nlink != 1)
      return HGIFail(error, EPERM, @"Unknown or replaced displaced entry retained");
    w[@"displaced"] = @YES;
  } else if (errno != ENOENT)
    return HGIFail(error, errno, @"Cannot inspect displaced entry");
  else if ([w[@"displaced"] boolValue] && ![w[@"oldCleaned"] boolValue] &&
           ![w[@"oldCleanupIntent"] boolValue])
    return HGIFail(error, EPERM, @"Displaced entry is missing without cleanup intent");
  return YES;
}
static BOOL HGISourceStatus(HoliGitIntegrationJournal *journal, NSDictionary *c,
                            NSMutableDictionary *w, NSError **error) {
  NSString *scratch = [c[@"newArtifact"] stringByAppendingString:@".publish"];
  struct stat st;
  if (fstatat(journal.transactionFD, scratch.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) ==
      0) {
    if (!HGIMatches(st, w[@"scratchIdentity"]) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
        [w[@"scratchConsumed"] boolValue])
      return HGIFail(error, EPERM, @"Unknown, linked or replaced publication source retained");
  } else if (errno != ENOENT)
    return HGIFail(error, errno, @"Cannot inspect publication source");
  else if (w[@"scratchIdentity"]) {
    if (![w[@"consumeIntent"] boolValue] && ![w[@"scratchCleaned"] boolValue])
      return HGIFail(error, EPERM, @"Unconsumed publication source disappeared");
    if (![w[@"scratchCleaned"] boolValue])
      w[@"scratchConsumed"] = @YES;
  }
  return YES;
}
static BOOL HGIReplacementInventory(HoliGitIntegrationJournal *journal, NSString *path,
                                    int parent, NSString *leaf, NSArray *changes,
                                    NSMutableDictionary *dirs, BOOL capture, NSError **error) {
  struct stat named, opened, final;
  int fd = openat(parent, leaf.fileSystemRepresentation,
                  O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  BOOL ok = fd >= 0 && fstat(fd, &opened) == 0 &&
            fstatat(parent, leaf.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
            HGISame(opened, named);
  NSDictionary *w = dirs[path];
  if (ok && !w && capture) {
    dirs[path] = @{@"identity":HGIIdentity(opened), @"original":@YES};
    w = dirs[path];
  }
  ok = ok && w && [w[@"original"] boolValue] && ![w[@"removed"] boolValue] &&
       HGIMatches(opened, w[@"identity"]);
  int scan = ok ? openat(fd, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  DIR *entries = scan >= 0 ? fdopendir(scan) : NULL;
  if (!entries && scan >= 0) close(scan);
  ok = ok && entries != NULL;
  while (ok) {
    errno = 0;
    struct dirent *entry = readdir(entries);
    if (!entry) { if (errno) ok = NO; break; }
    NSString *name = [NSString stringWithUTF8String:entry->d_name];
    if ([name isEqual:@"."] || [name isEqual:@".."]) continue;
    if (!HGIName(name)) { ok = NO; break; }
    NSString *child = [path stringByAppendingFormat:@"/%@", name];
    BOOL file = NO, directory = NO;
    for (NSDictionary *c in changes) {
      if (c[@"old"] == NSNull.null || c[@"new"] != NSNull.null) continue;
      if ([c[@"path"] isEqual:child]) file = YES;
      if ([c[@"path"] hasPrefix:[child stringByAppendingString:@"/"]]) directory = YES;
    }
    struct stat st;
    if ((!file && !directory) ||
        fstatat(fd, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW)) { ok = NO; break; }
    if (S_ISDIR(st.st_mode) && directory && HGIPath(child))
      ok = HGIReplacementInventory(journal, child, fd, name, changes, dirs, capture, error);
    else
      ok = file && S_ISREG(st.st_mode) && st.st_nlink == 1;
  }
  if (entries) closedir(entries);
  ok = ok && fstat(fd, &final) == 0 && HGISame(opened, final) &&
       opened.st_mtimespec.tv_sec == final.st_mtimespec.tv_sec &&
       opened.st_mtimespec.tv_nsec == final.st_mtimespec.tv_nsec &&
       opened.st_ctimespec.tv_sec == final.st_ctimespec.tv_sec &&
       opened.st_ctimespec.tv_nsec == final.st_ctimespec.tv_nsec &&
       fstatat(parent, leaf.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
       HGISame(final, named) && [journal validateFence:error];
  if (fd >= 0) close(fd);
  return ok ? YES : HGIFail(error, EBUSY, @"Unknown or changed replacement directory entry retained");
}
static BOOL HGIPreflightEntryMetadata(HoliGitIntegrationJournal *journal, NSArray *changes,
                                     NSDictionary *files, NSMutableDictionary *dirs,
                                     BOOL capture, NSError **error) {
  for (NSDictionary *c in changes) {
    NSString *path = c[@"path"], *leaf = nil;
    int parent = HGIParent(journal, path, dirs, capture, &leaf, error);
    if (parent < 0) {
      if (errno == ENOENT || errno == ENOTDIR) continue;
      return NO;
    }
    struct stat st;
    if (fstatat(parent, leaf.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW)) {
      int saved = errno; close(parent);
      if (saved == ENOENT) continue;
      return HGIFail(error, saved, @"Cannot inspect preflight entry metadata");
    }
    NSDictionary *w = files[path];
    BOOL ok;
    if (S_ISDIR(st.st_mode) && c[@"old"] == NSNull.null && c[@"new"] != NSNull.null) {
      BOOL replacement = NO;
      for (NSDictionary *descendant in changes)
        if (descendant[@"old"] != NSNull.null && descendant[@"new"] == NSNull.null &&
            [descendant[@"path"] hasPrefix:[path stringByAppendingString:@"/"]]) replacement = YES;
      ok = replacement && (!w || HGIMatches(st, w[@"oldDirectoryIdentity"])) &&
           HGIReplacementInventory(journal, path, parent, leaf, changes, dirs, capture, error);
    } else if (S_ISDIR(st.st_mode)) {
      ok = w && [w[@"displaced"] boolValue] && dirs[path] &&
           ![dirs[path][@"original"] boolValue] && HGIMatches(st, dirs[path][@"identity"]);
    } else {
      id owner = [w[@"displaced"] boolValue] || c[@"old"] == NSNull.null
                     ? w[@"scratchIdentity"] : w[@"oldIdentity"];
      BOOL authorized = c[@"old"] != NSNull.null || [w[@"consumeIntent"] boolValue];
      ok = S_ISREG(st.st_mode) && st.st_nlink == 1 && authorized &&
           (!w || (owner && HGIMatches(st, owner)));
    }
    close(parent);
    if (!ok) return HGIFail(error, EBUSY, @"Unowned or changed preflight entry retained");
  }
  return YES;
}
BOOL HGIPreflightIntegrationFiles(HoliGitIntegrationJournal *journal,
                                  NSArray<NSDictionary *> *changes, NSError **error) {
  if (!journal || !HGIPlan(journal, changes, error))
    return NO;
  NSDictionary *p = HGIProgress(journal, error);
  if (!p)
    return NO;
  NSMutableDictionary *progress = [p mutableCopy],
                      *files = [p[@"files"] mutableCopy] ?: [NSMutableDictionary dictionary],
                      *dirs =
                          [p[@"fileDirectories"] mutableCopy] ?: [NSMutableDictionary dictionary];
  NSMutableDictionary *budgetFiles = [files mutableCopy], *budgetDirs = [dirs mutableCopy];
  NSDictionary *identity = @{@"dev" : @(ULLONG_MAX), @"ino" : @(ULLONG_MAX), @"type" : @(S_IFREG)};
  for (NSDictionary *c in changes) {
    NSMutableDictionary *budgetFile =
        [budgetFiles[c[@"path"]] mutableCopy] ?: [NSMutableDictionary dictionary];
    [budgetFile addEntriesFromDictionary:@{
      @"prepared" : @YES,
      @"oldIdentity" : identity,
      @"oldDirectoryIdentity" : identity,
      @"scratchIdentity" : identity,
      @"publishedIdentity" : identity,
      @"displaceIntent" : @YES,
      @"displaced" : @YES,
      @"consumeIntent" : @YES,
      @"scratchConsumed" : @YES,
      @"scratchReady" : @YES,
      @"oldCleanupIntent" : @YES,
      @"oldCleaned" : @YES,
      @"scratchCleanupIntent" : @YES,
      @"scratchCleaned" : @YES
    }];
    budgetFiles[c[@"path"]] = budgetFile;
    NSString *prefix = @"";
    NSArray *parts = [c[@"path"] componentsSeparatedByString:@"/"];
    for (NSString *part in parts) {
      prefix = prefix.length ? [prefix stringByAppendingFormat:@"/%@", part] : part;
      NSMutableDictionary *budgetDirectory =
          [budgetDirs[prefix] mutableCopy] ?: [NSMutableDictionary dictionary];
      [budgetDirectory addEntriesFromDictionary:@{
        @"identity" : identity,
        @"original" : @NO,
        @"removed" : @YES,
        @"removeIntent" : @YES,
        @"createIntent" : @YES
      }];
      budgetDirs[prefix] = budgetDirectory;
    }
  }
  NSMutableDictionary *budget = [progress mutableCopy];
  budget[@"files"] = budgetFiles;
  budget[@"fileDirectories"] = budgetDirs;
  budget[@"filesPrepared"] = @YES;
  NSData *budgetBytes = [NSJSONSerialization dataWithJSONObject:budget options:0 error:error];
  if (!budgetBytes || budgetBytes.length > 4 * 1024 * 1024)
    return HGIFail(error, EFBIG, @"Plan expansion exceeds durable progress budget");
  NSMutableDictionary *manifestBudget = [[journal readState:error] mutableCopy];
  if (!manifestBudget)
    return NO;
  manifestBudget[@"progress"] = budget;
  manifestBudget[@"finalized"] = @YES;
  NSMutableDictionary *artifactPhases = [manifestBudget[@"artifactProgress"] mutableCopy],
                      *artifactCleanup = [manifestBudget[@"artifactCleanup"] mutableCopy];
  for (NSDictionary *record in manifestBudget[@"artifacts"]) {
    artifactPhases[record[@"name"]] = @"cleaned";
    artifactCleanup[record[@"name"]] = @YES;
  }
  manifestBudget[@"artifactProgress"] = artifactPhases;
  manifestBudget[@"artifactCleanup"] = artifactCleanup;
  NSData *manifestBytes = [NSJSONSerialization dataWithJSONObject:manifestBudget
                                                          options:0
                                                            error:error];
  if (!manifestBytes || manifestBytes.length > 8 * 1024 * 1024)
    return HGIFail(error, EFBIG, @"Plan expansion exceeds durable manifest budget");
  if (!HGIPreflightEntryMetadata(journal, changes, files, dirs,
                                 ![p[@"filesPrepared"] boolValue], error)) return NO;
  for (NSDictionary *c in changes) {
    NSString *path = c[@"path"], *leaf = nil;
    NSMutableDictionary *w = [files[path] mutableCopy] ?: [NSMutableDictionary dictionary];
    if (!HGICheckSlot(journal, c, w, error) ||
        (c[@"new"] != NSNull.null && !HGISourceStatus(journal, c, w, error)))
      return NO;
    int parent = HGIParent(journal, path, dirs, ![p[@"filesPrepared"] boolValue], &leaf, error);
    id current = NSNull.null;
    struct stat st = {0};
    if (parent >= 0) {
      current = HGIFileState(parent, leaf, &st, error);
      close(parent);
      if (!current)
        return NO;
    } else if (errno != ENOENT && errno != ENOTDIR)
      return NO;
    if ([c[@"old"] isEqual:c[@"new"]]) {
      if (![current isEqual:c[@"old"]])
        return HGIFail(error, EBUSY, @"Unchanged tracked image differs");
      continue;
    }
    if (!files[path]) {
      if ([current isEqual:@"directory"]) {
        NSDictionary *directory = dirs[path];
        if (c[@"old"] != NSNull.null || c[@"new"] == NSNull.null ||
            ![directory[@"original"] boolValue] || !HGIMatches(st, directory[@"identity"]))
          return HGIFail(error, EBUSY, @"Uninventoried or replaced directory obstructs a file change");
        w[@"oldDirectoryIdentity"] = directory[@"identity"];
      } else if (c[@"old"] != NSNull.null) {
        if (![current isEqual:c[@"old"]])
          return HGIFail(error, EBUSY, @"Working content differs from authorized old image");
        w[@"oldIdentity"] = HGIIdentity(st);
        w[@"oldPermissions"] = @(st.st_mode & 0777);
      } else if (current != NSNull.null)
        return HGIFail(error, EBUSY, @"Untracked content blocks publication");
      w[@"prepared"] = @YES;
    }
    files[path] = w;
    if (c[@"new"] != NSNull.null && ![w[@"scratchConsumed"] boolValue]) {
      NSData *bytes = [journal readArtifactNamed:c[@"newArtifact"] error:error];
      git_oid oid;
      if (!bytes || git_odb_hash(&oid, bytes.bytes, bytes.length, GIT_OBJECT_BLOB) ||
          ![c[@"new"][@"oid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&oid)]])
        return HGIFail(error, EPERM,
                       @"Immutable publication image is unavailable or does not match the plan");
    }
  }
  for (NSDictionary *c in changes) {
    if ([c[@"old"] isEqual:c[@"new"]])
      continue;
    NSString *path = c[@"path"], *leaf = nil;
    NSDictionary *w = files[path];
    int parent = HGIParent(journal, path, dirs, NO, &leaf, error);
    int parentError = parent < 0 ? errno : 0;
    id current = NSNull.null;
    struct stat st = {0};
    if (parent >= 0) {
      current = HGIFileState(parent, leaf, &st, error);
      close(parent);
      if (!current)
        return NO;
    } else if (errno != ENOENT && errno != ENOTDIR)
      return NO;
    if ([w[@"scratchConsumed"] boolValue]) {
      if (![current isEqual:c[@"new"]] || !HGIMatches(st, w[@"scratchIdentity"]) ||
          (w[@"newPermissions"] && !HNGUnsignedMatches(w[@"newPermissions"],st.st_mode & 0777)))
        return HGIFail(
            error, EBUSY,
            @"Consumed publication source cannot recreate newer or missing working content");
    } else if ([current isEqual:@"directory"]) {
      NSDictionary *dw = dirs[path];
      BOOL replacement = c[@"new"] != NSNull.null && HGIMatches(st, w[@"oldDirectoryIdentity"]);
      BOOL created = c[@"new"] == NSNull.null && [w[@"displaced"] boolValue] &&
                     ![dw[@"original"] boolValue] && HGIMatches(st, dw[@"identity"]);
      if (!replacement && !created)
        return HGIFail(error, EBUSY, @"Directory obstruction changed identity");
    } else if (current != NSNull.null) {
      if ([w[@"displaced"] boolValue] || ![current isEqual:c[@"old"]] ||
          !HGIMatches(st, w[@"oldIdentity"]) || (w[@"oldPermissions"] && !HNGUnsignedMatches(w[@"oldPermissions"],st.st_mode & 0777)))
        return HGIFail(error, EBUSY, @"Newer working content retained");
    } else if (c[@"old"] != NSNull.null && ![w[@"displaced"] boolValue] &&
               ![w[@"oldCleaned"] boolValue])
      return HGIFail(error, EBUSY, @"Absence does not prove an old image was displaced");
    if (parent < 0 && parentError == ENOTDIR) {
      NSString *ancestor = HGIAncestor(path, changes, YES);
      if (!ancestor)
        ancestor = HGIAncestor(path, changes, NO);
      if (!ancestor || (c[@"old"] != NSNull.null && ![w[@"displaced"] boolValue]))
        return HGIFail(error, EBUSY, @"Unwitnessed ancestor file blocks replay");
    }
  }
  if (error)
    *error = nil;
  return HGIStore(journal, progress, files, dirs, error);
}
static BOOL HGIWriteScratch(HoliGitIntegrationJournal *journal, NSDictionary *c,
                            NSMutableDictionary *progress, NSMutableDictionary *files,
                            NSMutableDictionary *dirs, HoliGitIntegrationFilesObserver observer, NSError **error) {
  NSString *path = c[@"path"], *scratch = [c[@"newArtifact"] stringByAppendingString:@".publish"];
  NSMutableDictionary *w = [files[path] mutableCopy];
  if (!HGISourceStatus(journal, c, w, error) || [w[@"scratchConsumed"] boolValue])
    return HGIFail(error, EPERM, @"Publication source is single-use");
  NSData *source = [journal readArtifactNamed:c[@"newArtifact"] error:error];
  if (!source)
    return NO;
  BOOL existing = w[@"scratchIdentity"] != nil;
  if (![journal validateFence:error])
    return NO;
  int fd = openat(journal.transactionFD, scratch.fileSystemRepresentation,
                  O_WRONLY | O_NOFOLLOW | O_CLOEXEC | (existing ? 0 : (O_CREAT | O_EXCL)), 0600);
  struct stat st, named;
  if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
      (existing && !HGIMatches(st, w[@"scratchIdentity"]))) {
    if (fd >= 0)
      close(fd);
    return HGIFail(error, EPERM, @"Cannot claim publication source");
  }
  if (!existing) {
    if (fsync(journal.transactionFD)) {
      close(fd);
      return HGIFail(error, errno, @"Cannot persist publication source reservation");
    }
    w[@"scratchIdentity"] = HGIIdentity(st);
    files[path] = w;
    if (!HGIStore(journal, progress, files, dirs, error)) {
      close(fd);
      return NO;
    }
  }
  if ([w[@"scratchReady"] boolValue]) {
    close(fd);
    id image = HGIFileState(journal.transactionFD, scratch, &st, error);
    return [image isEqual:c[@"new"]] && HGIMatches(st, w[@"scratchIdentity"])
               ? YES
               : HGIFail(error, EPERM, @"Ready publication source was changed");
  }
  if (observer) observer(@"scratch-claimed", path);
  BOOL ok = [journal validateFence:error] &&
            fstatat(journal.transactionFD, scratch.fileSystemRepresentation, &named,
                    AT_SYMLINK_NOFOLLOW) == 0 &&
            HGISame(st, named) && named.st_nlink == 1 && ftruncate(fd, 0) == 0;
  const uint8_t *p = source.bytes;
  NSUInteger left = source.length;
  while (ok && left) {
    ssize_t n = write(fd, p, left);
    if (n < 0 && errno == EINTR)
      continue;
    if (n <= 0) {
      ok = NO;
      break;
    }
    p += n;
    left -= (NSUInteger)n;
  }
  mode_t permissions = [c[@"new"][@"mode"] intValue] == 33261 ? 0755 : 0644;
  NSDictionary *state = [journal readState:error];
  if ([state[@"progress"][@"fileDirection"] isEqual:@"inverse"]) {
    unsigned long long parsed;
    if (state[@"progress"][@"coordinator"][@"acknowledgment"]) {
      if (HGIOriginalPermissions(state,c,&parsed)) permissions = (mode_t)parsed;
      else ok = NO;
    } else {
      id original = state[@"progress"][@"files"][path][@"oldPermissions"];
      if (original && (!HNGParseUnsigned(original,0777,&parsed) || ((parsed & S_IXUSR) != 0) != ([c[@"new"][@"mode"] intValue] == 33261))) ok = NO;
      else if (original) permissions = (mode_t)parsed;
    }
  }
  w[@"newPermissions"] = @(permissions); files[path] = w;
  ok = ok && HGIStore(journal,progress,files,dirs,error) && fchmod(fd,permissions) == 0 && fsync(fd) == 0;
  close(fd);
  id image = ok ? HGIFileState(journal.transactionFD, scratch, &st, error) : nil;
  if (!image || ![image isEqual:c[@"new"]] || !HGIMatches(st, w[@"scratchIdentity"]))
    return HGIFail(error, EIO, @"Publication source write is incomplete or changed");
  w[@"scratchReady"] = @YES;
  files[path] = w;
  return HGIStore(journal, progress, files, dirs, error);
}
static BOOL HGIEnsureParents(HoliGitIntegrationJournal *journal, NSString *path,
                             NSMutableDictionary *progress, NSMutableDictionary *files,
                             NSMutableDictionary *dirs, NSError **error) {
  NSArray *parts = [path componentsSeparatedByString:@"/"];
  NSString *prefix = @"";
  for (NSUInteger i = 0; i + 1 < parts.count; i++) {
    prefix = prefix.length ? [prefix stringByAppendingFormat:@"/%@", parts[i]] : parts[i];
    NSString *leaf = nil;
    int parent = HGIParent(journal, prefix, dirs, NO, &leaf, error);
    if (parent < 0)
      return NO;
    struct stat st;
    BOOL exists = fstatat(parent, leaf.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) == 0;
    NSMutableDictionary *dw = [dirs[prefix] mutableCopy];
    if (exists) {
      BOOL ok = S_ISDIR(st.st_mode) && dw && ![dw[@"removed"] boolValue] &&
                HGIMatches(st, dw[@"identity"]);
      close(parent);
      if (!ok)
        return HGIFail(error, EBUSY, @"Unclaimed or replaced publication directory retained");
      continue;
    }
    if (errno != ENOENT || (dw && ![dw[@"removed"] boolValue] && dw[@"identity"])) {
      close(parent);
      return HGIFail(error, EBUSY, @"Known publication directory disappeared");
    }
    dw = [@{@"createIntent" : @YES} mutableCopy];
    dirs[prefix] = dw;
    if (!HGIStore(journal, progress, files, dirs, error) ||
        !HGIParentFence(journal, prefix, parent, dirs, error)) {
      close(parent);
      return NO;
    }
    if (mkdirat(parent, leaf.fileSystemRepresentation, 0755)) {
      int e = errno;
      close(parent);
      return HGIFail(error, e, @"Cannot create publication directory");
    }
    int child = openat(parent, leaf.fileSystemRepresentation,
                       O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    BOOL ok = child >= 0 && fstat(child, &st) == 0 && fsync(child) == 0 && fsync(parent) == 0;
    if (child >= 0)
      close(child);
    close(parent);
    if (!ok)
      return HGIFail(error, EIO, @"Publication directory is not durable");
    dw[@"identity"] = HGIIdentity(st);
    dw[@"original"] = @NO;
    dirs[prefix] = dw;
    if (!HGIStore(journal, progress, files, dirs, error))
      return NO;
  }
  return YES;
}
static BOOL HGIRemoveOriginalDirectories(HoliGitIntegrationJournal *journal, NSString *path,
                                         NSMutableDictionary *progress, NSMutableDictionary *files,
                                         NSMutableDictionary *dirs, NSError **error) {
  NSArray *ordered =
      [dirs.allKeys sortedArrayUsingComparator:^NSComparisonResult(NSString *a, NSString *b) {
        if (a.length != b.length)
          return a.length > b.length ? NSOrderedAscending : NSOrderedDescending;
        return [a compare:b];
      }];
  for (NSString *directory in ordered) {
    if (![directory isEqual:path] && ![directory hasPrefix:[path stringByAppendingString:@"/"]])
      continue;
    NSMutableDictionary *dw = [dirs[directory] mutableCopy];
    if (![dw[@"original"] boolValue])
      return HGIFail(error, EBUSY, @"New directory obstructs original directory replacement");
    if ([dw[@"removed"] boolValue])
      continue;
    NSString *leaf = nil;
    int parent = HGIParent(journal, directory, dirs, NO, &leaf, error);
    if (parent < 0)
      return NO;
    struct stat st;
    if (fstatat(parent, leaf.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW)) {
      close(parent);
      if (errno != ENOENT || ![dw[@"removeIntent"] boolValue])
        return HGIFail(error, EBUSY, @"Original directory vanished without removal intent");
    } else {
      if (!S_ISDIR(st.st_mode) || !HGIMatches(st, dw[@"identity"])) {
        close(parent);
        return HGIFail(error, EBUSY, @"Original directory was replaced; retained");
      }
      dw[@"removeIntent"] = @YES;
      dirs[directory] = dw;
      if (!HGIStore(journal, progress, files, dirs, error) ||
          !HGIParentFence(journal, directory, parent, dirs, error) ||
          fstatat(parent, leaf.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) ||
          !HGIMatches(st, dw[@"identity"])) {
        close(parent);
        return HGIFail(error, EPERM, @"Directory changed before removal");
      }
      if (unlinkat(parent, leaf.fileSystemRepresentation, AT_REMOVEDIR) || fsync(parent)) {
        int e = errno;
        close(parent);
        return HGIFail(error, e, @"Only known empty original directories can be removed");
      }
      close(parent);
    }
    dw[@"removed"] = @YES;
    dirs[directory] = dw;
    if (!HGIStore(journal, progress, files, dirs, error))
      return NO;
  }
  return YES;
}
BOOL HGIApplyIntegrationFiles(HoliGitIntegrationJournal *journal, NSArray<NSDictionary *> *changes,
                              HoliGitIntegrationFilesObserver observer, NSError **error) {
  if (!HGIPreflightIntegrationFiles(journal, changes, error))
    return NO;
  NSMutableDictionary *progress = [HGIProgress(journal, error) mutableCopy];
  if (!progress)
    return NO;
  NSMutableDictionary *files = [progress[@"files"] mutableCopy],
                      *dirs = [progress[@"fileDirectories"] mutableCopy];
  NSArray *ordered =
      [changes sortedArrayUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        BOOL ad = a[@"new"] == NSNull.null, bd = b[@"new"] == NSNull.null;
        if (ad != bd)
          return ad ? NSOrderedAscending : NSOrderedDescending;
        return [a[@"path"] compare:b[@"path"]];
      }];
  for (NSDictionary *c in ordered) {
    NSString *path = c[@"path"];
    if ([c[@"old"] isEqual:c[@"new"]])
      continue;
    if (observer)
      observer(@"entry-start", path);
    NSMutableDictionary *w = [files[path] mutableCopy];
    if ([w[@"scratchConsumed"] boolValue])
      continue;
    if (c[@"new"] != NSNull.null && !HGIWriteScratch(journal, c, progress, files, dirs, observer, error))
      return NO;
    w = [files[path] mutableCopy];
    if (c[@"old"] != NSNull.null && ![w[@"displaced"] boolValue]) {
      NSString *leaf = nil;
      int parent = HGIParent(journal, path, dirs, NO, &leaf, error);
      if (parent < 0)
        return NO;
      struct stat st;
      id current = HGIFileState(parent, leaf, &st, error);
      if (![current isEqual:c[@"old"]] || !HGIMatches(st, w[@"oldIdentity"]) ||
          (w[@"oldPermissions"] && !HNGUnsignedMatches(w[@"oldPermissions"],st.st_mode & 0777))) {
        close(parent);
        return HGIFail(error, EBUSY, @"Old image changed before displacement");
      }
      w[@"displaceIntent"] = @YES;
      files[path] = w;
      if (!HGIStore(journal, progress, files, dirs, error) ||
          !HGIParentFence(journal, path, parent, dirs, error)) {
        close(parent);
        return NO;
      }
      current = HGIFileState(parent, leaf, &st, error);
      if (![current isEqual:c[@"old"]] || !HGIMatches(st, w[@"oldIdentity"]) ||
          (w[@"oldPermissions"] && !HNGUnsignedMatches(w[@"oldPermissions"],st.st_mode & 0777))) {
        close(parent);
        return HGIFail(error, EBUSY, @"Old entry changed at displacement");
      }
      struct stat atRename;
      if (!HGIParentFence(journal, path, parent, dirs, error) ||
          fstatat(parent, leaf.fileSystemRepresentation, &atRename, AT_SYMLINK_NOFOLLOW) ||
          !HGIUnchanged(st, atRename)) {
        close(parent);
        return HGIFail(error, EPERM, @"Old entry changed at rename fence");
      }
      if (renameatx_np(parent, leaf.fileSystemRepresentation, journal.transactionFD,
                       [c[@"oldSlot"] fileSystemRepresentation], RENAME_EXCL)) {
        int e = errno;
        close(parent);
        return HGIFail(error, e, @"Cannot exclusively displace old entry");
      }
      BOOL durable = fsync(parent) == 0 && fsync(journal.transactionFD) == 0;
      close(parent);
      struct stat moved;
      id movedImage =
          durable ? HGIFileState(journal.transactionFD, c[@"oldSlot"], &moved, error) : nil;
      if (!movedImage || ![movedImage isEqual:c[@"old"]] || !HGIMatches(moved, w[@"oldIdentity"]))
        return HGIFail(error, EPERM,
                       @"Displaced entry mismatch; evidence retained without rollback");
      w[@"displaced"] = @YES;
      files[path] = w;
      if (!HGIStore(journal, progress, files, dirs, error))
        return NO;
      if (observer)
        observer(@"old-displaced", path);
    }
    if (c[@"new"] == NSNull.null) {
      if (observer)
        observer(@"entry-deleted", path);
      continue;
    }
    if (w[@"oldDirectoryIdentity"] &&
        !HGIRemoveOriginalDirectories(journal, path, progress, files, dirs, error))
      return NO;
    if (!HGIEnsureParents(journal, path, progress, files, dirs, error))
      return NO;
    NSString *leaf = nil;
    int parent = HGIParent(journal, path, dirs, NO, &leaf, error);
    if (parent < 0)
      return NO;
    w = [files[path] mutableCopy];
    w[@"consumeIntent"] = @YES;
    files[path] = w;
    if (!HGIStore(journal, progress, files, dirs, error) ||
        !HGIParentFence(journal, path, parent, dirs, error)) {
      close(parent);
      return NO;
    }
    struct stat source, dest;
    NSString *scratch = [c[@"newArtifact"] stringByAppendingString:@".publish"];
    id image = HGIFileState(journal.transactionFD, scratch, &source, error);
    if (![image isEqual:c[@"new"]] || !HGIMatches(source, w[@"scratchIdentity"])) {
      close(parent);
      return HGIFail(error, EPERM, @"Single-use publication source changed before install");
    }
    if (fstatat(parent, leaf.fileSystemRepresentation, &dest, AT_SYMLINK_NOFOLLOW) == 0 ||
        errno != ENOENT) {
      close(parent);
      return HGIFail(error, EBUSY, @"Destination appeared before publication");
    }
    struct stat atRename;
    if (!HGIParentFence(journal, path, parent, dirs, error) ||
        fstatat(journal.transactionFD, scratch.fileSystemRepresentation, &atRename,
                AT_SYMLINK_NOFOLLOW) ||
        !HGIUnchanged(source, atRename)) {
      close(parent);
      return HGIFail(error, EPERM, @"Publication source changed at rename fence");
    }
    if (renameatx_np(journal.transactionFD, scratch.fileSystemRepresentation, parent,
                     leaf.fileSystemRepresentation, RENAME_EXCL)) {
      int e = errno;
      close(parent);
      return HGIFail(error, e, @"Exclusive publication refused");
    }
    BOOL durable = fsync(journal.transactionFD) == 0 && fsync(parent) == 0;
    image = HGIFileState(parent, leaf, &dest, error);
    close(parent);
    if (!durable || ![image isEqual:c[@"new"]] || !HGIMatches(dest, w[@"scratchIdentity"]))
      return HGIFail(error, EPERM, @"Published inode changed; no rollback attempted");
    if (observer) observer(@"new-consumed", path);
    w[@"publishedIdentity"] = HGIIdentity(dest);
    w[@"scratchConsumed"] = @YES;
    files[path] = w;
    if (!HGIStore(journal, progress, files, dirs, error))
      return NO;
    if (observer)
      observer(@"new-published", path);
  }
  return [journal validateFence:error];
}
BOOL HGICleanupIntegrationFiles(HoliGitIntegrationJournal *journal, NSError **error) {
  NSDictionary *state = [journal readState:error];
  if (!state)
    return NO;
  NSArray *changes = [state[@"progress"][@"fileDirection"] isEqual:@"inverse"] ? state[@"progress"][@"inverseChanges"] : state[@"plan"][@"changes"];
  if (!HGIPlan(journal, changes, error))
    return NO;
  NSMutableDictionary *progress = [HGIProgress(journal, error) mutableCopy];
  if (!progress)
    return NO;
  NSMutableDictionary *files = [progress[@"files"] mutableCopy] ?: [NSMutableDictionary dictionary],
                      *dirs = [progress[@"fileDirectories"] mutableCopy]
                                  ?: [NSMutableDictionary dictionary];
  for (NSDictionary *c in changes) {
    NSString *path = c[@"path"];
    NSMutableDictionary *w = [files[path] mutableCopy] ?: [NSMutableDictionary dictionary];
    for (NSString *kind in @[ @"old", @"scratch" ]) {
      BOOL old = [kind isEqual:@"old"];
      NSString *identityKey = old ? @"oldIdentity" : @"scratchIdentity",
               *intentKey = old ? @"oldCleanupIntent" : @"scratchCleanupIntent",
               *doneKey = old ? @"oldCleaned" : @"scratchCleaned";
      NSString *name =
          old ? c[@"oldSlot"] : [c[@"newArtifact"] stringByAppendingString:@".publish"];
      if (!old && w[@"scratchIdentity"] && [w[@"consumeIntent"] boolValue] &&
          ![w[@"scratchConsumed"] boolValue] && ![w[@"scratchCleanupIntent"] boolValue]) {
        struct stat source;
        if (fstatat(journal.transactionFD, name.fileSystemRepresentation, &source,
                    AT_SYMLINK_NOFOLLOW)) {
          if (errno != ENOENT)
            return HGIFail(error, errno, @"Cannot inspect consumed source cleanup");
          w[@"scratchConsumed"] = @YES;
          files[path] = w;
          if (!HGIStore(journal, progress, files, dirs, error))
            return NO;
        }
      }
      if (!old && [w[@"scratchConsumed"] boolValue]) {
        struct stat st;
        if (fstatat(journal.transactionFD, name.fileSystemRepresentation, &st,
                    AT_SYMLINK_NOFOLLOW) == 0 ||
            errno != ENOENT)
          return HGIFail(error, EPERM, @"Consumed publication name reappeared; retained");
        continue;
      }
      if (!w[identityKey] || (old && ![w[@"displaceIntent"] boolValue])) {
        struct stat unknown;
        if (fstatat(journal.transactionFD, name.fileSystemRepresentation, &unknown,
                    AT_SYMLINK_NOFOLLOW) == 0 ||
            errno != ENOENT)
          return HGIFail(error, EPERM, @"Unclaimed cleanup artifact retained");
        continue;
      }
      if ([w[doneKey] boolValue]) {
        struct stat st;
        if (fstatat(journal.transactionFD, name.fileSystemRepresentation, &st,
                    AT_SYMLINK_NOFOLLOW) == 0 ||
            errno != ENOENT)
          return HGIFail(error, EPERM, @"Artifact reappeared after cleanup; retained");
        continue;
      }
      struct stat st;
      if (fstatat(journal.transactionFD, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) ==
          0) {
        if (!HGIMatches(st, w[identityKey]) || !S_ISREG(st.st_mode) || st.st_nlink != 1)
          return HGIFail(error, EPERM, @"Unknown, replaced or linked cleanup artifact retained");
        if (old || [w[@"scratchReady"] boolValue]) {
          id image = HGIFileState(journal.transactionFD, name, &st, error);
          if (![image isEqual:c[old ? @"old" : @"new"]] || !HGIMatches(st, w[identityKey]))
            return HGIFail(error, EPERM, @"Changed cleanup artifact retained");
        }
        struct stat verified = st;
        w[intentKey] = @YES;
        files[path] = w;
        if (!HGIStore(journal, progress, files, dirs, error) || ![journal validateFence:error])
          return NO;
        if (fstatat(journal.transactionFD, name.fileSystemRepresentation, &st,
                    AT_SYMLINK_NOFOLLOW) ||
            !HGIMatches(st, w[identityKey]) || !S_ISREG(st.st_mode) || !HGIUnchanged(st, verified))
          return HGIFail(error, EPERM, @"Cleanup artifact changed at unlink");
        if (unlinkat(journal.transactionFD, name.fileSystemRepresentation, 0) ||
            fsync(journal.transactionFD))
          return HGIFail(error, errno, @"Artifact cleanup incomplete");
        if (journal.checkpoint)
          journal.checkpoint(old ? @"file-old-cleaned" : @"file-scratch-cleaned", path);
      } else if (errno != ENOENT || ![w[intentKey] boolValue])
        return HGIFail(error, EPERM, @"Cleanup artifact missing without durable intent");
      w[doneKey] = @YES;
      files[path] = w;
      if (!HGIStore(journal, progress, files, dirs, error))
        return NO;
    }
  }
  return [journal validateFence:error];
}

BOOL HGIPreflightAbortIntegrationFiles(HoliGitIntegrationJournal *journal, NSError **error) {
  NSDictionary *state = [journal readState:error];
  if (!state || [state[@"progress"][@"fileDirection"] isEqual:@"inverse"]) return HGIFail(error, EBUSY, @"Invalid abort preflight direction");
  return HGIVerifyRetainedIntegrationFiles(journal,NO,error) && HGIPreflightIntegrationFiles(journal, state[@"plan"][@"changes"], error);
}
BOOL HGIPrepareAbortIntegrationFiles(HoliGitIntegrationJournal *journal, NSError **error) {
  NSDictionary *state = [journal readState:error];
  if (!state) return NO;
  if (state[@"progress"][@"inverseChanges"]) return YES;
  if (!HGIPreflightAbortIntegrationFiles(journal,error)) return NO;
  NSMutableArray *inverse = [NSMutableArray array];
  for (NSDictionary *change in state[@"plan"][@"changes"]) {
    NSString *artifact = [NSString stringWithFormat:@"inverse-new-%lu",(unsigned long)inverse.count];
    if (change[@"old"] != NSNull.null) {
      NSString *slot = change[@"oldSlot"];
      int fd = openat(journal.transactionFD,slot.fileSystemRepresentation,O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
      struct stat before, after;
      NSMutableData *bytes = [NSMutableData data]; uint8_t buffer[16384]; BOOL ok = fd >= 0 && !fstat(fd,&before);
      while (ok) {
        ssize_t n = read(fd,buffer,sizeof(buffer));
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 || bytes.length + (NSUInteger)MAX(n,0) > 16 * 1024 * 1024) { ok = NO; break; }
        if (!n) break;
        [bytes appendBytes:buffer length:(NSUInteger)n];
      }
      ok = ok && !fstat(fd,&after) && HGIUnchanged(before,after);
      if (fd >= 0) close(fd);
      git_oid oid;
      if (!ok || git_odb_hash(&oid,bytes.bytes,bytes.length,GIT_OBJECT_BLOB) ||
          ![change[@"old"][@"oid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&oid)]] ||
          ![journal writeArtifact:bytes named:artifact error:error]) return HGIFail(error, EBUSY, @"Abort preimage changed");
    }
    [inverse addObject:@{@"path":change[@"path"],@"old":change[@"new"],@"new":change[@"old"],
      @"newArtifact":artifact,@"oldSlot":[NSString stringWithFormat:@"inverse-old-%lu",(unsigned long)inverse.count]}];
  }
  NSMutableDictionary *progress = [[journal readState:error][@"progress"] mutableCopy];
  if (!progress) return NO;
  progress[@"inverseChanges"] = inverse;
  progress[@"fileDirection"] = @"inverse";
  if (![journal replaceProgress:progress error:error]) return NO;
  if (HGIPreflightIntegrationFiles(journal,inverse,error)) return YES;
  NSError *refusal = error ? *error : nil;
  progress = [[journal readState:nil][@"progress"] mutableCopy];
  progress[@"fileDirection"] = @"forward";
  [progress removeObjectForKey:@"inverseChanges"];
  for (NSString *key in @[@"inverse-files",@"inverse-fileDirectories",@"inverse-filesPrepared"]) [progress removeObjectForKey:key];
  if (![journal replaceProgress:progress error:error]) return NO;
  if (error) *error = refusal;
  return NO;
}
BOOL HGIApplyAbortIntegrationFiles(HoliGitIntegrationJournal *journal, HoliGitIntegrationFilesObserver observer, NSError **error) {
  NSDictionary *state = [journal readState:error];
  return state && HGIApplyIntegrationFiles(journal,state[@"progress"][@"inverseChanges"],observer,error);
}
NSDictionary *HGIIntegrationFileOwners(NSDictionary *state, NSError **error) {
  NSMutableDictionary *owners = [NSMutableDictionary dictionary];
  for (NSString *prefix in @[@"",@"inverse-"]) {
    NSArray *changes = prefix.length ? state[@"progress"][@"inverseChanges"] : state[@"plan"][@"changes"];
    id files = state[@"progress"][[prefix stringByAppendingString:@"files"]];
    if (files && ![files isKindOfClass:NSDictionary.class]) { HGIFail(error,EINVAL,@"Invalid file ownership"); return nil; }
    for (NSDictionary *change in changes) {
      id w = files[change[@"path"]];
      if (w && ![w isKindOfClass:NSDictionary.class]) { HGIFail(error,EINVAL,@"Invalid file witness"); return nil; }
      for (NSString *key in @[@"oldIdentity",@"scratchIdentity"]) {
        id identity = w[key];
        if (!identity) continue;
        if (!HGIValidIdentity(identity)) { HGIFail(error,EINVAL,@"Invalid file inode"); return nil; }
        NSString *name = [key isEqual:@"oldIdentity"] ? change[@"oldSlot"] : [change[@"newArtifact"] stringByAppendingString:@".publish"];
        owners[name] = identity;
      }
    }
  }
  NSDictionary *dirs = state[@"progress"][@"fileDirectories"];
  if (dirs && ![dirs isKindOfClass:NSDictionary.class]) { HGIFail(error,EINVAL,@"Invalid directory ownership"); return nil; }
  for (id path in dirs) {
    id w = dirs[path];
    if (!HGIPath(path) || ![w isKindOfClass:NSDictionary.class] || (w[@"identity"] && !HGIValidIdentity(w[@"identity"]))) {
      HGIFail(error,EINVAL,@"Invalid directory witness"); return nil;
    }
  }
  NSArray *ordered = [dirs.allKeys sortedArrayUsingComparator:^NSComparisonResult(NSString *a, NSString *b) {
    return a.length > b.length ? NSOrderedAscending : (a.length < b.length ? NSOrderedDescending : [a compare:b]);
  }];
  for (NSUInteger i = 0; i < ordered.count; i++) {
    id w = dirs[ordered[i]];
    if ([w[@"abortCleanupIntent"] boolValue] && HGIValidIdentity(w[@"identity"])) owners[[NSString stringWithFormat:@"abort-directory-%lu",(unsigned long)i]] = w[@"identity"];
  }
  return owners;
}
BOOL HGICleanupAbortedIntegrationFiles(HoliGitIntegrationJournal *journal, NSError **error) {
  if (!HGICleanupIntegrationFiles(journal,error)) return NO;
  NSMutableDictionary *progress = [[journal readState:error][@"progress"] mutableCopy];
  if (!progress) return NO;
  progress[@"fileDirection"] = @"forward";
  if (![journal replaceProgress:progress error:error] || !HGICleanupIntegrationFiles(journal,error)) return NO;
  progress = [[journal readState:error][@"progress"] mutableCopy];
  if (!progress) return NO;
  NSMutableDictionary *dirs = [progress[@"fileDirectories"] mutableCopy];
  NSArray *ordered = [dirs.allKeys sortedArrayUsingComparator:^NSComparisonResult(NSString *a, NSString *b) {
    return a.length > b.length ? NSOrderedAscending : (a.length < b.length ? NSOrderedDescending : [a compare:b]);
  }];
  for (NSUInteger i = 0; i < ordered.count; i++) {
    NSString *path = ordered[i], *retired = [NSString stringWithFormat:@"abort-directory-%lu",(unsigned long)i];
    NSMutableDictionary *w = [dirs[path] mutableCopy];
    if ([w[@"original"] boolValue] || !w[@"identity"]) continue;
    struct stat privateStat;
    BOOL hasPrivate = !fstatat(journal.transactionFD,retired.fileSystemRepresentation,&privateStat,AT_SYMLINK_NOFOLLOW);
    if (hasPrivate && (![w[@"abortCleanupIntent"] boolValue] || !HGIMatches(privateStat,w[@"identity"]) || !S_ISDIR(privateStat.st_mode))) return HGIFail(error,EBUSY,@"Unowned retired directory retained");
    if (!hasPrivate && errno != ENOENT) return NO;
    if (!hasPrivate && ![w[@"removed"] boolValue]) {
      NSString *leaf = nil;
      int parent = HGIParent(journal,path,dirs,NO,&leaf,error);
      if (parent < 0) { if (errno == ENOENT || errno == ENOTDIR) continue; return NO; }
      struct stat st;
      BOOL exists = !fstatat(parent,leaf.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW);
      if (!exists || !S_ISDIR(st.st_mode) || !HGIMatches(st,w[@"identity"])) { close(parent); continue; }
      int fd = openat(parent,leaf.fileSystemRepresentation,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      struct stat held; BOOL empty = fd >= 0 && !fstat(fd,&held) && HGIMatches(held,w[@"identity"]);
      DIR *scan = empty ? fdopendir(fd) : NULL;
      if (scan) {
        while (empty) {
          errno = 0; struct dirent *entry = readdir(scan);
          if (!entry) { if (errno) empty = NO; break; }
          if (strcmp(entry->d_name,".") && strcmp(entry->d_name,"..")) empty = NO;
        }
        closedir(scan);
      } else { if (fd >= 0) close(fd); empty = NO; }
      if (!empty) { close(parent); continue; }
      w[@"abortCleanupIntent"] = @YES; dirs[path] = w; progress[@"fileDirectories"] = dirs;
      if (![journal replaceProgress:progress error:error] || !HGIParentFence(journal,path,parent,dirs,error) ||
          fstatat(parent,leaf.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW) || !HGIMatches(st,w[@"identity"]) ||
          renameatx_np(parent,leaf.fileSystemRepresentation,journal.transactionFD,retired.fileSystemRepresentation,RENAME_EXCL) ||
          fsync(parent) || fsync(journal.transactionFD)) { close(parent); return HGIFail(error,EBUSY,@"Owned directory retirement failed"); }
      close(parent); hasPrivate = YES;
    }
    if (hasPrivate) {
      if (![journal validateFence:error] || fstatat(journal.transactionFD,retired.fileSystemRepresentation,&privateStat,AT_SYMLINK_NOFOLLOW) ||
          !HGIMatches(privateStat,w[@"identity"]) || !S_ISDIR(privateStat.st_mode) ||
          unlinkat(journal.transactionFD,retired.fileSystemRepresentation,AT_REMOVEDIR) || fsync(journal.transactionFD)) return HGIFail(error,EBUSY,@"Retired directory changed or gained content");
      w[@"removed"] = @YES; dirs[path] = w; progress[@"fileDirectories"] = dirs;
      if (![journal replaceProgress:progress error:error]) return NO;
    }
  }
  if (error) *error = nil;
  return YES;
}

BOOL HGIVerifyRetainedIntegrationFiles(HoliGitIntegrationJournal *journal, BOOL capture, NSError **error) {
  NSDictionary *state = [journal readState:error], *a = state[@"plan"][@"authorization"];
  if (!state) return NO;
  NSMutableDictionary *progress = [HGIProgress(journal,error) mutableCopy];
  if (!progress) return NO;
  NSMutableDictionary *dirs = [progress[@"fileDirectories"] mutableCopy] ?: [NSMutableDictionary dictionary];
  NSMutableDictionary *witnesses = [progress[@"retainedFiles"] mutableCopy] ?: [NSMutableDictionary dictionary];
  NSMutableSet *paths = [NSMutableSet set];
  for (NSDictionary *conflict in a[@"conflicts"]) for (NSString *side in @[@"base",@"ours",@"theirs"]) {
    id entry = conflict[side]; if (entry == NSNull.null) continue;
    NSString *conflicted = entry[@"path"];
    BOOL represented = NO;
    for (NSString *path in a[@"oldEntries"]) {
      if ([path isEqual:conflicted] || [path hasPrefix:[conflicted stringByAppendingString:@"/"]] || [conflicted hasPrefix:[path stringByAppendingString:@"/"]]) {
        [paths addObject:path]; represented = YES;
      }
    }
    if (!represented) [paths addObject:conflicted];
  }
  for (NSString *path in paths) {
    NSString *leaf = nil;
    int parent = HGIParent(journal,path,dirs,capture,&leaf,error);
    struct stat st = {0};
    if (!capture && parent >= 0) {
      BOOL exists = !fstatat(parent,leaf.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW);
      int metadataError = errno;
      id owner = witnesses[path];
      if ((exists && (owner == NSNull.null || !HGIMatches(st,owner) || !S_ISREG(st.st_mode) || st.st_nlink != 1)) ||
          (!exists && (metadataError != ENOENT || owner != NSNull.null))) {
        close(parent); return HGIFail(error,EBUSY,@"Conflict working inode changed before content access");
      }
    }
    id current = parent >= 0 ? HGIFileState(parent,leaf,&st,error) : NSNull.null;
    int saved = errno; if (parent >= 0) close(parent);
    if ((parent < 0 && saved != ENOENT && saved != ENOTDIR) || !current) return NO;
    id expected = a[@"oldEntries"][path] ?: NSNull.null;
    if (![current isEqual:expected]) return HGIFail(error,EBUSY,@"Newer conflict working content prevents abort");
    NSMutableDictionary *owned = current == NSNull.null ? nil : [HGIIdentity(st) mutableCopy];
    if (owned) owned[@"permissions"] = @(st.st_mode & 0777);
    id identity = owned ?: NSNull.null;
    if (capture && !witnesses[path]) witnesses[path] = identity;
    else if (![witnesses[path] isEqual:identity]) return HGIFail(error,EBUSY,@"Conflict working inode was replaced");
  }
  if (!capture) return YES;
  NSMutableDictionary *stored = [[journal readState:error][@"progress"] mutableCopy] ?: [NSMutableDictionary dictionary];
  stored[@"retainedFiles"] = witnesses;
  stored[@"fileDirectories"] = dirs;
  return [journal replaceProgress:stored error:error];
}
