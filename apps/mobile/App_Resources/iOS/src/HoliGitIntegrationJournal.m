#import "HoliGitCommitInternal.h"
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
static NSString *HGIBaseName(BOOL commit) { return commit ? @"holi-commit" : @"holi-integration"; }
static NSString *HGIProofName(BOOL commit) { return commit ? @"holi-commit-reclaim.json" : @"holi-integration-reclaim.json"; }
BOOL HGIIsPrivateJournalName(NSString *name) {
  NSString *folded = name.lowercaseString;
  return [folded isEqual:HGIBaseName(NO)] || [folded isEqual:HGIBaseName(YES)] ||
         [folded isEqual:HGIProofName(NO)] || [folded isEqual:HGIProofName(YES)];
}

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
static BOOL HGIOwnersEqual(NSDictionary *a, NSDictionary *b) {
  return HNGUnsignedMatches(a[@"dev"], [b[@"dev"] unsignedLongLongValue]) &&
         HNGUnsignedMatches(a[@"ino"], [b[@"ino"] unsignedLongLongValue]) &&
         HNGUnsignedMatches(a[@"type"], [b[@"type"] unsignedLongLongValue]);
}
static BOOL HGISame(struct stat a, struct stat b) { return HGIMatches(a, HGIIdentity(b)); }
static BOOL HGIUnchanged(struct stat a, struct stat b) {
  return HGISame(a, b) && a.st_nlink == 1 && b.st_nlink == 1 && a.st_size == b.st_size &&
         a.st_mode == b.st_mode && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
         a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec &&
         a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
         a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec;
}
static BOOL HGIMatchesTime(struct timespec time, NSDictionary *witness, NSString *seconds, NSString *nanos) {
  return HNGUnsignedMatches(witness[seconds], time.tv_sec) && HNGUnsignedMatches(witness[nanos], time.tv_nsec);
}
static BOOL HGIJournalIdentity(BOOL commit, int gitFD, NSDictionary *manifest) {
  id nativeId = manifest[@"nativeId"];
  struct stat before, after;
  if (commit) {
    id record = manifest[@"plan"][@"managedRecord"];
    int rc = fstatat(gitFD, "holi-managed.json", &before, AT_SYMLINK_NOFOLLOW);
    if (nativeId == NSNull.null) return record == NSNull.null && rc < 0 && errno == ENOENT;
    if (rc || !S_ISREG(before.st_mode) || before.st_nlink != 1 ||
        ![record isKindOfClass:NSDictionary.class] ||
        !HNGUnsignedMatches(record[@"dev"], (unsigned long long)before.st_dev) ||
        !HNGUnsignedMatches(record[@"ino"], before.st_ino) ||
        !HGIMatchesTime(before.st_ctimespec, record, @"cs", @"cn")) return NO;
  }
  NSDictionary *actual = [[HoliManagedIdentity new] readIdentityAtRoot:manifest[@"root"] error:nil];
  return [actual[@"nativeId"] isEqual:nativeId] && [actual[@"remote"] isEqual:manifest[@"remote"]] &&
      [actual[@"branch"] isEqual:manifest[@"branch"]] &&
      (!commit || (fstatat(gitFD, "holi-managed.json", &after, AT_SYMLINK_NOFOLLOW) == 0 && HGIUnchanged(before, after)));
}
// Directory generations fence a complete enumeration, not just its inode.
static BOOL HGIDirectoryGeneration(struct stat a, struct stat b) {
  return HGISame(a, b) && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
         a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec &&
         a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
         a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec;
}
// The proof is the existing active manifest, byte for byte. Never reconstruct
// ownership from a locator name or accept a permissively parsed JSON variant.
static NSDictionary *HGIStableManifest(int fd, int parent, const char *name,
                                      NSData **bytes, NSError **error) {
  struct stat before, after, named;
  BOOL ok = fd >= 0 && fstat(fd, &before) == 0 && S_ISREG(before.st_mode) &&
            before.st_nlink == 1 && before.st_size >= 2 && (unsigned long long)before.st_size <= HGIManifestLimit;
  NSMutableData *data = [NSMutableData data];
  uint8_t buffer[4096];
  if (ok) ok = lseek(fd, 0, SEEK_SET) == 0;
  while (ok) {
    ssize_t n = read(fd, buffer, sizeof(buffer));
    if (n < 0 && errno == EINTR) continue;
    if (n < 0 || data.length + (NSUInteger)n > HGIManifestLimit) { ok = NO; break; }
    if (!n) break;
    [data appendBytes:buffer length:(NSUInteger)n];
  }
  ok = ok && fstat(fd, &after) == 0 && HGIUnchanged(before, after) &&
       data.length == (NSUInteger)before.st_size &&
       fstatat(parent, name, &named, AT_SYMLINK_NOFOLLOW) == 0 && HGIUnchanged(after, named);
  id manifest = ok ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
  NSData *canonical = [manifest isKindOfClass:NSDictionary.class] ?
      [NSJSONSerialization dataWithJSONObject:manifest options:NSJSONWritingSortedKeys error:nil] : nil;
  if (!canonical || ![canonical isEqual:data]) {
    HGIFail(error, EPERM, @"Manifest is not stable exact JSON; evidence retained");
    return nil;
  }
  if (bytes) *bytes = data;
  return manifest;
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
@implementation HoliGitMutationLease {
  int _gitFD;
}
- (instancetype)init {
  if ((self = [super init])) _gitFD = -1;
  return self;
}
+ (instancetype)acquireAtRoot:(NSString *)root absent:(BOOL *)absent error:(NSError **)error {
  if (absent) *absent = NO;
  int r = HGINoFollowPath(root);
  int g = r >= 0 ? openat(r, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  int saved = errno;
  if (r >= 0) close(r);
  if (g < 0 && saved == ENOENT && absent) {
    *absent = YES;
    return nil;
  }
  if (g < 0 || flock(g, LOCK_EX | LOCK_NB)) {
    if (g >= 0) { saved = errno; close(g); }
    HGIFail(error, saved, @"Git mutation namespace unavailable or already leased");
    return nil;
  }
  HoliGitMutationLease *lease = [self new];
  lease->_gitFD = g;
  return lease;
}
- (BOOL)validateGitFD:(int)gitFD error:(NSError **)error {
  struct stat held, actual;
  return (!fstat(_gitFD, &held) && !fstat(gitFD, &actual) && HGISame(held, actual)) ||
         HGIFail(error, EPERM, @"Leased Git namespace was replaced");
}
- (void)dealloc { if (_gitFD >= 0) close(_gitFD); }
@end

// System-managed, same-volume scratch; never scanned or adopted on replay.
// A process dying before its first durable ownership record leaves only an
// isolated temporary directory for the OS, not ambiguous checkout evidence.
@interface HGIStaging : NSObject
@property(nonatomic, readonly) int fd;
- (instancetype)initNear:(NSString *)root error:(NSError **)error;
@end
@implementation HGIStaging {
  NSString *_path;
}
- (instancetype)initNear:(NSString *)root error:(NSError **)error {
  if (!(self = [super init])) return nil;
  _fd = -1;
  NSURL *url = [NSFileManager.defaultManager URLForDirectory:NSItemReplacementDirectory
                                                  inDomain:NSUserDomainMask
                                         appropriateForURL:[NSURL fileURLWithPath:root isDirectory:YES]
                                                    create:YES error:error];
  if (!url) return nil;
  // The replacement directory can be returned with the /var alias on Darwin.
  char physical[PATH_MAX];
  if (realpath(url.fileSystemRepresentation, physical)) {
    _path = [NSString stringWithUTF8String:physical];
    // Darwin may permit search but prohibit opening the TemporaryItems
    // parent for reading. Foundation allocated this leaf, not the checkout.
    _fd = open(physical, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  }
  struct stat st;
  if (_fd >= 0 && !fstat(_fd, &st) && st.st_uid == geteuid() && !(st.st_mode & 0077)) return self;
  HGIFail(error, errno, @"Cannot open private staging directory");
  return nil;
}
- (void)dealloc {
  if (_fd < 0) return;
  struct stat held, named;
  if (!fstat(_fd, &held) && !lstat(_path.fileSystemRepresentation, &named) && HGISame(held, named))
    rmdir(_path.fileSystemRepresentation); // Only empty directories; never delete an unknown child.
  close(_fd);
}
@end

// Commit has at most one active transaction (or its transferred proof).
static NSArray<NSString *> *HGICommitNames(int baseFD) {
  int scan = openat(baseFD, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  DIR *dir = scan >= 0 ? fdopendir(scan) : NULL;
  if (!dir) { if (scan >= 0) close(scan); return nil; }
  NSMutableArray *names = [NSMutableArray array];
  BOOL ok = YES;
  for (;;) {
    errno = 0;
    struct dirent *entry = readdir(dir);
    if (!entry) { ok = errno == 0; break; }
    NSString *name = [NSString stringWithUTF8String:entry->d_name];
    if ([name isEqual:@"."] || [name isEqual:@".."]) continue;
    if (names.count || ![name hasPrefix:@"txn-"] || !HGIUUID([name substringFromIndex:4])) {
      ok = NO; break;
    }
    [names addObject:name];
  }
  closedir(dir);
  return ok ? names : nil;
}
// Bind a retained checkout namespace and, after installation, its journal.
static BOOL HGIBootstrapFence(BOOL commit, NSString *root, int rootFD, int gitFD, int baseFD, NSString *name,
                              int txnFD, int leaseFD, NSError **error) {
  int r = HGINoFollowPath(root),
      g = r >= 0 ? openat(r, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  struct stat held, named;
  BOOL ok = r >= 0 && g >= 0 && fstat(rootFD, &held) == 0 && fstat(r, &named) == 0 &&
            HGISame(held, named) && fstat(gitFD, &held) == 0 && fstat(g, &named) == 0 &&
            HGISame(held, named);
  if (ok && baseFD >= 0)
    ok = fstat(baseFD, &held) == 0 &&
         fstatat(g, HGIBaseName(commit).fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 && HGISame(held, named);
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
@property(nonatomic) BOOL commit;
@property(nonatomic, strong) HGIStaging *staging;
@property(nonatomic, strong) HoliGitMutationLease *mutationLease;
@property(nonatomic) int directoryFD;
@property(nonatomic) int parentFD;
@property(nonatomic) int rootFD;
@property(nonatomic) int gitFD;
@property(nonatomic) int baseFD;
@property(nonatomic) int leaseFD;
@property(nonatomic) int proofFD;
@property(nonatomic) struct stat proofIdentity;
@property(nonatomic) NSData *proofBytes;
@property(nonatomic) BOOL transactionDirectoryRemoved;
- (BOOL)reclamationFence:(NSError **)error;
- (BOOL)retireReclamation:(NSError **)error;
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
    _proofFD = -1;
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
  _staging = nil;
  if (_proofFD >= 0) {
    close(_proofFD);
    _proofFD = -1;
  }
  if (_leaseFD >= 0) {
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
      b = g >= 0 ? openat(g, HGIBaseName(_commit).fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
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
  ok = ok && (!_mutationLease || [_mutationLease validateGitFD:_gitFD error:error]) &&
       HGIJournalIdentity(_commit, _gitFD, _manifest);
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
      !HGIUnsignedString(m[@"gitIno"]) || !(HGIUUID(m[@"nativeId"]) || (_commit && m[@"nativeId"] == NSNull.null)) ||
      (_commit ? ![m[@"kind"] isEqual:@"commit"] : m[@"kind"] != nil) ||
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
        (record[@"preclaimed"] && record[@"preclaimed"] != (__bridge id)kCFBooleanTrue) ||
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
  id coordinator = m[@"progress"][@"coordinator"];
  if (!_commit && [coordinator isKindOfClass:NSDictionary.class] && [coordinator[@"phase"] isEqual:@"completing"] &&
      !HGCValidateRetainedCommit(m))
    return HGIFail(error, EINVAL, @"Invalid prospective retained completion");
  return YES;
}
- (BOOL)loadManifest:(NSError **)error {
  int fd = openat(_directoryFD, "manifest.json", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat a, b, named;
  if (fd < 0)
    return HGIFail(error, errno, @"Manifest unavailable; partial bootstrap retained");
  BOOL ok = fstat(fd, &a) == 0 && S_ISREG(a.st_mode) && a.st_nlink == 1 && a.st_size >= 2 &&
            (unsigned long long)a.st_size <= HGIManifestLimit;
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
  NSData *canonical = [m isKindOfClass:NSDictionary.class] ?
      [NSJSONSerialization dataWithJSONObject:m options:NSJSONWritingSortedKeys error:nil] : nil;
  if (!canonical || ![canonical isEqual:data])
    return HGIFail(error, EPERM, @"Manifest is not stable exact JSON; retained");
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
           @"remote", @"branch", @"plan", @"owners", @"artifacts", @"kind"
         ])
      if (_manifest[key] != m[key] && ![_manifest[key] isEqual:m[key]])
        return HGIFail(error, EPERM, @"Immutable journal identity changed");
  _manifest = m;
  return YES;
}
- (instancetype)initPath:(NSString *)path commit:(BOOL)commit lease:(HoliGitMutationLease *)lease error:(NSError **)error {
  if (!HGIString(path) || ![path isAbsolutePath] || [path.pathComponents containsObject:@".."] ||
      [path.pathComponents containsObject:@"."]) {
    HGIFail(error, EINVAL, @"Invalid transaction path");
    return nil;
  }
  self = [self init];
  if (!self)
    return nil;
  _commit = commit;
  _mutationLease = lease;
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
  _leaseFD = openat(_directoryFD, "lease", (lease ? O_RDWR : O_RDONLY) | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (_leaseFD < 0 || fstat(_leaseFD, &_leaseIdentity) || !S_ISREG(_leaseIdentity.st_mode) ||
      _leaseIdentity.st_nlink != 1 || (lease && flock(_leaseFD, LOCK_EX | LOCK_NB))) {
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
               stringByAppendingPathComponent:HGIBaseName(_commit)]
               stringByAppendingPathComponent:[@"txn-" stringByAppendingString:_uuid]];
  _rootFD = HGINoFollowPath(root);
  _gitFD =
      _rootFD >= 0 ? openat(_rootFD, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  _baseFD = _gitFD >= 0 ? openat(_gitFD, HGIBaseName(_commit).fileSystemRepresentation,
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
  if (!bound || ![self validateFence:error]) {
    [self close];
    HGIFail(error, EPERM, @"Managed checkout or journal owner changed");
    return nil;
  }
  return self;
}
- (instancetype)createAtRoot:(NSString *)root
                       lease:(HoliGitMutationLease *)lease
                      remote:(NSString *)remote
                      branch:(NSString *)branch
                    nativeId:(NSString *)nativeId
                        plan:(NSData *)plan
                       error:(NSError **)error {
  return [self createAtRoot:root lease:lease remote:remote branch:branch nativeId:nativeId plan:plan commit:NO checkpoint:nil rootFD:-1 gitFD:-1 error:error];
}
- (instancetype)createCommitAtRoot:(NSString *)root lease:(HoliGitMutationLease *)lease checkpoint:(void (^)(NSString *, NSString *))checkpoint rootFD:(int)rootFD gitFD:(int)gitFD
                             remote:(NSString *)remote branch:(NSString *)branch nativeId:(NSString *)nativeId
                               plan:(NSData *)plan error:(NSError **)error {
  return [self createAtRoot:root lease:lease remote:remote branch:branch nativeId:nativeId plan:plan commit:YES checkpoint:checkpoint rootFD:rootFD gitFD:gitFD error:error];
}
- (instancetype)createAtRoot:(NSString *)root lease:(HoliGitMutationLease *)lease remote:(NSString *)remote branch:(NSString *)branch
                    nativeId:(NSString *)nativeId plan:(NSData *)plan commit:(BOOL)commit
                   checkpoint:(void (^)(NSString *, NSString *))checkpoint
                      rootFD:(int)rootFD gitFD:(int)gitFD error:(NSError **)error {
  char resolved[PATH_MAX];
  if (!HGIString(root) || !realpath(root.fileSystemRepresentation, resolved) ||
      !HGIString(remote) || !HGIString(branch) || !(HGIUUID(nativeId) || (commit && !nativeId)) ||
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
  int rfd = HGINoFollowPath(r),
      gfd = rfd >= 0 ? openat(rfd, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  struct stat rs, gs, bs, ds, ls, ma, mb, expectedRoot, expectedGit;
  if (rfd < 0 || gfd < 0 || fstat(rfd, &rs) || fstat(gfd, &gs) ||
      (commit && (fstat(rootFD, &expectedRoot) || fstat(gitFD, &expectedGit) ||
                  !HGISame(rs, expectedRoot) || !HGISame(gs, expectedGit)))) {
    if (rfd >= 0)
      close(rfd);
    if (gfd >= 0)
      close(gfd);
    HGIFail(error, EPERM, @"Invalid root or git directory");
    return nil;
  }
  if (![lease validateGitFD:gfd error:error] || !HGIJournalIdentity(commit, gfd, @{@"root":r, @"remote":remote, @"branch":branch,
       @"nativeId":nativeId ?: NSNull.null, @"plan":p}) ||
      !HGIBootstrapFence(commit, r, rfd, gfd, -1, nil, -1, -1, error)) {
    close(rfd);
    close(gfd);
    HGIFail(error, EPERM, @"Checkout identity mismatch");
    return nil;
  }
  BOOL made = mkdirat(gfd, HGIBaseName(commit).fileSystemRepresentation, 0700) == 0;
  int saved = errno;
  if ((!made && saved != EEXIST) || (made && fsync(gfd))) {
    close(rfd);
    close(gfd);
    HGIFail(error, saved, @"Cannot persist journal base");
    return nil;
  }
  int bfd = openat(gfd, HGIBaseName(commit).fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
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
               stringByAppendingPathComponent:HGIBaseName(commit)]
               stringByAppendingPathComponent:name];
  int d = -1, l = -1, a = -1, b = -1;
  struct stat proof;
  NSArray *names = commit && !flock(bfd, LOCK_EX | LOCK_NB) ? HGICommitNames(bfd) : nil;
  __attribute__((objc_precise_lifetime)) HGIStaging *staging = [[HGIStaging alloc] initNear:r error:error];
  int scratch = staging ? staging.fd : -1;
  BOOL ok = scratch >= 0 && (!commit || (names && !names.count &&
      fstatat(gfd, HGIProofName(YES).fileSystemRepresentation, &proof, AT_SYMLINK_NOFOLLOW) && errno == ENOENT)) &&
            HGIBootstrapFence(commit, r, rfd, gfd, bfd, nil, -1, -1, error) &&
            mkdirat(scratch, name.fileSystemRepresentation, 0700) == 0;
  if (ok) {
    d = openat(scratch, name.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    ok = d >= 0 && fstat(d, &ds) == 0;
  }
  if (ok && checkpoint) checkpoint(@"commit-bootstrap-private", @"");
  if (ok)
    ok = HGIBootstrapFence(commit, r, rfd, gfd, bfd, nil, -1, -1, error);
  if (ok) {
    l = openat(d, "lease", O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    ok = l >= 0 && fstat(l, &ls) == 0 && flock(l, LOCK_EX | LOCK_NB) == 0 && fsync(l) == 0;
  }
  // Two preclaimed manifest inodes rotate atomically. A partial inactive write
  // is reconstructible; no unrecorded random temporary files accumulate.
  if (ok)
    ok = HGIBootstrapFence(commit, r, rfd, gfd, bfd, nil, -1, -1, error);
  if (ok) {
    a = openat(d, "manifest.json", O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    b = HGIBootstrapFence(commit, r, rfd, gfd, bfd, nil, -1, -1, error)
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
      @"nativeId" : nativeId ?: NSNull.null,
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
    if (commit) m[@"kind"] = @"commit";
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:m
                                                    options:NSJSONWritingSortedKeys
                                                      error:error];
    struct stat namedA, namedB;
    ok = bytes && bytes.length <= HGIManifestLimit &&
         HGIBootstrapFence(commit, r, rfd, gfd, bfd, nil, -1, -1, error) &&
         fstatat(d, "manifest.json", &namedA, AT_SYMLINK_NOFOLLOW) == 0 &&
         fstatat(d, "manifest.tmp", &namedB, AT_SYMLINK_NOFOLLOW) == 0 &&
         HGIUnchanged(ma, namedA) && HGIUnchanged(mb, namedB) && HGIWriteAll(a, bytes) &&
         fsync(d) == 0 && fsync(scratch) == 0;
    struct stat bound;
    ok = ok && fstatat(scratch, name.fileSystemRepresentation, &bound, AT_SYMLINK_NOFOLLOW) == 0 &&
         HGISame(ds, bound) &&
         renameatx_np(scratch, name.fileSystemRepresentation, bfd, name.fileSystemRepresentation, RENAME_EXCL) == 0 &&
         HGIBootstrapFence(commit, r, rfd, gfd, bfd, name, d, l, error) && !fsync(bfd) && !fsync(scratch);
  }
  int bootstrapError = errno;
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
    if (!error || !*error)
      HGIFail(error, bootstrapError ?: EIO, [NSString stringWithFormat:@"Cannot install private transaction: %s", strerror(bootstrapError ?: EIO)]);
    return nil;
  }
  return [self initPath:path commit:commit lease:lease error:error];
}
- (instancetype)openAtPath:(NSString *)path lease:(HoliGitMutationLease *)lease error:(NSError **)error {
  return [self initPath:path commit:NO lease:lease error:error];
}
- (instancetype)openCommitAtPath:(NSString *)path lease:(HoliGitMutationLease *)lease error:(NSError **)error {
  return [self initPath:path commit:YES lease:lease error:error];
}
- (NSDictionary *)readState:(NSError **)error {
  return [self validateFence:error] && [self loadManifest:error] ? _manifest : nil;
}
- (BOOL)validateOwnedEntries:(NSDictionary<NSString *, NSDictionary *> *)entries error:(NSError **)error {
  NSDictionary *state = [self readState:error]; if (!state) return NO;
  NSMutableDictionary *owned = [entries mutableCopy];
  NSDictionary *owners = state[@"owners"];
  struct stat active, generation, final;
  if (fstatat(_directoryFD,"manifest.json",&active,AT_SYMLINK_NOFOLLOW) || fstat(_directoryFD,&generation)) return NO;
  owned[@"manifest.json"] = HGIMatches(active,owners[@"manifestA"]) ? owners[@"manifestA"] : owners[@"manifestB"];
  owned[@"manifest.tmp"] = HGIMatches(active,owners[@"manifestA"]) ? owners[@"manifestB"] : owners[@"manifestA"];
  owned[@"lease"] = owners[@"lease"];
  for (NSDictionary *artifact in state[@"artifacts"]) {
    unsigned long long device, inode;
    if ([state[@"artifactProgress"][artifact[@"name"]] isEqual:@"cleaned"]) continue;
    if (!HNGParseUnsigned(artifact[@"dev"], ULLONG_MAX, &device) ||
        !HNGParseUnsigned(artifact[@"ino"], ULLONG_MAX, &inode))
      return HGIFail(error, EINVAL, @"Invalid artifact ownership");
    owned[artifact[@"name"]] = @{@"dev":@(device),@"ino":@(inode),@"type":@(S_IFREG)};
  }
  int scan = openat(_directoryFD,".",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  DIR *dir = scan >= 0 ? fdopendir(scan) : NULL;
  if (!dir) { if (scan >= 0) close(scan); return HGIFail(error,EPERM,@"Cannot inventory transaction ownership"); }
  BOOL ok = YES;
  while (ok) {
    errno = 0; struct dirent *entry = readdir(dir);
    if (!entry) { if (errno) ok = NO; break; }
    NSString *name = [NSString stringWithUTF8String:entry->d_name];
    if ([name isEqual:@"."] || [name isEqual:@".."]) continue;
    struct stat st;
    ok = name && owned[name] && !fstatat(_directoryFD,entry->d_name,&st,AT_SYMLINK_NOFOLLOW) && HGIMatches(st,owned[name]) &&
      ((S_ISREG(st.st_mode) && st.st_nlink == 1) || S_ISDIR(st.st_mode));
    if (ok && S_ISDIR(st.st_mode)) {
      int child = openat(_directoryFD,entry->d_name,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      struct stat held;
      DIR *contents = child >= 0 && !fstat(child,&held) && HGISame(st,held) ? fdopendir(child) : NULL;
      if (!contents) { if (child >= 0) close(child); ok = NO; }
      while (ok) {
        errno = 0; struct dirent *leaf = readdir(contents);
        if (!leaf) { if (errno) ok = NO; break; }
        if (strcmp(leaf->d_name,".") && strcmp(leaf->d_name,"..")) ok = NO;
      }
      if (contents) closedir(contents);
    }
  }
  closedir(dir);
  ok = ok && !fstat(_directoryFD,&final) && HGIDirectoryGeneration(generation,final) &&
    [self validateFence:error] && [[self readState:error] isEqual:state];
  return ok ? YES : HGIFail(error,EPERM,@"Unknown or replaced transaction children retained");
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
         @"uuid", @"version", @"kind", @"root", @"rootDev", @"rootIno", @"gitDev", @"gitIno", @"nativeId",
         @"remote", @"branch", @"plan", @"owners", @"artifacts", @"kind", @"artifactProgress",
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
- (BOOL)stageOwned:(NSString *)name parent:(int)parent mode:(mode_t)mode bytes:(NSData *)bytes
            record:(BOOL (^)(struct stat))record error:(NSError **)error {
  if (![self validateFence:error] || !HGIName(name)) return NO;
  if (!_staging) _staging = [[HGIStaging alloc] initNear:_manifest[@"root"] error:error];
  if (!_staging) return NO;
  int scratch = _staging.fd;
  const char *leaf = "payload";
  int fd = bytes ? openat(scratch, leaf, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600)
                 : (mkdirat(scratch, leaf, mode) == 0
                        ? openat(scratch, leaf, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1);
  if (fd >= 0 && _checkpoint && _commit) _checkpoint(@"commit-inode-private", name);
  struct stat st, named;
  BOOL ok = fd >= 0 && !fstat(fd, &st) && (bytes ? st.st_nlink == 1 && !fchmod(fd, mode) && HGIWriteAll(fd, bytes)
                                               : !fsync(fd)) &&
            !fsync(scratch) && record(st);
  if (ok && _checkpoint && _commit) _checkpoint(@"commit-inode-recorded", name);
  ok = ok && [self validateFence:error] &&
       !fstatat(scratch, leaf, &named, AT_SYMLINK_NOFOLLOW) && HGISame(st, named) &&
       renameatx_np(scratch, leaf, parent, name.fileSystemRepresentation, RENAME_EXCL) == 0 &&
       !fstatat(parent, name.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) && HGISame(st, named) &&
       !fsync(parent) && !fsync(scratch);
  if (fd >= 0) close(fd);
  return ok || HGIFail(error, errno ?: EIO, @"Cannot install durably recorded staging inode");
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
  if (!record) {
    __block NSError *recordError = nil;
    BOOL installed = [self stageOwned:name parent:_directoryFD mode:0600 bytes:NSData.data
                                 record:^BOOL(struct stat st) {
      NSDictionary *claim = @{
        @"name" : name,
        @"dev" : [NSString stringWithFormat:@"%llu", (unsigned long long)st.st_dev],
        @"ino" : [NSString stringWithFormat:@"%llu", (unsigned long long)st.st_ino],
        @"size" : @(data.length),
        @"sha256" : digest,
        @"preclaimed" : @YES
      };
      NSMutableDictionary *m = [self.manifest mutableCopy],
                          *phases = [m[@"artifactProgress"] mutableCopy];
      m[@"artifacts"] = [m[@"artifacts"] arrayByAddingObject:claim];
      phases[name] = @"writing";
      m[@"artifactProgress"] = phases;
      return [self publish:m error:&recordError];
    } error:error];
    if (!installed) {
      if (error && recordError) *error = recordError;
      return NO;
    }
    record = [self artifactRecord:name];
  }
  int fd = openat(_directoryFD, name.fileSystemRepresentation,
                  O_WRONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat st, named;
  if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
      !HNGUnsignedMatches(record[@"dev"], (unsigned long long)st.st_dev) ||
      !HNGUnsignedMatches(record[@"ino"], st.st_ino)) {
    if (fd >= 0) close(fd);
    return HGIFail(error, EPERM, @"Unclaimed, replaced or linked artifact retained");
  }
  if (_checkpoint)
    _checkpoint(@"artifact-writing", [[HGIBaseName(_commit) stringByAppendingPathComponent:_transactionPath.lastPathComponent] stringByAppendingPathComponent:name]);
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
    _checkpoint(@"artifact-ready", [[HGIBaseName(_commit) stringByAppendingPathComponent:_transactionPath.lastPathComponent] stringByAppendingPathComponent:name]);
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
- (BOOL)replaceProgress:(NSDictionary *)progress forgettingCleanedArtifactsWithPrefix:(NSString *)prefix error:(NSError **)error {
  if (_commit || ![prefix hasPrefix:@"completion-"] || ![self readState:error]) return NO;
  NSMutableDictionary *m = [_manifest mutableCopy], *phases = [m[@"artifactProgress"] mutableCopy],
    *cleanup = [m[@"artifactCleanup"] mutableCopy];
  NSMutableArray *kept = [NSMutableArray array];
  for (NSDictionary *record in m[@"artifacts"]) {
    NSString *name = record[@"name"];
    if (![name hasPrefix:prefix]) { [kept addObject:record]; continue; }
    struct stat st;
    if (![phases[name] isEqual:@"cleaned"] || fstatat(_directoryFD,name.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT)
      return HGIFail(error,EPERM,@"Unretired completion evidence retained");
    [phases removeObjectForKey:name];
    [cleanup removeObjectForKey:name];
  }
  m[@"artifacts"] = kept;
  m[@"artifactProgress"] = phases;
  m[@"artifactCleanup"] = cleanup;
  m[@"progress"] = progress;
  return [self publish:m error:error];
}
- (BOOL)cleanupRecordedArtifacts:(NSError **)error {
  return [self cleanupRecordedArtifactsWithPrefix:nil error:error];
}
- (BOOL)cleanupRecordedArtifactsWithPrefix:(NSString *)prefix error:(NSError **)error {
  if (![self readState:error])
    return NO;
  // Keep immutable owner records after unlink. Only the per-artifact phase
  // advances, so an absent entry is authorized by that entry's durable intent.
  NSArray *records = [_manifest[@"artifacts"] copy];
  for (NSDictionary *record in records) {
    NSString *name = record[@"name"], *phase = _manifest[@"artifactProgress"][name];
    if (prefix && ![name hasPrefix:prefix]) continue;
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
        _checkpoint(@"artifact-cleaned", [[HGIBaseName(_commit) stringByAppendingPathComponent:_transactionPath.lastPathComponent] stringByAppendingPathComponent:name]);
    } else if (errno == ENOENT && [phase isEqual:@"writing"] && [record[@"preclaimed"] isEqual:@YES]) {
      // A claim can be durable before its exclusive installation from scratch.
      NSMutableDictionary *m = [_manifest mutableCopy], *cleanup = [m[@"artifactCleanup"] mutableCopy];
      cleanup[name] = @NO;
      m[@"artifactCleanup"] = cleanup;
      if (![self publish:m error:error]) return NO;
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
  return [self hasFinalizedOwnershipInDirectory:directoryFD base:baseFD manifest:manifest commit:NO error:error];
}
+ (BOOL)hasFinalizedOwnershipInDirectory:(int)directoryFD base:(int)baseFD
                              manifest:(NSDictionary *)manifest commit:(BOOL)commit error:(NSError **)error {
  // Reuse the manifest reader's private schema and rotating-slot checks without
  // opening the mutable adapter or acquiring its lease. Only metadata is read.
  HoliGitIntegrationJournal *reader = [HoliGitIntegrationJournal new];
  reader.commit = commit;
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
// Only a complete coordinator and already absent artifacts can authorize the
// transfer. This never examines (or restores) historical working/Git images.
- (BOOL)reclamationState:(NSError **)error {
  if (![self validManifest:_manifest error:error]) return NO;
  id progress = _manifest[@"progress"];
  id c = [progress isKindOfClass:NSDictionary.class] ? progress[@"coordinator"] : nil;
  if (![_manifest[@"finalized"] isEqual:@YES] ||
      ![c isKindOfClass:NSDictionary.class] || ![c[@"phase"] isEqual:@"complete"])
    return HGIFail(error, EPERM, @"Reclamation requires finalized complete evidence");
  for (NSString *key in @[@"directories", @"metadata", @"locks", @"publications"])
    if ((!_commit || ![key isEqual:@"metadata"]) && ![c[key] isKindOfClass:NSDictionary.class])
      return HGIFail(error, EPERM, @"Incomplete coordinator evidence retained");
  if (!_commit && c[@"abandoned"] && ![c[@"abandoned"] isKindOfClass:NSNumber.class])
    return HGIFail(error, EPERM, @"Invalid abandoned coordinator evidence");
  if (_commit || ![c[@"abandoned"] boolValue]) {
    for (id witness in [c[@"locks"] allValues])
      if (![witness isKindOfClass:NSDictionary.class] || ![witness[@"cleanup"] isEqual:@YES] ||
          (!_commit && ![witness[@"acquired"] isEqual:@YES]))
        return HGIFail(error, EPERM, @"Coordinator lock cleanup is incomplete");
    for (id witness in [c[@"publications"] allValues])
      if (![witness isKindOfClass:NSDictionary.class] || ![witness[@"cleanup"] isEqual:@YES] ||
          (!_commit && ![witness[@"done"] isEqual:@YES]))
        return HGIFail(error, EPERM, @"Coordinator publication cleanup is incomplete");
  }
  for (NSDictionary *record in _manifest[@"artifacts"])
    if (![_manifest[@"artifactProgress"][record[@"name"]] isEqual:@"cleaned"] ||
        ![_manifest[@"artifactCleanup"][record[@"name"]] isKindOfClass:NSNumber.class])
      return HGIFail(error, EPERM, @"Uncleaned artifact evidence retained");
  NSDictionary *o = _manifest[@"owners"];
  if (!HNGUnsignedMatches(o[@"base"][@"type"], S_IFDIR) ||
      !HNGUnsignedMatches(o[@"transaction"][@"type"], S_IFDIR))
    return HGIFail(error, EPERM, @"Invalid reclamation directory owners");
  for (NSString *key in @[@"lease", @"manifestA", @"manifestB"])
    if (!HNGUnsignedMatches(o[key][@"type"], S_IFREG))
      return HGIFail(error, EPERM, @"Invalid reclamation leaf owners");
  if (HGIMatches(_proofIdentity, o[@"manifestA"]) == HGIMatches(_proofIdentity, o[@"manifestB"]) ||
      HGIMatches(_proofIdentity, o[@"lease"]) || HGIOwnersEqual(o[@"lease"], o[@"manifestA"]) ||
      HGIOwnersEqual(o[@"lease"], o[@"manifestB"]))
    return HGIFail(error, EPERM, @"Proof must own exactly one distinct manifest inode");
  return YES;
}
// Unlike validateFence, the transfer itself durably authorizes missing leaves
// and eventually the missing transaction. All surviving names remain strict.
- (BOOL)reclamationFence:(NSError **)error {
  if (![self reclamationState:error]) return NO;
  NSString *root = _manifest[@"root"];
  int r = HGINoFollowPath(root),
      g = r >= 0 ? openat(r, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1,
      b = g >= 0 ? openat(g, HGIBaseName(_commit).fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  struct stat rs, gs, bs, held, named;
  NSDictionary *o = _manifest[@"owners"];
  BOOL ok = r >= 0 && g >= 0 && b >= 0 && fstat(r, &rs) == 0 && fstat(g, &gs) == 0 &&
      fstat(b, &bs) == 0 && HGISame(rs, _rootIdentity) && HGISame(gs, _gitIdentity) &&
      HGIMatches(bs, o[@"base"]) && fstat(_rootFD, &held) == 0 && HGISame(rs, held) &&
      fstat(_gitFD, &held) == 0 && HGISame(gs, held) && fstat(_baseFD, &held) == 0 && HGISame(bs, held) &&
      HNGUnsignedMatches(_manifest[@"rootDev"], (unsigned long long)rs.st_dev) &&
      HNGUnsignedMatches(_manifest[@"rootIno"], rs.st_ino) &&
      HNGUnsignedMatches(_manifest[@"gitDev"], (unsigned long long)gs.st_dev) &&
      HNGUnsignedMatches(_manifest[@"gitIno"], gs.st_ino);
  ok = ok && (!_mutationLease || [_mutationLease validateGitFD:_gitFD error:error]) &&
       HGIJournalIdentity(_commit, _gitFD, _manifest);
  NSData *bytes = nil;
  NSDictionary *proof = ok ? HGIStableManifest(_proofFD, g, HGIProofName(_commit).fileSystemRepresentation, &bytes, error) : nil;
  ok = ok && [proof isEqual:_manifest] && [bytes isEqual:_proofBytes] &&
       fstat(_proofFD, &held) == 0 && HGISame(held, _proofIdentity);
  BOOL present = NO;
  if (ok) {
    present = fstatat(b, _transactionPath.lastPathComponent.fileSystemRepresentation, &named,
                      AT_SYMLINK_NOFOLLOW) == 0;
    if (present)
      ok = _directoryFD >= 0 && S_ISDIR(named.st_mode) && HGIMatches(named, o[@"transaction"]) &&
           fstat(_directoryFD, &held) == 0 && HGISame(named, held);
    else {
      ok = errno == ENOENT;
      // APFS can retain a positive directory link count after rmdir. A held
      // directory may disappear only after this operation's successful removal.
      if (ok && _directoryFD >= 0)
        ok = _transactionDirectoryRemoved && fstat(_directoryFD, &held) == 0 &&
             HGIMatches(held, o[@"transaction"]);
    }
  }
  if (ok && present) {
    struct stat generation, after;
    ok = fstat(_directoryFD, &generation) == 0;
    int scan = ok ? openat(_directoryFD, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
    DIR *dir = scan >= 0 ? fdopendir(scan) : NULL;
    if (!dir) { if (scan >= 0) close(scan); ok = NO; }
    while (ok) {
      errno = 0;
      struct dirent *entry = readdir(dir);
      if (!entry) { if (errno) ok = NO; break; }
      NSString *name = [NSString stringWithUTF8String:entry->d_name];
      if ([name isEqual:@"."] || [name isEqual:@".."]) continue;
      id owner = [name isEqual:@"lease"] ? o[@"lease"] :
          ([name isEqual:@"manifest.tmp"] ?
            (HGIMatches(_proofIdentity, o[@"manifestA"]) ? o[@"manifestB"] : o[@"manifestA"]) : nil);
      ok = owner && fstatat(_directoryFD, entry->d_name, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
           S_ISREG(named.st_mode) && named.st_nlink == 1 && HGIMatches(named, owner);
    }
    if (dir) closedir(dir);
    for (NSDictionary *record in _manifest[@"artifacts"]) {
      if (!ok) break;
      ok = fstatat(_directoryFD, [record[@"name"] fileSystemRepresentation], &named, AT_SYMLINK_NOFOLLOW) != 0 && errno == ENOENT;
    }
    ok = ok && fstat(_directoryFD, &after) == 0 && HGIDirectoryGeneration(generation, after) &&
         fstatat(b, _transactionPath.lastPathComponent.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
         HGIDirectoryGeneration(after, named);
    // A held lease remains an owner even after its authorized unlink.
    if (ok && _leaseFD >= 0) {
      BOOL leasePresent = fstatat(_directoryFD, "lease", &named, AT_SYMLINK_NOFOLLOW) == 0;
      int saved = errno;
      ok = fstat(_leaseFD, &held) == 0 && HGIMatches(held, o[@"lease"]) &&
           (leasePresent ? HGISame(named, held) && held.st_nlink == 1 : saved == ENOENT && held.st_nlink == 0);
    }
  }
  struct stat finalRoot, finalGit, finalBase;
  ok = ok && fstat(r, &finalRoot) == 0 && HGISame(rs, finalRoot) &&
       fstat(g, &finalGit) == 0 && HGISame(gs, finalGit) && fstat(b, &finalBase) == 0 &&
       HGIDirectoryGeneration(bs, finalBase) &&
       HGIBootstrapFence(_commit, root, _rootFD, _gitFD, _baseFD, nil, -1, -1, error);
  NSData *finalBytes = nil;
  ok = ok && [HGIStableManifest(_proofFD, g, HGIProofName(_commit).fileSystemRepresentation, &finalBytes, error) isEqual:_manifest] &&
       [finalBytes isEqual:_proofBytes];
  if (b >= 0) close(b); if (g >= 0) close(g); if (r >= 0) close(r);
  return ok ? YES : HGIFail(error, EPERM, @"Reclamation namespace changed; evidence retained");
}
- (BOOL)openReclamationAtRoot:(NSString *)root lock:(BOOL)lock absent:(BOOL *)absent error:(NSError **)error {
  *absent = NO;
  _rootFD = HGINoFollowPath(root);
  if (_rootFD < 0 && errno == ENOENT) { *absent = YES; return YES; }
  _gitFD = _rootFD >= 0 ? openat(_rootFD, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  if (_rootFD >= 0 && _gitFD < 0 && errno == ENOENT) { *absent = YES; return YES; }
  if (_rootFD < 0 || _gitFD < 0)
    return HGIFail(error, EPERM, @"Reclamation root or Git namespace unavailable");
  if (lock && ![_mutationLease validateGitFD:_gitFD error:error]) return NO;
  struct stat named;
  if (fstatat(_gitFD, HGIProofName(_commit).fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW)) {
    if (errno == ENOENT) { *absent = YES; return YES; }
    return HGIFail(error, errno, @"Cannot inspect reclamation proof");
  }
  _proofFD = openat(_gitFD, HGIProofName(_commit).fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (_proofFD < 0 || fstat(_proofFD, &_proofIdentity) || !HGIUnchanged(named, _proofIdentity) ||
      !S_ISREG(_proofIdentity.st_mode) || _proofIdentity.st_size > 65536 ||
      (lock && flock(_proofFD, LOCK_EX | LOCK_NB)))
    return HGIFail(error, EBUSY, @"Reclamation proof unavailable, changed or leased");
  NSData *proofBytes = nil;
  _manifest = HGIStableManifest(_proofFD, _gitFD, HGIProofName(_commit).fileSystemRepresentation, &proofBytes, error);
  _proofBytes = proofBytes;
  _uuid = _manifest[@"uuid"];
  if (![self reclamationState:error] || ![_manifest[@"root"] isEqual:root])
    return HGIFail(error, EPERM, @"Reclamation proof is not bound to this root");
  _transactionPath = [[[root stringByAppendingPathComponent:@".git"]
      stringByAppendingPathComponent:HGIBaseName(_commit)]
      stringByAppendingPathComponent:[@"txn-" stringByAppendingString:_uuid]];
  _baseFD = openat(_gitFD, HGIBaseName(_commit).fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (_baseFD < 0 || fstat(_rootFD, &_rootIdentity) || fstat(_gitFD, &_gitIdentity) ||
      fstat(_baseFD, &_baseIdentity))
    return HGIFail(error, EPERM, @"Reclamation namespace is unavailable");
  _directoryFD = openat(_baseFD, _transactionPath.lastPathComponent.fileSystemRepresentation,
                        O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (_directoryFD < 0 && errno != ENOENT)
    return HGIFail(error, EPERM, @"Reclamation transaction is unsafe");
  if (![self reclamationFence:error]) return NO;
  if (lock && _directoryFD >= 0) {
    _leaseFD = openat(_directoryFD, "lease", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (_leaseFD < 0) {
      if (errno != ENOENT) return HGIFail(error, EBUSY, @"Remaining reclamation lease unavailable");
    } else if (fstat(_leaseFD, &_leaseIdentity) || !S_ISREG(_leaseIdentity.st_mode) ||
               _leaseIdentity.st_nlink != 1 || !HGIMatches(_leaseIdentity, _manifest[@"owners"][@"lease"]) ||
               flock(_leaseFD, LOCK_EX | LOCK_NB))
      return HGIFail(error, EBUSY, @"Remaining reclamation lease changed or busy");
  }
  return [self reclamationFence:error];
}
+ (NSDictionary *)reclamationManifestAtRoot:(NSString *)root error:(NSError **)error {
  return [self reclamationManifestAtRoot:root commit:NO error:error];
}
+ (NSDictionary *)reclamationManifestAtRoot:(NSString *)root commit:(BOOL)commit error:(NSError **)error {
  HoliGitIntegrationJournal *reader = [self new];
  reader.commit = commit;
  BOOL absent = NO;
  if (![reader openReclamationAtRoot:root lock:NO absent:&absent error:error]) return nil;
  return absent ? nil : reader.manifest;
}
+ (NSDictionary *)commitInventoryAtRoot:(NSString *)root error:(NSError **)error {
  if (!HGIString(root) || [root lengthOfBytesUsingEncoding:NSUTF8StringEncoding] >= PATH_MAX) {
    HGIFail(error, EINVAL, @"Invalid commit recovery root"); return nil;
  }
  int r = HGINoFollowPath(root);
  if (r < 0 && errno == ENOENT) return @{};
  int g = r >= 0 ? openat(r, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  if (r >= 0 && g < 0 && errno == ENOENT) { close(r); return @{}; }
  struct stat gs, bs, final;
  NSError *proofError = nil;
  BOOL ok = g >= 0 && fstat(g, &gs) == 0;
  int b = ok ? openat(g, HGIBaseName(YES).fileSystemRepresentation,
                     O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  ok = ok && (b >= 0 || errno == ENOENT);
  NSDictionary *proof = ok ? [self reclamationManifestAtRoot:root commit:YES error:&proofError] : nil;
  NSArray *names = b >= 0 && fstat(b, &bs) == 0 ? HGICommitNames(b) : (b < 0 ? @[] : nil);
  NSString *name = names.firstObject;
  ok = ok && !proofError && names &&
      (!proof || (b >= 0 && (!name || [name isEqual:[@"txn-" stringByAppendingString:proof[@"uuid"]]]))) &&
      HGIBootstrapFence(YES, root, r, g, b, nil, -1, -1, error) &&
      !fstat(g, &final) && HGIDirectoryGeneration(gs, final);
  if (b >= 0) {
    ok = ok && !fstat(b, &final) && HGIDirectoryGeneration(bs, final);
    close(b);
  }
  if (g >= 0) close(g);
  if (r >= 0) close(r);
  if (!ok) { HGIFail(error, EPERM, @"Unsafe or ambiguous commit journal namespace"); return nil; }
  if (proof) return @{@"proof":proof};
  if (name) return @{@"path":[[[root stringByAppendingPathComponent:@".git"]
      stringByAppendingPathComponent:HGIBaseName(YES)] stringByAppendingPathComponent:name]};
  return @{};
}
+ (BOOL)resumeReclamationAtRoot:(NSString *)root
                          lease:(HoliGitMutationLease *)lease
                    checkpoint:(void (^)(NSString *, NSString *))checkpoint
                         error:(NSError **)error {
  return [self resumeReclamationAtRoot:root lease:lease commit:NO checkpoint:checkpoint error:error];
}
+ (BOOL)resumeCommitReclamationAtRoot:(NSString *)root
                                lease:(HoliGitMutationLease *)lease
                    checkpoint:(void (^)(NSString *, NSString *))checkpoint error:(NSError **)error {
  return [self resumeReclamationAtRoot:root lease:lease commit:YES checkpoint:checkpoint error:error];
}
+ (BOOL)resumeReclamationAtRoot:(NSString *)root lease:(HoliGitMutationLease *)lease commit:(BOOL)commit
                    checkpoint:(void (^)(NSString *, NSString *))checkpoint error:(NSError **)error {
  HoliGitIntegrationJournal *journal = [self new];
  journal.commit = commit;
  journal.mutationLease = lease;
  journal.checkpoint = checkpoint;
  BOOL absent = NO;
  BOOL ok = [journal openReclamationAtRoot:root lock:YES absent:&absent error:error] &&
            (absent || [journal retireReclamation:error]);
  [journal close];
  return ok;
}
- (void)reclamationCheckpoint:(NSString *)phase path:(NSString *)path {
  if (_checkpoint) _checkpoint(phase, path);
}
- (BOOL)retireReclamation:(NSError **)error {
  NSString *txn = [HGIBaseName(_commit) stringByAppendingPathComponent:_transactionPath.lastPathComponent];
  if (![self reclamationFence:error]) return NO;
  // Also on cold replay, persist the transfer before consuming any evidence.
  if (fsync(_gitFD) || (_directoryFD >= 0 && fsync(_directoryFD)))
    return HGIFail(error, errno, @"Reclamation transfer is not durable");
  [self reclamationCheckpoint:@"journal-proof-durable" path:HGIProofName(_commit)];
  for (NSString *name in @[@"manifest.tmp", @"lease"]) {
    if (![self reclamationFence:error]) return NO;
    struct stat st;
    BOOL present = _directoryFD >= 0 && fstatat(_directoryFD, name.fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) == 0;
    if (!present && _directoryFD >= 0 && errno != ENOENT)
      return HGIFail(error, errno, @"Cannot inspect remaining journal leaf");
    if (present) {
      NSDictionary *o = _manifest[@"owners"];
      id owner = [name isEqual:@"lease"] ? o[@"lease"] :
          (HGIMatches(_proofIdentity, o[@"manifestA"]) ? o[@"manifestB"] : o[@"manifestA"]);
      if (!S_ISREG(st.st_mode) || st.st_nlink != 1 || !HGIMatches(st, owner))
        return HGIFail(error, EPERM, @"Remaining leaf was replaced or linked");
      if (unlinkat(_directoryFD, name.fileSystemRepresentation, 0))
        return HGIFail(error, errno, @"Cannot unlink owned journal leaf");
      [self reclamationCheckpoint:@"journal-leaf-unlinked" path:[txn stringByAppendingPathComponent:name]];
    }
    if (![self reclamationFence:error]) return NO;
    if (_directoryFD >= 0 && fsync(_directoryFD))
      return HGIFail(error, errno, @"Journal leaf removal is not durable");
    if (present) [self reclamationCheckpoint:@"journal-leaf-durable" path:[txn stringByAppendingPathComponent:name]];
  }
  if (![self reclamationFence:error]) return NO;
  struct stat named;
  BOOL present = fstatat(_baseFD, _transactionPath.lastPathComponent.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0;
  if (!present && errno != ENOENT) return HGIFail(error, errno, @"Cannot inspect reclaimed transaction");
  if (present) {
    // reclamationFence permits only the two leaves; both must now be absent.
    for (NSString *leaf in @[@"manifest.tmp", @"lease"])
      if (fstatat(_directoryFD, leaf.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT)
        return HGIFail(error, EPERM, @"Journal directory is not empty");
    if (unlinkat(_baseFD, _transactionPath.lastPathComponent.fileSystemRepresentation, AT_REMOVEDIR))
      return HGIFail(error, errno, @"Cannot remove owned empty transaction");
    _transactionDirectoryRemoved = YES;
    [self reclamationCheckpoint:@"journal-directory-removed" path:txn];
  }
  if (![self reclamationFence:error]) return NO;
  if (fsync(_baseFD))
    return HGIFail(error, errno, @"Transaction directory removal is not durable");
  if (present) [self reclamationCheckpoint:@"journal-directory-durable" path:txn];
  if (![self reclamationFence:error] ||
      fstatat(_baseFD, _transactionPath.lastPathComponent.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT)
    return HGIFail(error, EPERM, @"Recorded transaction name is not absent");
  if (unlinkat(_gitFD, HGIProofName(_commit).fileSystemRepresentation, 0))
    return HGIFail(error, errno, @"Cannot unlink still-owned reclamation proof");
  [self reclamationCheckpoint:@"journal-proof-unlinked" path:HGIProofName(_commit)];
  if (fsync(_gitFD)) return HGIFail(error, errno, @"Proof retirement is not durable");
  // A callback or noncooperative writer cannot replace the just-retired names
  // and turn a successful reclamation into an all-clear for unknown evidence.
  if (fstat(_proofFD, &named) || named.st_nlink != 0 ||
      fstatat(_gitFD, HGIProofName(_commit).fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT ||
      fstatat(_baseFD, _transactionPath.lastPathComponent.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT ||
      !HGIBootstrapFence(_commit, _manifest[@"root"], _rootFD, _gitFD, _baseFD, nil, -1, -1, error))
    return HGIFail(error, EPERM, @"Retired reclamation names changed");
  [self reclamationCheckpoint:@"journal-reclaimed" path:txn];
  return YES;
}
- (BOOL)finalizeCompleted:(NSError **)error {
  if (![self readState:error]) return NO;
  id coordinator = _manifest[@"progress"][@"coordinator"];
  if (![coordinator isKindOfClass:NSDictionary.class] || ![coordinator[@"phase"] isEqual:@"complete"])
    return HGIFail(error, EPERM, @"Only a complete coordinator can be finalized");
  if (![_manifest[@"finalized"] boolValue]) {
    NSMutableDictionary *done = [_manifest mutableCopy];
    done[@"finalized"] = @YES;
    if (![self publish:done error:error]) return NO;
  }
  if (![self cleanupRecordedArtifacts:error] ||
      ![HoliGitIntegrationJournal hasFinalizedOwnershipInDirectory:_directoryFD base:_baseFD manifest:_manifest commit:_commit error:error] ||
      ![self validateFence:error]) return NO;
  // The original completion checkpoint must still see the old strict layout.
  // The coordinator delegates this event here, before the manifest is moved.
  if (_checkpoint) _checkpoint(@"finalized", @"");
  if (![self validateFence:error] ||
      ![HoliGitIntegrationJournal hasFinalizedOwnershipInDirectory:_directoryFD base:_baseFD manifest:_manifest commit:_commit error:error]) return NO;
  _proofFD = openat(_directoryFD, "manifest.json", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (_proofFD < 0 || fstat(_proofFD, &_proofIdentity) || !S_ISREG(_proofIdentity.st_mode) ||
      _proofIdentity.st_nlink != 1 || _proofIdentity.st_size > 65536 || flock(_proofFD, LOCK_EX | LOCK_NB))
    return HGIFail(error, EBUSY, @"Finalized manifest lease unavailable or outside recovery bounds");
  NSData *proofBytes = nil;
  NSDictionary *m = HGIStableManifest(_proofFD, _directoryFD, "manifest.json", &proofBytes, error);
  _proofBytes = proofBytes;
  if (![m isEqual:_manifest])
    return HGIFail(error, EPERM, @"Finalized manifest changed before transfer");
  if (![self reclamationState:error]) return NO;
  [self reclamationCheckpoint:@"journal-reclaim-ready" path:[HGIBaseName(_commit) stringByAppendingPathComponent:_transactionPath.lastPathComponent]];
  struct stat st;
  if (![self validateFence:error] ||
      ![HoliGitIntegrationJournal hasFinalizedOwnershipInDirectory:_directoryFD base:_baseFD manifest:_manifest commit:_commit error:error] ||
      ![HGIStableManifest(_proofFD, _directoryFD, "manifest.json", NULL, error) isEqual:_manifest] ||
      fstatat(_gitFD, HGIProofName(_commit).fileSystemRepresentation, &st, AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT)
    return HGIFail(error, EPERM, @"Reclamation slot or finalized ownership changed");
  if (renameatx_np(_directoryFD, "manifest.json", _gitFD, HGIProofName(_commit).fileSystemRepresentation, RENAME_EXCL))
    return HGIFail(error, errno, @"Exclusive proof transfer failed; evidence retained");
  [self reclamationCheckpoint:@"journal-proof-moved" path:HGIProofName(_commit)];
  return [self retireReclamation:error];
}
@end
