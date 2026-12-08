#import <Foundation/Foundation.h>
#import <CoreFoundation/CoreFoundation.h>
#import <git2.h>
#import "../App_Resources/iOS/src/HoliNativeGit.h"
#import "../App_Resources/iOS/src/HoliGitCancellation.h"

@interface LateCancellation : HoliGitCancellation
@property(nonatomic) BOOL armed;
@property(nonatomic) BOOL triggered;
@end
@implementation LateCancellation
- (BOOL)observeCancellation {
  self.armed = YES;
  return [super observeCancellation];
}
- (BOOL)isCancelled {
  const git_error *error = git_error_last();
  if (self.armed && error && error->klass == GIT_ERROR_SSL) {
    self.triggered = YES;
    [super cancel];
  }
  return [super isCancelled];
}
@end

static BOOL Output(NSDictionary *value) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  if (!data) return NO;
  puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
  fflush(stdout);
  return YES;
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 5) return 2;
    NSString *mode = [NSString stringWithUTF8String:argv[1]];
    NSString *root = [NSString stringWithUTF8String:argv[2]];
    NSString *endpoint = [NSString stringWithUTF8String:argv[3]];
    NSString *delayText = [NSString stringWithUTF8String:argv[4]];
    double delay = delayText.doubleValue / 1000.0;
    if (!root.length || !endpoint.length || !delayText.length) return 2;
    NSError *error = nil;
    HoliNativeGit *native = [[HoliNativeGit alloc] initWithOwner:@"owner" repositoryName:@"repo" endpoint:endpoint error:&error];
    if (!native || error) return 1;
    HoliGitCancellation *token = [mode isEqualToString:@"latecancel"] ? [[LateCancellation alloc] init] : [[HoliGitCancellation alloc] init];
    if ([mode isEqualToString:@"preabort"]) [token cancel];
    if ([mode isEqualToString:@"error"]) {
      [token cancel];
      token = [[HoliGitCancellation alloc] init];
    }
    __block BOOL settled = NO;
    __block BOOL mainCallback = NO;
    __block NSDictionary *result = nil;
    __block NSError *operationError = nil;
    __block NSUInteger ticks = 0;
    NSTimer *tick = [NSTimer scheduledTimerWithTimeInterval:0.02 repeats:YES block:^(__unused NSTimer *timer) { ticks++; }];
    NSTimer *cancel = nil;
    if ([mode isEqualToString:@"cancel"]) {
      cancel = [NSTimer scheduledTimerWithTimeInterval:delay repeats:NO block:^(__unused NSTimer *timer) { [token cancel]; }];
    }
    [native acquireAtRoot:root branch:@"main" username:nil password:nil cancellation:token completion:^(NSDictionary *value, NSError *failure) {
      mainCallback = [NSThread isMainThread];
      result = value;
      operationError = failure;
      settled = YES;
    }];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:20];
    while (!settled && [deadline timeIntervalSinceNow] > 0) {
      [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    }
    [tick invalidate];
    [cancel invalidate];
    if (!settled) return 3;
    BOOL marked = [operationError.userInfo[@"HoliGitCancelled"] boolValue];
    return Output(@{@"settled": @YES, @"mainCallback": @(mainCallback), @"ticks": @(ticks),
      @"cancelled": @(marked), @"observed": @([token wasObserved]),
      @"lateCancellationTriggered": @([token isKindOfClass:LateCancellation.class] && [(LateCancellation *)token triggered]),
      @"errorDomain": operationError.domain ?: @"", @"errorCode": @(operationError.code),
      @"hasResult": @(result != nil)}) ? 0 : 1;
  }
}
