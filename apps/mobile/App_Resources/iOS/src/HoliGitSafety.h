#import "HoliNativeGit.h"
#import "HoliGitSnapshot.h"
#import <git2.h>
#import <CoreFoundation/CoreFoundation.h>
#import <limits.h>
#import <string.h>

// Journal root/artifact identifiers are canonical decimal strings so crossing
// JSON/JavaScript never rounds an inode. Live stat witnesses use integer
// NSNumbers. Accept neither booleans, floating point, signs nor partial parses.
static inline BOOL HNGParseUnsigned(id value, unsigned long long maximum, unsigned long long *result) {
  unsigned long long parsed = 0;
  if ([value isKindOfClass:NSString.class]) {
    NSUInteger length = [value length];
    if (!length || length > 20 || (length > 1 && [value characterAtIndex:0] == '0')) return NO;
    for (NSUInteger i = 0; i < length; i++) {
      unichar c = [value characterAtIndex:i];
      if (c < '0' || c > '9') return NO;
      unsigned int digit = c - '0';
      if (parsed > maximum / 10 || (parsed == maximum / 10 && digit > maximum % 10)) return NO;
      parsed = parsed * 10 + digit;
    }
  } else if ([value isKindOfClass:NSNumber.class] && CFGetTypeID((__bridge CFTypeRef)value) != CFBooleanGetTypeID()) {
    const char *type = [value objCType];
    if (!type || strlen(type) != 1) return NO;
    if (strchr("csilq", type[0])) {
      long long signedValue = [value longLongValue];
      if (signedValue < 0) return NO;
      parsed = (unsigned long long)signedValue;
    } else if (strchr("CSILQ", type[0])) parsed = [value unsignedLongLongValue];
    else return NO;
    if (parsed > maximum) return NO;
  } else return NO;
  if (result) *result = parsed;
  return YES;
}
static inline BOOL HNGUnsignedMatches(id value, unsigned long long expected) {
  unsigned long long parsed;
  return HNGParseUnsigned(value, ULLONG_MAX, &parsed) && parsed == expected;
}

// Internal native working-copy implementation seam; never exposed through IPC.
void HNGError(NSError **error, int code);
NSError *HNGPathError(int code, NSString *message);
BOOL HNGPathParts(NSString *path, NSArray<NSString *> **parts);
int HNGOpenParent(int rootFD, NSArray<NSString *> *parts);
BOOL HNGVerifyTrackedIntegrationFiles(NSString *root, NSDictionary *entries, NSError **error);
@interface HoliNativeGit (WorkingCopySnapshot)
- (git_repository *)openSafeRepository:(NSString *)root snapshot:(HoliGitSnapshot **)snapshot error:(NSError **)error;
@end

NSSet<NSString *> *HNGLooseObjects(NSString *snapshot);
BOOL HNGInstallTreeObjects(NSString *snapshot, NSSet *before, int rootFD, int gitFD, git_repository *repo, NSError **error);
NSDictionary *HNGCommitMetadata(id json);

BOOL HNGVerifyResultTree(git_repository *repo, NSString *oidText, NSDictionary *entries, NSError **error);
BOOL HNGVerifyCommitTree(git_repository *repo, NSString *oidText, NSDictionary *entries, NSError **error);
