#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
@interface HoliGitCancellation : NSObject
- (void)cancel;
- (BOOL)isCancelled;
- (BOOL)observeCancellation;
- (BOOL)wasObserved;
@end
NS_ASSUME_NONNULL_END
