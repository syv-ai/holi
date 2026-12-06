#import "HoliGitSafety.h"

NS_ASSUME_NONNULL_BEGIN

// Private retained transaction state for the native commit coordinator. Never
// expose this interface through the application or IPC API.
@interface HoliPreparedGitTree : NSObject
@property(nonatomic, readonly) NSDictionary<NSString *, id> *result;
@property(nonatomic, readonly) git_repository *repository;
@property(nonatomic, readonly) NSString *snapshotPath;
- (nullable NSData *)preparedIndexBytesWithError:(NSError *_Nullable *_Nullable)error;
- (BOOL)validateWorkingCopyWithError:(NSError *_Nullable *_Nullable)error;
- (BOOL)validateOriginalMetadataWithError:(NSError *_Nullable *_Nullable)error;
- (BOOL)installNewObjectsWithError:(NSError *_Nullable *_Nullable)error;
- (BOOL)closeWithError:(NSError *_Nullable *_Nullable)error;
@end

@interface HoliNativeGit (TreePreparationInternal)
- (nullable HoliPreparedGitTree *)captureWorkingCopyTree:(NSString *)root
                                                  remote:(NSString *)remote
                                                  branch:(NSString *)branch
                                                  policy:(NSInteger (^)(NSString *))policy
                                                   error:(NSError *_Nullable *_Nullable)error;
@end

NS_ASSUME_NONNULL_END
