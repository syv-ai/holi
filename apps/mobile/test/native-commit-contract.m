#import <Foundation/Foundation.h>
#import <CoreFoundation/CoreFoundation.h>
#import <string.h>
#import "../App_Resources/iOS/src/HoliNativeGit.h"

static NSDictionary<NSString *, NSNumber *> *ReadPolicy(NSString *file) {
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

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 7 || strcmp(argv[1], "commit-working-copy") != 0) {
      fprintf(stderr, "usage: driver commit-working-copy ROOT REMOTE BRANCH METADATA_JSON POLICY_FILE\n");
      return 2;
    }
    NSString *root = [NSString stringWithUTF8String:argv[2]];
    NSString *remote = [NSString stringWithUTF8String:argv[3]];
    NSString *branch = [NSString stringWithUTF8String:argv[4]];
    NSString *json = [NSString stringWithUTF8String:argv[5]];
    NSData *metadataData = [json dataUsingEncoding:NSUTF8StringEncoding];
    id metadata = metadataData ? [NSJSONSerialization JSONObjectWithData:metadataData options:0 error:nil] : nil;
    if (![metadata isKindOfClass:NSDictionary.class]) {
      fprintf(stderr, "invalid metadata\n");
      return 2;
    }
    NSString *policyFile = [NSString stringWithUTF8String:argv[6]];
    NSDictionary<NSString *, NSNumber *> *policy = policyFile ? ReadPolicy(policyFile) : nil;
    if (!policy) {
      fprintf(stderr, "invalid policy inventory\n");
      return 2;
    }
    HoliNativeGit *native = [[HoliNativeGit alloc] init];
    if (![native respondsToSelector:@selector(commitWorkingCopy:remote:branch:policy:metadata:checkpoint:error:)]) {
      fprintf(stderr, "native commit selector is not implemented\n");
      return 1;
    }
    NSError *error = nil;
    NSDictionary *result = [native commitWorkingCopy:root remote:remote branch:branch
          policy:^NSInteger(NSString *path) {
            NSNumber *decision = path ? policy[path] : nil;
            return decision ? decision.integerValue : -1;
          } metadata:json checkpoint:nil error:&error];
    NSData *output = result ? [NSJSONSerialization dataWithJSONObject:result options:0 error:&error] : nil;
    if (!output) {
      fprintf(stderr, "%s\n", error.localizedDescription.UTF8String ?: "native commit failed");
      return 1;
    }
    puts([[NSString alloc] initWithData:output encoding:NSUTF8StringEncoding].UTF8String);
    return 0;
  }
}
