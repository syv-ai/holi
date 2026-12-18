#import <Foundation/Foundation.h>
#import "HoliNativeGit.h"
#import "HoliManagedIdentity.h"
#import <unistd.h>
#import <signal.h>

#import <dlfcn.h>
#import <sys/stat.h>

static volatile sig_atomic_t released = 0;
static void releaseCheckpoint(int signalNumber) { (void)signalNumber; released = 1; }

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc != 3 && argc != 4) return 2;
    NSString *root = [NSString stringWithUTF8String:argv[1]];
    NSString *action = [NSString stringWithUTF8String:argv[2]];
    NSString *endpoint = @"https://127.0.0.1:1/fixture/vault.git";
    NSError *error = nil;
    NSDictionary *options = nil, *observer = nil;
    if (argc == 4) {
      NSData *config = [[NSString stringWithUTF8String:argv[3]] dataUsingEncoding:NSUTF8StringEncoding];
      options = [NSJSONSerialization JSONObjectWithData:config options:0 error:&error];
      if (![options isKindOfClass:NSDictionary.class] ||
          (options[@"identity"] && ![options[@"identity"] isKindOfClass:NSDictionary.class]) ||
          (options[@"metadata"] && ![options[@"metadata"] isKindOfClass:NSDictionary.class])) return 2;
      if (options[@"phase"]) {
        observer = options;
        if (![observer[@"phase"] isKindOfClass:NSString.class] ||
            (observer[@"path"] && ![observer[@"path"] isKindOfClass:NSString.class]) ||
            ![observer[@"occurrence"] isKindOfClass:NSNumber.class] ||
            [observer[@"occurrence"] integerValue] < 1 ||
            ![@[@"interrupt", @"hold"] containsObject:observer[@"mode"]]) return 2;
      }
    }
    size_t (*observedReads)(void) = NULL;
    if (options[@"protectedPath"]) {
      void (*observeReads)(dev_t, ino_t) = dlsym(RTLD_DEFAULT, "holiObserveReads");
      observedReads = dlsym(RTLD_DEFAULT, "holiObservedReads");
      if (!observeReads || !observedReads) return 2;
      struct stat st;
      if (lstat([options[@"protectedPath"] fileSystemRepresentation],&st)) return 2;
      observeReads(st.st_dev, st.st_ino);
    }
    struct sigaction releaseAction = {0};
    releaseAction.sa_handler = releaseCheckpoint;
    sigemptyset(&releaseAction.sa_mask);
    if (sigaction(SIGUSR1, &releaseAction, NULL)) return 2;
    __block NSUInteger occurrences = 0;
    HoliGitIntegrationCheckpoint checkpoint = ^(NSString *phase, NSString *path) {
      if ([action isEqual:@"interrupt"] && [phase isEqual:@"staged"]) _exit(86);
      if (!observer || ![phase isEqual:observer[@"phase"]] ||
          (observer[@"path"] && ![path isEqual:observer[@"path"]])) return;
      if (++occurrences != [observer[@"occurrence"] unsignedIntegerValue]) return;
      NSDictionary *event = @{@"phase":phase, @"path":path, @"occurrence":@(occurrences)};
      NSData *bytes = [NSJSONSerialization dataWithJSONObject:event options:NSJSONWritingSortedKeys error:nil];
      puts([[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding].UTF8String);
      fflush(stdout);
      if ([observer[@"mode"] isEqual:@"interrupt"]) _exit(86);
      sigset_t blocked, previous;
      sigemptyset(&blocked);
      sigaddset(&blocked, SIGUSR1);
      sigprocmask(SIG_BLOCK, &blocked, &previous);
      while (!released) sigsuspend(&previous);
      sigprocmask(SIG_SETMASK, &previous, NULL);
    };
    HoliNativeGit *native = [[HoliNativeGit alloc] initWithOwner:@"fixture"
      repositoryName:@"vault" endpoint:endpoint error:&error];
    if (!native) { fprintf(stderr, "%s\n", error.description.UTF8String); return 2; }
    __block BOOL mutated = NO;
    HoliGitIntegrationAuthorizer authorize = ^NSArray *(NSDictionary *plan) {
      for (NSString *key in @[@"oldEntries", @"newEntries", @"baseEntries", @"incomingEntries"]) {
        NSDictionary *entries = plan[key];
        if (![entries isKindOfClass:NSDictionary.class]) continue;
        for (NSString *path in entries) {
          if (options[@"denyPath"] && [path isEqual:options[@"denyPath"]]) return nil;
        }
      }
      if ([action hasPrefix:@"merge-"]) checkpoint(@"inspection-authorization",options[@"path"] ?: @"");
      NSDictionary *mutation = options[@"mutation"];
      NSDictionary *entries = plan[@"newEntries"];
      NSDictionary *candidate = entries[mutation[@"trigger"] ?: @""];
      BOOL metadata = candidate && !candidate[@"oid"];
      BOOL ready = [mutation[@"when"] isEqual:@"metadata"] ? metadata : (candidate && candidate[@"oid"] && [plan[@"oldEntries"] count] == 0);
      if (mutation && !mutated && ready) {
        mutated = YES;
        NSString *path = [root stringByAppendingPathComponent:mutation[@"path"]];
        if ([mutation[@"kind"] isEqual:@"write"]) [@"racing bytes\n" writeToFile:path atomically:NO encoding:NSUTF8StringEncoding error:nil];
        if ([mutation[@"kind"] isEqual:@"delete"]) [[NSFileManager defaultManager] removeItemAtPath:path error:nil];
        if ([mutation[@"kind"] isEqual:@"swap"]) {
          rename(path.fileSystemRepresentation,[[path stringByAppendingString:@".held"] fileSystemRepresentation]);
          symlink([mutation[@"target"] fileSystemRepresentation],path.fileSystemRepresentation);
        }
      }
      return plan[@"requiredPaths"];
    };
    @try {
      id result = nil;
      if ([action isEqual:@"canonical"]) {
        result = [native canonicalRoot:root error:&error];
      } else if ([action isEqual:@"candidates"]) {
        result = [native workingCopyCandidates:root error:&error];
      } else if ([action isEqual:@"authorize"]) {
        result = @([native authorizeWorkingCopyPath:options[@"path"] root:root error:&error]);
      } else if ([action isEqual:@"status"]) {
        result = [native workingCopyStatus:options[@"paths"] root:root error:&error];
      } else if ([action isEqual:@"binding"]) {
        result = [[HoliManagedIdentity new] readIdentityAtRoot:root error:&error];
      } else if ([action isEqual:@"pending"]) {
        result = @([native integrationRecoveryPending:root error:&error]);
      } else if ([action isEqual:@"merge-status"]) {
        result = [native retainedMergeStatus:root error:&error];
      } else if ([action isEqual:@"merge-read-side"]) {
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:options[@"identity"] options:0 error:&error];
        NSString *identity = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        result = [native readRetainedMergeSide:root identity:identity mergeId:options[@"mergeId"] path:options[@"path"] side:options[@"side"] authorize:authorize error:&error];
      } else if ([action isEqual:@"merge-capture-result"]) {
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:options[@"identity"] options:0 error:&error];
        NSString *identity = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        result = [native captureRetainedMergeResult:root identity:identity mergeId:options[@"mergeId"] policy:^NSInteger(NSString *path) {
          return [path.lowercaseString isEqual:@".env"] ? 0 : 1;
        } authorize:authorize error:&error];
      } else if ([action isEqual:@"recover"]) {
        result = @([native recoverIntegration:root authorize:authorize checkpoint:checkpoint error:&error]);
      } else {
        NSDictionary *expected = options[@"identity"];
        if (!expected) {
          HoliManagedIdentity *store = [HoliManagedIdentity new];
          NSDictionary *identity = [store readIdentityAtRoot:root error:&error];
          if (!identity) {
            error = nil;
            identity = [store createIdentityAtRoot:root remote:@"fixture/vault"
              branch:options[@"fixtureBranch"] ?: @"main" endpoint:endpoint error:&error];
          }
          if (!identity) { fprintf(stderr, "%s\n", error.description.UTF8String); return 2; }
          expected = @{
            @"remote":identity[@"remote"], @"branch":identity[@"branch"], @"nativeId":identity[@"nativeId"]
          };
        }
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:expected options:0 error:&error];
        NSString *json = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        if ([action isEqual:@"acknowledge"]) {
          NSData *manifest = [NSJSONSerialization dataWithJSONObject:options[@"resultEntries"] ?: @{} options:0 error:&error];
          NSString *entries = [[NSString alloc] initWithData:manifest encoding:NSUTF8StringEncoding];
          result = [native acknowledgeRetainedMerge:root identity:json mergeId:options[@"mergeId"] resultEntries:entries policy:^NSInteger(NSString *path) {
            return [path.lowercaseString isEqual:@".env"] ? 0 : 1;
          } authorize:authorize checkpoint:checkpoint error:&error];
        } else if ([action isEqual:@"complete"]) {
          NSData *bytes = [NSJSONSerialization dataWithJSONObject:options[@"metadata"] ?: @{} options:0 error:&error];
          NSString *metadata = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
          result = [native completeRetainedMerge:root identity:json mergeId:options[@"mergeId"] acknowledgmentId:options[@"acknowledgmentId"] metadata:metadata policy:^NSInteger(NSString *path) {
            return [path.lowercaseString isEqual:@".env"] ? 0 : 1;
          } authorize:authorize checkpoint:checkpoint error:&error];
        } else if ([action isEqual:@"abort"]) {
          result = @([native abortRetainedMerge:root identity:json mergeId:options[@"mergeId"] authorize:authorize checkpoint:checkpoint error:&error]);
        } else if ([action isEqual:@"tree"]) {
          result = [native prepareWorkingCopyTree:root remote:expected[@"remote"] branch:expected[@"branch"] policy:^NSInteger(NSString *path) { return 1; } error:&error];
        } else if ([action isEqual:@"commit"]) {
          NSString *metadata = @"{\"message\":\"ordinary commit\",\"author\":{\"name\":\"Fixture\",\"email\":\"fixture@example.invalid\"}}";
          result = [native commitWorkingCopy:root remote:expected[@"remote"] branch:expected[@"branch"] policy:^NSInteger(NSString *path) { return 1; } metadata:metadata expectedNativeId:nil checkpoint:checkpoint error:&error];
        } else if ([action isEqual:@"identity"]) {
          result = [native managedIdentity:root error:&error];
        } else if ([action isEqual:@"committed-head"] || [action isEqual:@"committed-history"]) {
          result = [native committedEntries:root history:[action isEqual:@"committed-history"] error:&error];
        } else {
          NSString *metadata = nil;
          if (options[@"metadata"]) {
            NSData *metadataBytes = [NSJSONSerialization dataWithJSONObject:options[@"metadata"] options:0 error:&error];
            metadata = [[NSString alloc] initWithData:metadataBytes encoding:NSUTF8StringEncoding];
          }
          if ([action isEqual:@"prepare"]) {
            NSDictionary *plan = [native integrationPlan:root identity:expected[@"remote"] error:&error];
            NSArray *paths = plan ? authorize(plan) : nil;
            NSDictionary *prepared = paths ? [native prepareIntegration:root plan:plan authorizedPaths:paths metadata:metadata error:&error] : nil;
            if (prepared) result = @{ @"plan":prepared[@"plan"], @"changes":prepared[@"changes"],
              @"newIndex":[prepared[@"newIndex"] base64EncodedStringWithOptions:0] };
          } else {
            result = [native integrateManaged:root identity:json metadata:metadata authorize:authorize
              checkpoint:checkpoint error:&error];
          }
        }
      }
      NSMutableDictionary *output = [@{
        @"result":result ?: NSNull.null,
        @"error":error ? @{
          @"domain":error.domain, @"code":@(error.code), @"message":error.localizedDescription,
          @"underlying":[error.userInfo[NSUnderlyingErrorKey] description] ?: @"",
          @"recoveryNeeded":error.userInfo[@"recoveryNeeded"] ?: @NO
        } : NSNull.null
      } mutableCopy];
      if (options[@"protectedPath"]) output[@"protectedReads"] = @(observedReads());
      NSData *bytes = [NSJSONSerialization dataWithJSONObject:output options:NSJSONWritingSortedKeys error:nil];
      puts([[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding].UTF8String);
      return 0;
    } @catch (NSException *exception) {
      fprintf(stderr, "%s: %s\n%s\n", exception.name.UTF8String, exception.reason.UTF8String,
        exception.callStackSymbols.description.UTF8String);
      return 99;
    }
  }
}
