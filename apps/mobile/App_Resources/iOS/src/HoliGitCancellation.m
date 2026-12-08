#import "HoliGitCancellation.h"
#import <stdatomic.h>

@implementation HoliGitCancellation {
  atomic_bool _cancelled;
}
- (void)cancel {
  atomic_store_explicit(&_cancelled, true, memory_order_release);
}
- (BOOL)isCancelled {
  return atomic_load_explicit(&_cancelled, memory_order_acquire);
}
@end
