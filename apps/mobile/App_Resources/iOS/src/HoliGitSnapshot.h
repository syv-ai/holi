#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface HoliGitSnapshot : NSObject
@property(nonatomic, copy, readonly) NSString *path;
- (nullable instancetype)initWithRoot:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (void)close;
- (BOOL)closeWithError:(NSError **)error;
@end

NS_ASSUME_NONNULL_END
