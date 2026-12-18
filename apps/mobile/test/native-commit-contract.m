#import <Foundation/Foundation.h>
#import <CoreFoundation/CoreFoundation.h>
#import <string.h>
#import <unistd.h>
#import "../App_Resources/iOS/src/HoliNativeGit.h"

static NSDictionary<NSString *, NSNumber *> *ReadPolicy(NSString *file) {
  if (!file.length) return nil;
  NSData *data = [NSData dataWithContentsOfFile:file options:NSDataReadingMappedIfSafe error:nil];
  if (!data || data.length > 4 * 1024 * 1024) return nil;
  id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![parsed isKindOfClass:NSDictionary.class] || [parsed count] > 30000) return nil;
  for (NSString *path in parsed) {
    if (![path isKindOfClass:NSString.class] || !path.length ||
        [path lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 4096) return nil;
    id value = parsed[path];
    if (![value isKindOfClass:NSNumber.class] ||
        CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID() ||
        !([value isEqualToNumber:@(-1)] || [value isEqualToNumber:@0] || [value isEqualToNumber:@1]))
      return nil;
  }
  return parsed;
}

static int Failed(NSError *error) {
  fprintf(stderr, "%s\n", error.localizedDescription.UTF8String ?: "native operation failed");
  return 1;
}
static BOOL Output(NSDictionary *value) {
  NSData *bytes = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  if (!bytes) return NO;
  puts([[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding].UTF8String);
  fflush(stdout);
  return YES;
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc < 3 || argc > 10) return 2;
    NSString *action = [NSString stringWithUTF8String:argv[1]];
    NSString *root = [NSString stringWithUTF8String:argv[2]];
    BOOL commit = [action isEqualToString:@"commit"];
    BOOL recover = [action isEqualToString:@"recover"];
    BOOL pending = [action isEqualToString:@"pending"];
    if (!root || !(commit ? (argc >= 7 && argc <= 10) :
                   recover ? (argc == 4 || argc == 5) : pending && argc == 3)) return 2;
    HoliNativeGit *native = [[HoliNativeGit alloc] init];
    NSError *error = nil;
    NSString *endpoint = NSProcessInfo.processInfo.environment[@"HOLI_NATIVE_COMMIT_ENDPOINT"];
    if (commit && endpoint.length) {
      NSArray<NSString *> *parts = [[NSString stringWithUTF8String:argv[3]] componentsSeparatedByString:@"/"];
      if (parts.count != 2) return 2;
      native = [[HoliNativeGit alloc] initWithOwner:parts[0] repositoryName:parts[1] endpoint:endpoint error:&error];
      if (!native || error) return Failed(error);
    }
    if (pending) {
      if (![native respondsToSelector:@selector(commitRecoveryPending:error:)]) {
        fprintf(stderr, "native pending selector is not implemented\n"); return 1;
      }
      BOOL result = [native commitRecoveryPending:root error:&error];
      if (error) return Failed(error);
      return Output(@{@"pending": @(result)}) ? 0 : 1;
    }
    int commitOption = 7;
    NSString *expectedNativeId = nil;
    if (commit && argc > 7 && !strcmp(argv[7], "--expected-native-id")) {
      if (argc < 9) return 2;
      expectedNativeId = [NSString stringWithUTF8String:argv[8]];
      commitOption = 9;
    }
    NSString *checkpointJSON = (commit && argc > commitOption) || (recover && argc == 5) ?
        [NSString stringWithUTF8String:argv[argc - 1]] : nil;
    if (commit && argc != commitOption && argc != commitOption + 1) return 2;
    id config = checkpointJSON ? [NSJSONSerialization JSONObjectWithData:
        [checkpointJSON dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil] : nil;
    if (checkpointJSON && (![config isKindOfClass:NSDictionary.class] ||
        ![config[@"phase"] isKindOfClass:NSString.class] ||
        ![@[@"interrupt", @"hold"] containsObject:config[@"mode"]] ||
        (config[@"path"] && ![config[@"path"] isKindOfClass:NSString.class]))) return 2;
    HoliGitIntegrationCheckpoint checkpoint = ^(NSString *phase, NSString *path) {
      if (!config || ![phase isEqualToString:config[@"phase"]]) return;
      if (config[@"path"] && ![config[@"path"] isEqualToString:path]) return;
      if (!Output(@{@"checkpoint": phase, @"path": path ?: @""})) _exit(2);
      if ([config[@"mode"] isEqualToString:@"interrupt"]) _exit(86);
      if (getchar() != '\n') _exit(2);
    };
    NSDictionary *policy = ReadPolicy([NSString stringWithUTF8String:argv[recover ? 3 : 6]]);
    if (!policy) { fprintf(stderr, "invalid policy inventory\n"); return 2; }
    NSInteger (^authorize)(NSString *) = ^NSInteger(NSString *path) {
      NSNumber *decision = path ? policy[path] : nil;
      return decision ? decision.integerValue : -1;
    };
    if (recover) {
      if (![native respondsToSelector:@selector(recoverCommit:policy:checkpoint:error:)]) {
        fprintf(stderr, "native recovery selector is not implemented\n"); return 1;
      }
      BOOL result = [native recoverCommit:root policy:authorize checkpoint:checkpoint error:&error];
      if (!result || error) return Failed(error);
      return Output(@{@"recovered": @YES}) ? 0 : 1;
    }
    NSString *remote = [NSString stringWithUTF8String:argv[3]];
    NSString *branch = [NSString stringWithUTF8String:argv[4]];
    NSString *json = [NSString stringWithUTF8String:argv[5]];
    id metadata = json ? [NSJSONSerialization JSONObjectWithData:
        [json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil] : nil;
    if (![metadata isKindOfClass:NSDictionary.class]) return 2;
    if (![native respondsToSelector:@selector(commitWorkingCopy:remote:branch:policy:metadata:expectedNativeId:checkpoint:error:)]) {
      fprintf(stderr, "native commit selector is not implemented\n"); return 1;
    }
    NSDictionary *result = [native commitWorkingCopy:root remote:remote branch:branch
        policy:authorize metadata:json expectedNativeId:expectedNativeId checkpoint:checkpoint error:&error];
    if (!result || error) return Failed(error);
    return Output(result) ? 0 : 1;
  }
}
