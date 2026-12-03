#import <Foundation/Foundation.h>
#import <signal.h>
#import <string.h>
#import "../App_Resources/iOS/src/HoliNativeGit.h"

static NSInteger CommitPathPolicy(NSString *path) {
  if ([path hasPrefix:@"/"] || [path containsString:@"\\"] ||
      [path isEqualToString:@".env"] || [path hasPrefix:@".env."] ||
      [path containsString:@".local."] || [path hasPrefix:@".secrets"] ||
      [path hasPrefix:@".git/"] || [path containsString:@"/../"] ||
      [path isEqualToString:@".."] || [path hasPrefix:@"../"])
    return 0;
  return 1;
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 6 || strcmp(argv[1], "commit-working-copy") != 0) {
      fprintf(stderr, "usage: driver commit-working-copy ROOT REMOTE BRANCH METADATA_JSON\n");
      return 2;
    }
    NSString *root = [NSString stringWithUTF8String:argv[2]];
    NSString *remote = [NSString stringWithUTF8String:argv[3]];
    NSString *branch = [NSString stringWithUTF8String:argv[4]];
    NSData *metadataData = [[NSString stringWithUTF8String:argv[5]] dataUsingEncoding:NSUTF8StringEncoding];
    NSError *error = nil;
    id metadata = [NSJSONSerialization JSONObjectWithData:metadataData options:0 error:&error];
    if (![metadata isKindOfClass:NSDictionary.class]) {
      fprintf(stderr, "invalid metadata\n");
      return 2;
    }
    NSString *json = [[NSString alloc] initWithData:metadataData encoding:NSUTF8StringEncoding];
    HoliNativeGit *native = [[HoliNativeGit alloc] init];
    NSString *killAt = NSProcessInfo.processInfo.environment[@"HOLI_COMMIT_KILL_AT"];
    HoliGitIntegrationCheckpoint checkpoint = ^(NSString *phase, NSString *path) {
      if (killAt.length && [phase isEqualToString:killAt]) {
        printf("{\"phase\":\"%s\",\"path\":\"%s\"}\\n", phase.UTF8String, path.UTF8String);
        fflush(stdout);
        raise(SIGKILL);
      }
    };
    NSDictionary *result = [native commitWorkingCopy:root remote:remote branch:branch
          policy:^NSInteger(NSString *path) { return CommitPathPolicy(path); }
          metadata:json checkpoint:checkpoint error:&error];
    if (!result) {
      fprintf(stderr, "%s\n", error.localizedDescription.UTF8String ?: "native commit failed");
      return 1;
    }
    NSData *output = [NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingFragmentsAllowed error:&error];
    puts([[NSString alloc] initWithData:output encoding:NSUTF8StringEncoding].UTF8String);
    return 0;
  }
}
