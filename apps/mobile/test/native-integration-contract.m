#import <Foundation/Foundation.h>
#import "HoliNativeGit.h"
#import "HoliManagedIdentity.h"
#import <unistd.h>

// Run only against the runner's disposable, offline repositories. All integration
// and recovery work crosses the same exported interface as the iOS adapter.
int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc != 3) return 2;
    NSString *root = [NSString stringWithUTF8String:argv[1]];
    NSString *action = [NSString stringWithUTF8String:argv[2]];
    NSString *endpoint = @"https://127.0.0.1:1/fixture/vault.git";
    NSError *error = nil;
    HoliNativeGit *native = [[HoliNativeGit alloc] initWithOwner:@"fixture"
      repositoryName:@"vault" endpoint:endpoint error:&error];
    if (!native) { fprintf(stderr, "%s\n", error.description.UTF8String); return 2; }
    HoliGitIntegrationAuthorizer authorize = ^NSArray *(NSDictionary *plan) {
      return plan[@"requiredPaths"];
    };
    @try {
      id result = nil;
      if ([action isEqual:@"pending"]) {
        result = @([native integrationRecoveryPending:root error:&error]);
      } else if ([action isEqual:@"recover"]) {
        result = @([native recoverIntegration:root authorize:authorize checkpoint:nil error:&error]);
      } else {
        HoliManagedIdentity *store = [HoliManagedIdentity new];
        NSDictionary *identity = [store readIdentityAtRoot:root error:&error];
        if (!identity) {
          error = nil;
          identity = [store createIdentityAtRoot:root remote:@"fixture/vault"
            branch:@"main" endpoint:endpoint error:&error];
        }
        if (!identity) { fprintf(stderr, "%s\n", error.description.UTF8String); return 2; }
        NSDictionary *expected = @{
          @"remote":identity[@"remote"], @"branch":identity[@"branch"], @"nativeId":identity[@"nativeId"]
        };
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:expected options:0 error:&error];
        NSString *json = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        if (![native managedIdentity:root error:&error]) {
          fprintf(stderr, "managedIdentity: %s\n", error.description.UTF8String);
          return 2;
        }
        if ([action isEqual:@"committed-head"] || [action isEqual:@"committed-history"]) {
          result = [native committedEntries:root history:[action isEqual:@"committed-history"] error:&error];
        } else {
          result = [native integrateManaged:root identity:json authorize:authorize
            checkpoint:^(NSString *phase, NSString *path) {
              if ([action isEqual:@"interrupt"] && [phase isEqual:@"staged"]) _exit(86);
            } error:&error];
        }
      }
      NSDictionary *output = @{
        @"result":result ?: NSNull.null,
        @"error":error ? @{
          @"domain":error.domain, @"code":@(error.code), @"message":error.localizedDescription,
          @"underlying":[error.userInfo[NSUnderlyingErrorKey] description] ?: @"",
          @"recoveryNeeded":error.userInfo[@"recoveryNeeded"] ?: @NO
        } : NSNull.null
      };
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
