#import "HoliGitCancellation.h"
#import <stdatomic.h>

@implementation HoliGitCancellation {
  atomic_bool _cancelled;
  atomic_bool _observed;
}
- (instancetype)init {
  if ((self = [super init])) {
    atomic_init(&_cancelled, false);
    atomic_init(&_observed, false);
  }
  return self;
}
- (void)cancel {
  atomic_store_explicit(&_cancelled, true, memory_order_release);
}
- (BOOL)isCancelled {
  return atomic_load_explicit(&_cancelled, memory_order_acquire);
}
- (BOOL)observeCancellation {
  if (![self isCancelled]) return NO;
  atomic_store_explicit(&_observed, true, memory_order_release);
  return YES;
}
- (BOOL)wasObserved {
  return atomic_load_explicit(&_observed, memory_order_acquire);
}
@end
