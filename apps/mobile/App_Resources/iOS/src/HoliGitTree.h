#import "HoliGitSafety.h"

// Private retained transaction state for the native commit coordinator. Never
// expose this interface through the application or IPC API.
@interface HoliPreparedGitTree : NSObject
@property(nonatomic, readonly) NSDictionary<NSString *, id> *result;
@property(nonatomic, readonly) git_repository *repository;
@property(nonatomic, readonly) NSString *snapshotPath;
- (nullable NSData *)preparedIndexBytesWithError:(NSError **)error;
- (BOOL)validateWorkingCopyWithError:(NSError **)error;
- (BOOL)validateOriginalMetadataWithError:(NSError **)error;
- (BOOL)installNewObjectsWithError:(NSError **)error;
- (BOOL)closeWithError:(NSError **)error;
@end

@interface HoliNativeGit (TreePreparationInternal)
- (nullable HoliPreparedGitTree *)captureWorkingCopyTree:(NSString *)root
                                                  remote:(NSString *)remote
                                                  branch:(NSString *)branch
                                                  policy:(NSInteger (^)(NSString *))policy
                                                   error:(NSError **)error;
@end
