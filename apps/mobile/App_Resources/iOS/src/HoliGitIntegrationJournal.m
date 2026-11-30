#import "HoliGitIntegrationJournal.h"
#import "HoliManagedIdentity.h"
#import "HoliGitSafety.h"
#import <CommonCrypto/CommonDigest.h>
#import <errno.h>
#import <dirent.h>
#import <fcntl.h>
#import <stdio.h>
#import <stdlib.h>
#import <string.h>
#import <sys/file.h>
#import <sys/stat.h>
#import <unistd.h>

static const NSUInteger HGIManifestLimit = 8 * 1024 * 1024;
static const NSUInteger HGIArtifactLimit = 16 * 1024 * 1024;
static BOOL HGIFail(NSError **error, int code, NSString *message) {
  if (error)
    *error = [NSError errorWithDomain:@"HoliGitIntegrationJournal"
                                 code:code
                             userInfo:@{NSLocalizedDescriptionKey : message}];
  errno = code;
  return NO;
}
static BOOL HGIString(id s) {
  if (![s isKindOfClass:NSString.class] || ![s length] || [s length] > 4096)
    return NO;
  const char *bytes = [s UTF8String];
  return bytes && strlen(bytes) == [s lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
}
static BOOL HGIUnsignedString(id value) {
  return [value isKindOfClass:NSString.class] && HNGParseUnsigned(value, ULLONG_MAX, NULL);
}
static BOOL HGIUUID(id s) {
  return HGIString(s) && [s length] == 36 && [[NSUUID alloc] initWithUUIDString:s] != nil;
}
static BOOL HGIName(id s) {
  return HGIString(s) && [s length] <= NAME_MAX && ![s isEqual:@"."] && ![s isEqual:@".."] &&
         [s rangeOfCharacterFromSet:
                 [[NSCharacterSet
                     characterSetWithCharactersInString:
                         @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-"]
                     invertedSet]]
                 .location == NSNotFound;
}
static NSDictionary *HGIIdentity(struct stat st) {
  return @{
    @"dev" : @((unsigned long long)st.st_dev),
    @"ino" : @((unsigned long long)st.st_ino),
    @"type" : @((unsigned long long)(st.st_mode & S_IFMT))
  };
}
static BOOL HGIMatches(struct stat st, id w) {
  return [w isKindOfClass:NSDictionary.class] && [w[@"dev"] isKindOfClass:NSNumber.class] &&
         [w[@"ino"] isKindOfClass:NSNumber.class] && [w[@"type"] isKindOfClass:NSNumber.class] &&
         HNGUnsignedMatches(w[@"dev"], (unsigned long long)st.st_dev) &&
         HNGUnsignedMatches(w[@"ino"], st.st_ino) &&
         HNGUnsignedMatches(w[@"type"], st.st_mode & S_IFMT);
}
static BOOL HGISame(struct stat a, struct stat b) { return HGIMatches(a, HGIIdentity(b)); }
static BOOL HGIUnchanged(struct stat a, struct stat b) {
  return HGISame(a, b) && a.st_nlink == 1 && b.st_nlink == 1 && a.st_size == b.st_size &&
         a.st_mode == b.st_mode && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
         a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec &&
         a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
         a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec;
}
static int HGINoFollowPath(NSString *path) {
  if (![path isKindOfClass:NSString.class] || ![path isAbsolutePath]) {
    errno = EINVAL;
    return -1;
  }
  int fd = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (fd < 0)
    return -1;
  for (NSString *part in path.pathComponents) {
    if ([part isEqual:@"/"])
      continue;
    if ([part isEqual:@"."] || [part isEqual:@".."]) {
      close(fd);
      errno = EINVAL;
      return -1;
    }
    int next =
        openat(fd, part.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    int saved = errno;
    close(fd);
    if (next < 0) {
      errno = saved;
      return -1;
    }
    fd = next;
  }
  return fd;
}
// Bootstrap has no manifest yet. Fence each retained level before creating
// the next name; any interruption before ownership is recorded stays ambiguous.
static BOOL HGIBootstrapFence(NSString *root, int rootFD, int gitFD, int baseFD, NSString *name,
                              int txnFD, int leaseFD, NSError **error) {
  int r = HGINoFollowPath(root),
      g = r >= 0 ? openat(r, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  struct stat held, named;
  BOOL ok = r >= 0 && g >= 0 && fstat(rootFD, &held) == 0 && fstat(r, &named) == 0 &&
            HGISame(held, named) && fstat(gitFD, &held) == 0 && fstat(g, &named) == 0 &&
            HGISame(held, named);
  if (ok && baseFD >= 0)
    ok = fstat(baseFD, &held) == 0 &&
         fstatat(g, "holi-integration", &named, AT_SYMLINK_NOFOLLOW) == 0 && HGISame(held, named);
  if (ok && txnFD >= 0)
    ok = fstat(txnFD, &held) == 0 &&
         fstatat(baseFD, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
         HGISame(held, named);
  if (ok && leaseFD >= 0)
    ok = fstat(leaseFD, &held) == 0 && fstatat(txnFD, "lease", &named, AT_SYMLINK_NOFOLLOW) == 0 &&
         HGISame(held, named) && S_ISREG(named.st_mode) && named.st_nlink == 1;
  if (g >= 0)
    close(g);
  if (r >= 0)
    close(r);
  return ok ? YES
            : HGIFail(error, EPERM, @"Bootstrap namespace changed; partial evidence retained");
}
static BOOL HGIWriteAll(int fd, NSData *data) {
  const uint8_t *p = data.bytes;
  NSUInteger left = data.length;
  while (left) {
    ssize_t n = write(fd, p, left);
    if (n < 0 && errno == EINTR)
      continue;
    if (n <= 0)
      return NO;
    p += n;
    left -= (NSUInteger)n;
  }
  return fsync(fd) == 0;
}
static NSString *HGIDigest(NSData *data) {
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  NSMutableString *hex = [NSMutableString string];
  for (NSUInteger i = 0; i < sizeof(digest); i++)
    [hex appendFormat:@"%02x", digest[i]];
  return hex;
}
static BOOL HGIReserved(NSString *name) {
  return [@[ @"manifest.json", @"manifest.tmp", @"lease" ] containsObject:name.lowercaseString] ||
         [name.lowercaseString hasSuffix:@".publish"] || [name hasPrefix:@".journal-"];
}

@interface HoliGitIntegrationJournal ()
@property(nonatomic) int directoryFD;
@property(nonatomic) int parentFD;
@property(nonatomic) int rootFD;
@property(nonatomic) int gitFD;
@property(nonatomic) int baseFD;
@property(nonatomic) int leaseFD;
@property(nonatomic) struct stat rootIdentity;
@property(nonatomic) struct stat gitIdentity;
@property(nonatomic) struct stat baseIdentity;
@property(nonatomic) struct stat directoryIdentity;
@property(nonatomic) struct stat leaseIdentity;
@property(nonatomic) NSString *transactionPath;
@property(nonatomic) NSString *uuid;
@property(nonatomic) NSDictionary *manifest;
@end
@implementation HoliGitIntegrationJournal
- (instancetype)init {
  self = [super init];
  if (self) {
    _directoryFD = -1;
    _parentFD = -1;
    _rootFD = -1;
    _gitFD = -1;
    _baseFD = -1;
    _leaseFD = -1;
  }
  return self;
}
- (int)rootFD {
  return _rootFD;
}
- (int)gitFD {
  return _gitFD;
}
- (int)transactionFD {
  return _directoryFD;
}
- (void)close {
  if (_leaseFD >= 0) {
    flock(_leaseFD, LOCK_UN);
    close(_leaseFD);
    _leaseFD = -1;
  }
  if (_directoryFD >= 0) {
    close(_directoryFD);
    _directoryFD = -1;
  }
  if (_parentFD >= 0) {
    close(_parentFD);
    _parentFD = -1;
  }
  if (_baseFD >= 0) {
    close(_baseFD);
    _baseFD = -1;
  }
  if (_gitFD >= 0) {
    close(_gitFD);
    _gitFD = -1;
  }
  if (_rootFD >= 0) {
    close(_rootFD);
    _rootFD = -1;
  }
}
- (void)dealloc {
  [self close];
}
- (BOOL)validateFence:(NSError **)error {
  struct stat root, git, base, txn, lease, held, named;
  int r = HGINoFollowPath(_manifest[@"root"]),
      g = r >= 0 ? openat(r, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1,
      b = g >= 0 ? openat(g, "holi-integration", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                 : -1;
  BOOL ok = r >= 0 && g >= 0 && b >= 0 && _rootFD >= 0 && _gitFD >= 0 && _baseFD >= 0 &&
            _directoryFD >= 0 && _leaseFD >= 0 && fstat(r, &root) == 0 && fstat(g, &git) == 0 &&
            fstat(b, &base) == 0 && HGISame(root, _rootIdentity) && HGISame(git, _gitIdentity) &&
            HGISame(base, _baseIdentity);
  ok = ok && fstat(_rootFD, &held) == 0 && HGISame(root, held) && fstat(_gitFD, &held) == 0 &&
       HGISame(git, held) && fstat(_baseFD, &held) == 0 && HGISame(base, held) &&
       fstat(_parentFD, &held) == 0 && HGISame(base, held);
  ok = ok && fstat(_directoryFD, &txn) == 0 && HGISame(txn, _directoryIdentity) &&
       fstatat(b, _transactionPath.lastPathComponent.fileSystemRepresentation, &named,
               AT_SYMLINK_NOFOLLOW) == 0 &&
       HGISame(txn, named);
  ok = ok && fstat(_leaseFD, &lease) == 0 && HGISame(lease, _leaseIdentity) &&
       fstatat(_directoryFD, "lease", &named, AT_SYMLINK_NOFOLLOW) == 0 && HGISame(lease, named) &&
       S_ISREG(named.st_mode) && named.st_nlink == 1;
  if (b >= 0)
    close(b);
  if (g >= 0)
    close(g);
  if (r >= 0)
    close(r);
  NSDictionary *identity =
      ok ? [[HoliManagedIdentity new] readIdentityAtRoot:_manifest[@"root"] error:error] : nil;
  ok = ok && [identity[@"nativeId"] isEqual:_manifest[@"nativeId"]] &&
       [identity[@"remote"] isEqual:_manifest[@"remote"]] &&
       [identity[@"branch"] isEqual:_manifest[@"branch"]];
  return ok ? YES : HGIFail(error, EPERM, @"Journal namespace changed; evidence retained");
}
- (BOOL)validManifest:(NSDictionary *)m error:(NSError **)error {
  if (![m isKindOfClass:NSDictionary.class] || ![NSJSONSerialization isValidJSONObject:m])
    return HGIFail(error, EINVAL, @"Journal must contain JSON data");
  if ((m[@"progress"] && ![m[@"progress"] isKindOfClass:NSDictionary.class]) ||
      (m[@"finalized"] && ![m[@"finalized"] isKindOfClass:NSNumber.class]))
    return HGIFail(error, EINVAL, @"Invalid journal phase");
  if (![m isKindOfClass:NSDictionary.class] || ![m[@"version"] isEqual:@1] ||
      !HGIUUID(m[@"uuid"]) || ![m[@"uuid"] isEqual:_uuid] || !HGIString(m[@"root"]) ||
      !HGIString(m[@"remote"]) || !HGIString(m[@"branch"]) || !HGIUnsignedString(m[@"rootDev"]) ||
      !HGIUnsignedString(m[@"rootIno"]) || !HGIUnsignedString(m[@"gitDev"]) ||
      !HGIUnsignedString(m[@"gitIno"]) || !HGIUUID(m[@"nativeId"]) ||
      ![m[@"artifacts"] isKindOfClass:NSArray.class] ||
      ![m[@"artifactProgress"] isKindOfClass:NSDictionary.class] ||
      ![m[@"plan"] isKindOfClass:NSDictionary.class] ||
      ![m[@"owners"] isKindOfClass:NSDictionary.class])
    return HGIFail(error, EINVAL, @"Invalid journal manifest");
  if ([NSJSONSerialization dataWithJSONObject:m[@"plan"] options:0 error:error].length > 32768 ||
      (m[@"progress"] &&
       [NSJSONSerialization dataWithJSONObject:m[@"progress"] options:0 error:error].length >
           4 * 1024 * 1024))
    return HGIFail(error, EFBIG, @"Journal plan or progress exceeds recovery bounds");
  if ([m[@"artifacts"] count] > 1000)
    return HGIFail(error, EFBIG, @"Artifact count exceeds recovery budget");
  NSMutableSet *names = [NSMutableSet set];
  for (id record in m[@"artifacts"]) {
    if (![record isKindOfClass:NSDictionary.class] || !HGIName(record[@"name"]) ||
        HGIReserved(record[@"name"]) || !HGIUnsignedString(record[@"dev"]) ||
        !HGIUnsignedString(record[@"ino"]) || ![record[@"size"] isKindOfClass:NSNumber.class] ||
        !HNGParseUnsigned(record[@"size"], HGIArtifactLimit, NULL) ||
        ![record[@"sha256"] isKindOfClass:NSString.class] || [record[@"sha256"] length] != 64 ||
        [names containsObject:[record[@"name"] lowercaseString]])
      return HGIFail(error, EINVAL, @"Invalid artifact ownership");
    [names addObject:[record[@"name"] lowercaseString]];
    if (![@[ @"writing", @"ready", @"cleanup", @"cleaned" ]
            containsObject:m[@"artifactProgress"][record[@"name"]]])
      return HGIFail(error, EINVAL, @"Invalid artifact phase");
  }
  if (![m[@"artifactCleanup"] isKindOfClass:NSDictionary.class])
    return HGIFail(error, EINVAL, @"Invalid artifact cleanup witnesses");
  for (id value in [m[@"artifactCleanup"] allValues])
    if (![value isKindOfClass:NSNumber.class])
      return HGIFail(error, EINVAL, @"Invalid artifact cleanup phase");
  NSDictionary *owners = m[@"owners"];
  for (NSString *key in @[ @"base", @"transaction", @"lease", @"manifestA", @"manifestB" ]) {
    id identity = owners[key];
    if (![identity isKindOfClass:NSDictionary.class] ||
        ![identity[@"dev"] isKindOfClass:NSNumber.class] ||
        ![identity[@"ino"] isKindOfClass:NSNumber.class] ||
        ![identity[@"type"] isKindOfClass:NSNumber.class] ||
        !HNGParseUnsigned(identity[@"dev"], ULLONG_MAX, NULL) ||
        !HNGParseUnsigned(identity[@"ino"], ULLONG_MAX, NULL) ||
        !HNGParseUnsigned(identity[@"type"], S_IFMT, NULL))
      return HGIFail(error, EINVAL, @"Missing immutable journal owner");
  }
  return YES;
}
- (BOOL)loadManifest:(NSError **)error {
  int fd = openat(_directoryFD, "manifest.json", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat a, b, named;
  if (fd < 0)
    return HGIFail(error, errno, @"Manifest unavailable; partial bootstrap retained");
  BOOL ok = fstat(fd, &a) == 0 && S_ISREG(a.st_mode) && a.st_nlink == 1 && a.st_size >= 2 &&
            a.st_size <= HGIManifestLimit;
  NSMutableData *data = [NSMutableData data];
  uint8_t buf[4096];
  while (ok) {
    ssize_t n = read(fd, buf, sizeof(buf));
    if (n < 0 && errno == EINTR)
      continue;
    if (n < 0) {
      ok = NO;
      break;
    }
    if (!n)
      break;
    if (data.length + (NSUInteger)n > HGIManifestLimit) {
      ok = NO;
      break;
    }
    [data appendBytes:buf length:(NSUInteger)n];
  }
  ok = ok && fstat(fd, &b) == 0 && HGIUnchanged(a, b) && data.length == (NSUInteger)b.st_size &&
       a.st_size == b.st_size &&
       fstatat(_directoryFD, "manifest.json", &named, AT_SYMLINK_NOFOLLOW) == 0 &&
       HGISame(b, named) && named.st_nlink == 1;
  close(fd);
  NSDictionary *m = ok ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
  if (![self validManifest:m error:error])
    return NO;
  NSDictionary *owners = m[@"owners"];
  if (!HGIMatches(a, owners[@"manifestA"]) && !HGIMatches(a, owners[@"manifestB"]))
    return HGIFail(error, EPERM, @"Manifest inode is not owned");
  struct stat inactive;
  id inactiveOwner =
      HGIMatches(a, owners[@"manifestA"]) ? owners[@"manifestB"] : owners[@"manifestA"];
  if (fstatat(_directoryFD, "manifest.tmp", &inactive, AT_SYMLINK_NOFOLLOW) ||
      !S_ISREG(inactive.st_mode) || inactive.st_nlink != 1 ||
      !HGIMatches(inactive, inactiveOwner) || HGISame(a, inactive))
    return HGIFail(error, EPERM, @"Inactive manifest owner changed; retained");
  // Once opened, every immutable field must remain identical on every reload.
  if (_manifest)
    for (NSString *key in @[
           @"version", @"uuid", @"root", @"rootDev", @"rootIno", @"gitDev", @"gitIno", @"nativeId",
           @"remote", @"branch", @"plan", @"owners", @"artifacts"
         ])
      if (![_manifest[key] isEqual:m[key]])
        return HGIFail(error, EPERM, @"Immutable journal identity changed");
  _manifest = m;
  return YES;
}
- (instancetype)initPath:(NSString *)path error:(NSError **)error {
  if (!HGIString(path) || ![path isAbsolutePath] || [path.pathComponents containsObject:@".."] ||
      [path.pathComponents containsObject:@"."]) {
    HGIFail(error, EINVAL, @"Invalid transaction path");
    return nil;
  }
  self = [self init];
  if (!self)
    return nil;
  _transactionPath = [path copy];
  _uuid = [path.lastPathComponent hasPrefix:@"txn-"] ? [path.lastPathComponent substringFromIndex:4]
                                                     : @"";
  _parentFD = HGINoFollowPath(path.stringByDeletingLastPathComponent);
  _directoryFD = HGINoFollowPath(path);
  struct stat named;
  if (_parentFD < 0 || _directoryFD < 0 || fstat(_directoryFD, &_directoryIdentity) ||
      fstatat(_parentFD, path.lastPathComponent.fileSystemRepresentation, &named,
              AT_SYMLINK_NOFOLLOW) ||
      !HGISame(named, _directoryIdentity)) {
    [self close];
    HGIFail(error, EPERM, @"Invalid transaction directory");
    return nil;
  }
  _leaseFD = openat(_directoryFD, "lease", O_RDWR | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (_leaseFD < 0 || fstat(_leaseFD, &_leaseIdentity) || !S_ISREG(_leaseIdentity.st_mode) ||
      _leaseIdentity.st_nlink != 1 || flock(_leaseFD, LOCK_EX | LOCK_NB)) {
    [self close];
    HGIFail(error, EBUSY, @"Journal lease unavailable");
    return nil;
  }
  if (![self loadManifest:error]) {
    [self close];
    return nil;
  }
  NSString *root = _manifest[@"root"],
           *expected = [[[root stringByAppendingPathComponent:@".git"]
               stringByAppendingPathComponent:@"holi-integration"]
               stringByAppendingPathComponent:[@"txn-" stringByAppendingString:_uuid]];
  _rootFD = HGINoFollowPath(root);
  _gitFD =
      _rootFD >= 0 ? openat(_rootFD, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  _baseFD = _gitFD >= 0 ? openat(_gitFD, "holi-integration",
                                 O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                        : -1;
  NSDictionary *o = _manifest[@"owners"];
  BOOL bound = [expected isEqual:path] && _rootFD >= 0 && _gitFD >= 0 && _baseFD >= 0 &&
               fstat(_rootFD, &_rootIdentity) == 0 && fstat(_gitFD, &_gitIdentity) == 0 &&
               fstat(_baseFD, &_baseIdentity) == 0 &&
               HNGUnsignedMatches(_manifest[@"rootDev"], (unsigned long long)_rootIdentity.st_dev) &&
               HNGUnsignedMatches(_manifest[@"rootIno"], (unsigned long long)_rootIdentity.st_ino) &&
               HNGUnsignedMatches(_manifest[@"gitDev"], (unsigned long long)_gitIdentity.st_dev) &&
               HNGUnsignedMatches(_manifest[@"gitIno"], (unsigned long long)_gitIdentity.st_ino) &&
               HGIMatches(_baseIdentity, o[@"base"]) &&
               HGIMatches(_directoryIdentity, o[@"transaction"]) &&
               HGIMatches(_leaseIdentity, o[@"lease"]);
  NSDictionary *identity =
      bound ? [[HoliManagedIdentity new] readIdentityAtRoot:root error:error] : nil;
  bound = bound && [identity[@"remote"] isEqual:_manifest[@"remote"]] &&
          [identity[@"branch"] isEqual:_manifest[@"branch"]] &&
          [identity[@"nativeId"] isEqual:_manifest[@"nativeId"]];
  if (!bound || ![self validateFence:error]) {
    [self close];
    HGIFail(error, EPERM, @"Managed checkout or journal owner changed");
    return nil;
  }
  return self;
}
- (instancetype)createAtRoot:(NSString *)root
                      remote:(NSString *)remote
                      branch:(NSString *)branch
                    nativeId:(NSString *)nativeId
                        plan:(NSData *)plan
                       error:(NSError **)error {
  char resolved[PATH_MAX];
  if (!HGIString(root) || !realpath(root.fileSystemRepresentation, resolved) ||
      !HGIString(remote) || !HGIString(branch) || !HGIUUID(nativeId) ||
      ![plan isKindOfClass:NSData.class] || plan.length > 32768) {
    HGIFail(error, EINVAL, @"Invalid integration identity or plan");
    return nil;
  }
  NSDictionary *p = [NSJSONSerialization JSONObjectWithData:plan options:0 error:error];
  if (![p isKindOfClass:NSDictionary.class]) {
    HGIFail(error, EINVAL, @"Plan must be a bounded JSON object");
    return nil;
  }
  NSString *r = [NSString stringWithUTF8String:resolved];
  NSDictionary *identity = [[HoliManagedIdentity new] readIdentityAtRoot:r error:error];
  if (![identity[@"remote"] isEqual:remote] || ![identity[@"branch"] isEqual:branch] ||
      ![identity[@"nativeId"] isEqual:nativeId]) {
    HGIFail(error, EPERM, @"Managed checkout identity mismatch");
    return nil;
  }
  int rfd = HGINoFollowPath(r),
      gfd = rfd >= 0 ? openat(rfd, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  struct stat rs, gs, bs, ds, ls, ma, mb;
  if (rfd < 0 || gfd < 0 || fstat(rfd, &rs) || fstat(gfd, &gs)) {
    if (rfd >= 0)
      close(rfd);
    if (gfd >= 0)
      close(gfd);
    HGIFail(error, EPERM, @"Invalid root or git directory");
    return nil;
  }
  if (!HGIBootstrapFence(r, rfd, gfd, -1, nil, -1, -1, error)) {
    close(rfd);
    close(gfd);
    return nil;
  }
  BOOL made = mkdirat(gfd, "holi-integration", 0700) == 0;
  int saved = errno;
  if ((!made && saved != EEXIST) || (made && fsync(gfd))) {
    close(rfd);
    close(gfd);
    HGIFail(error, saved, @"Cannot persist journal base");
    return nil;
  }
  int bfd = openat(gfd, "holi-integration", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (bfd < 0 || fstat(bfd, &bs)) {
    if (bfd >= 0)
      close(bfd);
    close(rfd);
    close(gfd);
    HGIFail(error, EPERM, @"Unsafe journal base");
    return nil;
  }
  NSString *uuid = NSUUID.UUID.UUIDString.lowercaseString,
           *name = [@"txn-" stringByAppendingString:uuid],
           *path = [[[r stringByAppendingPathComponent:@".git"]
               stringByAppendingPathComponent:@"holi-integration"]
               stringByAppendingPathComponent:name];
  int d = -1, l = -1, a = -1, b = -1;
  BOOL ok = HGIBootstrapFence(r, rfd, gfd, bfd, nil, -1, -1, error) &&
            mkdirat(bfd, name.fileSystemRepresentation, 0700) == 0 && fsync(bfd) == 0;
  if (ok) {
    d = openat(bfd, name.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    ok = d >= 0 && fstat(d, &ds) == 0;
  }
  if (ok)
    ok = HGIBootstrapFence(r, rfd, gfd, bfd, name, d, -1, error);
  if (ok) {
    l = openat(d, "lease", O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    ok = l >= 0 && fstat(l, &ls) == 0 && flock(l, LOCK_EX | LOCK_NB) == 0 && fsync(l) == 0;
  }
  // Two preclaimed manifest inodes rotate atomically. A partial inactive write
  // is reconstructible; no unrecorded random temporary files accumulate.
  if (ok)
    ok = HGIBootstrapFence(r, rfd, gfd, bfd, name, d, l, error);
  if (ok) {
    a = openat(d, "manifest.json", O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    b = HGIBootstrapFence(r, rfd, gfd, bfd, name, d, l, error)
            ? openat(d, "manifest.tmp", O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600)
            : -1;
    ok = a >= 0 && b >= 0 && fstat(a, &ma) == 0 && fstat(b, &mb) == 0 && fsync(b) == 0;
  }
  NSMutableDictionary *m = nil;
  if (ok) {
    m = [@{
      @"version" : @1,
      @"uuid" : uuid,
      @"root" : r,
      @"rootDev" : [NSString stringWithFormat:@"%llu", (unsigned long long)rs.st_dev],
      @"rootIno" : [NSString stringWithFormat:@"%llu", (unsigned long long)rs.st_ino],
      @"gitDev" : [NSString stringWithFormat:@"%llu", (unsigned long long)gs.st_dev],
      @"gitIno" : [NSString stringWithFormat:@"%llu", (unsigned long long)gs.st_ino],
      @"nativeId" : nativeId,
      @"remote" : remote,
      @"branch" : branch,
      @"plan" : p,
      @"artifacts" : @[],
      @"artifactProgress" : @{},
      @"artifactCleanup" : @{},
      @"owners" : @{
        @"base" : HGIIdentity(bs),
        @"transaction" : HGIIdentity(ds),
        @"lease" : HGIIdentity(ls),
        @"manifestA" : HGIIdentity(ma),
        @"manifestB" : HGIIdentity(mb)
      }
    } mutableCopy];
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:m
                                                    options:NSJSONWritingSortedKeys
                                                      error:error];
    struct stat namedA, namedB;
    ok = bytes && bytes.length <= HGIManifestLimit &&
         HGIBootstrapFence(r, rfd, gfd, bfd, name, d, l, error) &&
         fstatat(d, "manifest.json", &namedA, AT_SYMLINK_NOFOLLOW) == 0 &&
         fstatat(d, "manifest.tmp", &namedB, AT_SYMLINK_NOFOLLOW) == 0 &&
         HGIUnchanged(ma, namedA) && HGIUnchanged(mb, namedB) && HGIWriteAll(a, bytes) &&
         fsync(d) == 0 && fsync(bfd) == 0;
  }
  if (a >= 0)
    close(a);
  if (b >= 0)
    close(b);
  if (l >= 0)
    close(l);
  if (d >= 0)
    close(d);
  close(bfd);
  close(gfd);
  close(rfd);
  if (!ok) {
    HGIFail(error, errno ?: EIO, @"Partial transaction bootstrap retained, not adopted");
    return nil;
  }
  return [self initPath:path error:error];
}
- (instancetype)openAtPath:(NSString *)path error:(NSError **)error {
  return [self initPath:path error:error];
}
- (NSDictionary *)readState:(NSError **)error {
  return [self validateFence:error] && [self loadManifest:error] ? _manifest : nil;
}
- (BOOL)publish:(NSDictionary *)manifest error:(NSError **)error {
  if (![self validateFence:error] || ![self loadManifest:error] ||
      ![self validManifest:manifest error:error])
    return NO;
  NSData *bytes = [NSJSONSerialization dataWithJSONObject:manifest
                                                  options:NSJSONWritingSortedKeys
                                                    error:error];
  if (!bytes || bytes.length > HGIManifestLimit)
    return HGIFail(error, EFBIG, @"Journal state exceeds recovery bound");
  struct stat active, st, named;
  NSDictionary *owners = _manifest[@"owners"];
  if (fstatat(_directoryFD, "manifest.json", &active, AT_SYMLINK_NOFOLLOW) ||
      !S_ISREG(active.st_mode) || active.st_nlink != 1 ||
      (!HGIMatches(active, owners[@"manifestA"]) && !HGIMatches(active, owners[@"manifestB"])))
    return HGIFail(error, EPERM, @"Manifest changed before publication");
  id expected =
      HGIMatches(active, owners[@"manifestA"]) ? owners[@"manifestB"] : owners[@"manifestA"];
  int fd = openat(_directoryFD, "manifest.tmp", O_WRONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
      !HGIMatches(st, expected)) {
    if (fd >= 0)
      close(fd);
    return HGIFail(error, EPERM, @"Inactive manifest is missing, replaced or linked; retained");
  }
  BOOL ok = [self validateFence:error] &&
            fstatat(_directoryFD, "manifest.tmp", &named, AT_SYMLINK_NOFOLLOW) == 0 &&
            HGISame(st, named) && named.st_nlink == 1 && ftruncate(fd, 0) == 0 &&
            HGIWriteAll(fd, bytes);
  close(fd);
  if (!ok)
    return HGIFail(error, errno ?: EIO,
                   @"Inactive manifest write incomplete; active state retained");
  if (![self validateFence:error] ||
      fstatat(_directoryFD, "manifest.tmp", &named, AT_SYMLINK_NOFOLLOW) || !HGISame(st, named) ||
      named.st_nlink != 1 || fstatat(_directoryFD, "manifest.json", &named, AT_SYMLINK_NOFOLLOW) ||
      !HGIUnchanged(active, named))
    return HGIFail(error, EPERM, @"Manifest publication names changed");
  if (renameatx_np(_directoryFD, "manifest.tmp", _directoryFD, "manifest.json", RENAME_SWAP) ||
      fsync(_directoryFD))
    return HGIFail(error, errno,
                   @"Manifest swap is not durable; reopen to determine committed state");
  _manifest = [manifest copy];
  return YES;
}
- (BOOL)replaceState:(NSDictionary *)state error:(NSError **)error {
  if (![self readState:error] || ![state isKindOfClass:NSDictionary.class])
    return NO;
  for (NSString *key in @[
         @"uuid", @"version", @"root", @"rootDev", @"rootIno", @"gitDev", @"gitIno", @"nativeId",
         @"remote", @"branch", @"plan", @"owners", @"artifacts", @"artifactProgress",
         @"artifactCleanup", @"finalized"
       ]) {
    id old = _manifest[key], value = state[key];
    if (old != value && ![old isEqual:value])
      return HGIFail(error, EINVAL, @"State ownership mismatch");
  }
  return [self publish:state error:error];
}
- (BOOL)replaceProgress:(NSDictionary *)progress error:(NSError **)error {
  if (![progress isKindOfClass:NSDictionary.class] ||
      ![NSJSONSerialization isValidJSONObject:progress] || ![self readState:error])
    return HGIFail(error, EINVAL, @"Progress must be a dictionary on an owned journal");
  NSData *bytes = [NSJSONSerialization dataWithJSONObject:progress options:0 error:error];
  if (!bytes || bytes.length > 4 * 1024 * 1024)
    return HGIFail(error, EFBIG, @"Progress exceeds the reserved recovery budget");
  NSMutableDictionary *state = [_manifest mutableCopy];
  state[@"progress"] = [progress copy];
  return [self publish:state error:error];
}
- (NSDictionary *)artifactRecord:(NSString *)name {
  for (NSDictionary *record in _manifest[@"artifacts"])
    if ([record[@"name"] isEqual:name])
      return record;
  return nil;
}
- (BOOL)setArtifactPhase:(NSString *)phase name:(NSString *)name error:(NSError **)error {
  NSMutableDictionary *m = [_manifest mutableCopy], *phases = [m[@"artifactProgress"] mutableCopy];
  phases[name] = phase;
  m[@"artifactProgress"] = phases;
  return [self publish:m error:error];
}
- (BOOL)writeArtifact:(NSData *)data named:(NSString *)name error:(NSError **)error {
  if (![self readState:error])
    return NO;
  if (!HGIName(name) || HGIReserved(name) || ![data isKindOfClass:NSData.class] ||
      data.length > HGIArtifactLimit || [_manifest[@"finalized"] boolValue])
    return HGIFail(error, EINVAL, @"Invalid artifact or finalized journal");
  NSDictionary *record = [self artifactRecord:name];
  NSString *digest = HGIDigest(data), *phase = _manifest[@"artifactProgress"][name];
  if (record) {
    if (![record[@"sha256"] isEqual:digest] ||
        !HNGUnsignedMatches(record[@"size"], data.length))
      return HGIFail(error, EPERM, @"Immutable artifact image cannot change");
    if ([phase isEqual:@"ready"])
      return [self readArtifactNamed:name error:error] != nil;
    if (![phase isEqual:@"writing"])
      return HGIFail(error, EPERM, @"Cleaned artifact cannot be recreated");
  } else {
    if ([_manifest[@"artifacts"] count] >= 1000)
      return HGIFail(error, EFBIG, @"Artifact budget exhausted");
    for (NSDictionary *other in _manifest[@"artifacts"])
      if ([other[@"name"] caseInsensitiveCompare:name] == NSOrderedSame)
        return HGIFail(error, EINVAL, @"Aliased artifact name");
    // Check the manifest's maximum record size before reserving even scratch.
    if ([NSJSONSerialization dataWithJSONObject:_manifest options:0 error:error].length + 1024 >
        HGIManifestLimit)
      return HGIFail(error, EFBIG, @"Artifact record exceeds journal budget");
  }
  if (![self validateFence:error])
    return NO;
  int fd = openat(
      _directoryFD, name.fileSystemRepresentation,
      O_WRONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC | (record ? 0 : (O_CREAT | O_EXCL)), 0600);
  struct stat st, named;
  if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
      (record &&
       (!HNGUnsignedMatches(record[@"dev"], (unsigned long long)st.st_dev) || !HNGUnsignedMatches(record[@"ino"], (unsigned long long)st.st_ino)))) {
    if (fd >= 0)
      close(fd);
    return HGIFail(error, EPERM, @"Unclaimed, replaced or linked artifact retained");
  }
  if (!record) {
    record = @{
      @"name" : name,
      @"dev" : [NSString stringWithFormat:@"%llu", (unsigned long long)st.st_dev],
      @"ino" : [NSString stringWithFormat:@"%llu", (unsigned long long)st.st_ino],
      @"size" : @(data.length),
      @"sha256" : digest
    };
    NSMutableDictionary *m = [_manifest mutableCopy],
                        *phases = [m[@"artifactProgress"] mutableCopy];
    m[@"artifacts"] = [m[@"artifacts"] arrayByAddingObject:record];
    phases[name] = @"writing";
    m[@"artifactProgress"] = phases;
    if (fsync(_directoryFD) || ![self publish:m error:error]) {
      close(fd);
      return NO;
    }
  }
  if (_checkpoint)
    _checkpoint(@"artifact-writing", [[@"holi-integration" stringByAppendingPathComponent:_transactionPath.lastPathComponent] stringByAppendingPathComponent:name]);
  BOOL ok =
      [self validateFence:error] &&
      fstatat(_directoryFD, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
      HGISame(st, named) && named.st_nlink == 1 && ftruncate(fd, 0) == 0 && HGIWriteAll(fd, data);
  close(fd);
  if (!ok)
    return HGIFail(error, errno ?: EIO, @"Owned artifact write incomplete; retry the same image");
  if (![self validateFence:error] ||
      fstatat(_directoryFD, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) ||
      !HGISame(st, named) || named.st_nlink != 1)
    return HGIFail(error, EPERM, @"Artifact changed before readiness");
  if (![self readRecordedArtifact:record error:error])
    return NO;
  if (![self setArtifactPhase:@"ready" name:name error:error]) return NO;
  if (_checkpoint)
    _checkpoint(@"artifact-ready", [[@"holi-integration" stringByAppendingPathComponent:_transactionPath.lastPathComponent] stringByAppendingPathComponent:name]);
  return YES;
}
- (NSData *)readArtifactNamed:(NSString *)name error:(NSError **)error {
  if (![self readState:error])
    return nil;
  NSDictionary *record = HGIName(name) ? [self artifactRecord:name] : nil;
  if (!record || ![_manifest[@"artifactProgress"][name] isEqual:@"ready"]) {
    HGIFail(error, ENOENT, @"Artifact is not ready");
    return nil;
  }
  return [self readRecordedArtifact:record error:error];
}
- (NSData *)readRecordedArtifact:(NSDictionary *)record error:(NSError **)error {
  if (![self validateFence:error])
    return nil;
  NSString *name = record[@"name"];
  int fd = openat(_directoryFD, name.fileSystemRepresentation,
                  O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat before, after, named;
  if (fd < 0 || fstat(fd, &before) || !S_ISREG(before.st_mode) || before.st_nlink != 1 ||
      !HNGUnsignedMatches(record[@"dev"], (unsigned long long)before.st_dev) ||
      !HNGUnsignedMatches(record[@"ino"], (unsigned long long)before.st_ino) ||
      before.st_size < 0 || !HNGUnsignedMatches(record[@"size"], (unsigned long long)before.st_size)) {
    if (fd >= 0)
      close(fd);
    HGIFail(error, EPERM, @"Artifact ownership changed");
    return nil;
  }
  NSMutableData *data = [NSMutableData data];
  uint8_t buf[65536];
  BOOL ok = YES;
  while (ok) {
    ssize_t n = read(fd, buf, sizeof(buf));
    if (n < 0 && errno == EINTR)
      continue;
    if (n < 0) {
      ok = NO;
      break;
    }
    if (!n)
      break;
    if (data.length + (NSUInteger)n > HGIArtifactLimit) {
      ok = NO;
      break;
    }
    [data appendBytes:buf length:(NSUInteger)n];
  }
  ok = ok && fstat(fd, &after) == 0 && HGIUnchanged(before, after) &&
       data.length == (NSUInteger)before.st_size &&
       fstatat(_directoryFD, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
       HGISame(after, named) && named.st_nlink == 1;
  close(fd);
  if (!ok || ![HGIDigest(data) isEqual:record[@"sha256"]]) {
    HGIFail(error, EPERM, @"Artifact content changed");
    return nil;
  }
  return data;
}
- (BOOL)cleanupRecordedArtifacts:(NSError **)error {
  if (![self readState:error])
    return NO;
  // Keep immutable owner records after unlink. Only the per-artifact phase
  // advances, so an absent entry is authorized by that entry's durable intent.
  NSArray *records = [_manifest[@"artifacts"] copy];
  for (NSDictionary *record in records) {
    NSString *name = record[@"name"], *phase = _manifest[@"artifactProgress"][name];
    struct stat st;
    BOOL exists =
        fstatat(_directoryFD, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) == 0;
    if ([phase isEqual:@"cleaned"]) {
      if (exists || errno != ENOENT)
        return HGIFail(error, EPERM, @"Cleaned artifact reappeared; retained");
      continue;
    }
    if (exists) {
      if (!S_ISREG(st.st_mode) || st.st_nlink != 1 || !HNGUnsignedMatches(record[@"dev"], (unsigned long long)st.st_dev) ||
          !HNGUnsignedMatches(record[@"ino"], (unsigned long long)st.st_ino))
        return HGIFail(error, EPERM, @"Unknown or linked artifact retained during cleanup");
      if (![phase isEqual:@"cleanup"]) {
        NSMutableDictionary *m = [_manifest mutableCopy],
                            *phases = [m[@"artifactProgress"] mutableCopy],
                            *cleanup = [m[@"artifactCleanup"] mutableCopy];
        cleanup[name] = @([phase isEqual:@"ready"]);
        phases[name] = @"cleanup";
        m[@"artifactProgress"] = phases;
        m[@"artifactCleanup"] = cleanup;
        if (![self publish:m error:error])
          return NO;
      }
      struct stat verified;
      if (fstatat(_directoryFD, name.fileSystemRepresentation, &verified, AT_SYMLINK_NOFOLLOW))
        return HGIFail(error, errno, @"Cannot verify artifact cleanup snapshot");
      if ([_manifest[@"artifactCleanup"][name] boolValue] && ![self readRecordedArtifact:record
                                                                                   error:error])
        return NO;
      if (![self validateFence:error] ||
          fstatat(_directoryFD, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) ||
          !S_ISREG(st.st_mode) || st.st_nlink != 1 || !HNGUnsignedMatches(record[@"dev"], (unsigned long long)st.st_dev) ||
          !HNGUnsignedMatches(record[@"ino"], (unsigned long long)st.st_ino) || !HGIUnchanged(verified, st))
        return HGIFail(error, EPERM, @"Artifact changed at cleanup unlink");
      if (unlinkat(_directoryFD, name.fileSystemRepresentation, 0) || fsync(_directoryFD))
        return HGIFail(error, errno, @"Artifact cleanup not durable");
      if (_checkpoint)
        _checkpoint(@"artifact-cleaned", [[@"holi-integration" stringByAppendingPathComponent:_transactionPath.lastPathComponent] stringByAppendingPathComponent:name]);
    } else if (errno != ENOENT || ![phase isEqual:@"cleanup"])
      return HGIFail(error, EPERM, @"Artifact missing without its cleanup intent");
    if (![self setArtifactPhase:@"cleaned" name:name error:error])
      return NO;
  }
  return [self validateFence:error];
}
+ (BOOL)hasFinalizedOwnershipInDirectory:(int)directoryFD
                                  base:(int)baseFD
                              manifest:(NSDictionary *)manifest
                                 error:(NSError **)error {
  // Reuse the manifest reader's private schema and rotating-slot checks without
  // opening the mutable adapter or acquiring its lease. Only metadata is read.
  HoliGitIntegrationJournal *reader = [HoliGitIntegrationJournal new];
  reader.uuid = manifest[@"uuid"];
  reader.directoryFD = dup(directoryFD);
  if (reader.directoryFD < 0 || ![reader loadManifest:error] ||
      ![reader.manifest isEqual:manifest] || ![manifest[@"finalized"] boolValue])
    return HGIFail(error, EPERM, @"Finalized ownership evidence is unavailable or changed");
  NSDictionary *owners = manifest[@"owners"];
  struct stat base, transaction, named, lease;
  if (fstat(baseFD, &base) || !HGIMatches(base, owners[@"base"]) ||
      fstat(directoryFD, &transaction) || !HGIMatches(transaction, owners[@"transaction"]) ||
      fstatat(baseFD, [[@"txn-" stringByAppendingString:manifest[@"uuid"]] fileSystemRepresentation],
              &named, AT_SYMLINK_NOFOLLOW) || !HGISame(transaction, named) ||
      fstatat(directoryFD, "lease", &lease, AT_SYMLINK_NOFOLLOW) ||
      !S_ISREG(lease.st_mode) || lease.st_nlink != 1 || !HGIMatches(lease, owners[@"lease"]))
    return HGIFail(error, EPERM, @"Finalized journal namespace was replaced; retained");
  for (NSDictionary *record in manifest[@"artifacts"]) {
    NSString *name = record[@"name"];
    struct stat artifact;
    if (![manifest[@"artifactProgress"][name] isEqual:@"cleaned"] ||
        ![manifest[@"artifactCleanup"][name] isKindOfClass:NSNumber.class] ||
        fstatat(directoryFD, name.fileSystemRepresentation, &artifact, AT_SYMLINK_NOFOLLOW) == 0 ||
        errno != ENOENT)
      return HGIFail(error, EPERM, @"Recorded artifact is not cleaned and absent; retained");
  }
  // openat, not dup: a directory stream must not share another caller's offset.
  int scan = openat(directoryFD, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  DIR *contents = scan >= 0 ? fdopendir(scan) : NULL;
  if (!contents) {
    if (scan >= 0) close(scan);
    return HGIFail(error, errno, @"Cannot inspect finalized journal entries");
  }
  BOOL ok = YES;
  while (YES) {
    errno = 0;
    struct dirent *entry = readdir(contents);
    if (!entry) { if (errno) ok = NO; break; }
    NSString *name = [NSString stringWithUTF8String:entry->d_name];
    if (!name || ![@[@".", @"..", @"manifest.json", @"manifest.tmp", @"lease"] containsObject:name]) {
      ok = NO;
      break;
    }
  }
  closedir(contents);
  // Re-fence both manifest names and the namespace after scanning. Changes
  // during enumeration cannot turn a partial directory view into an all-clear.
  struct stat finalTransaction, finalLease, finalBase;
  ok = ok && [reader loadManifest:error] && [reader.manifest isEqual:manifest] &&
       fstat(directoryFD, &finalTransaction) == 0 && HGISame(transaction, finalTransaction) &&
       transaction.st_mtimespec.tv_sec == finalTransaction.st_mtimespec.tv_sec &&
       transaction.st_mtimespec.tv_nsec == finalTransaction.st_mtimespec.tv_nsec &&
       transaction.st_ctimespec.tv_sec == finalTransaction.st_ctimespec.tv_sec &&
       transaction.st_ctimespec.tv_nsec == finalTransaction.st_ctimespec.tv_nsec &&
       fstat(baseFD, &finalBase) == 0 && HGISame(base, finalBase) &&
       fstatat(baseFD, [[@"txn-" stringByAppendingString:manifest[@"uuid"]] fileSystemRepresentation],
               &named, AT_SYMLINK_NOFOLLOW) == 0 && HGISame(finalTransaction, named) &&
       fstatat(directoryFD, "lease", &finalLease, AT_SYMLINK_NOFOLLOW) == 0 &&
       HGIUnchanged(lease, finalLease);
  return ok ? YES : HGIFail(error, EPERM, @"Unknown or changed finalized remnants retained");
}
- (BOOL)finalizeCompleted:(NSError **)error {
  if (![self readState:error])
    return NO;
  if (![_manifest[@"finalized"] boolValue]) {
    NSMutableDictionary *done = [_manifest mutableCopy];
    done[@"finalized"] = @YES;
    if (![self publish:done error:error])
      return NO;
  }
  // Retain the two bounded manifest slots and lease as completion evidence.
  // Repeated finalization can resume after every artifact unlink or phase write.
  return [self cleanupRecordedArtifacts:error] &&
         [HoliGitIntegrationJournal hasFinalizedOwnershipInDirectory:_directoryFD
                                                              base:_baseFD
                                                          manifest:_manifest
                                                             error:error] &&
         [self validateFence:error];
}
@end
