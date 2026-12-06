#import "HoliNativeGit.h"

NS_ASSUME_NONNULL_BEGIN

// Internal coordinator seam. Only the explicit facade operations enable mutation.
NSDictionary * _Nullable HGIIntegrateManaged(HoliNativeGit *native, NSString *root,
    NSString *identity, HoliGitIntegrationAuthorizer authorize,
    HoliGitIntegrationCheckpoint _Nullable checkpoint, NSError **error);
NSDictionary * _Nullable HGIIntegrateManagedWithMetadata(HoliNativeGit *native, NSString *root,
    NSString *identity, NSString * _Nullable metadata, HoliGitIntegrationAuthorizer authorize,
    HoliGitIntegrationCheckpoint _Nullable checkpoint, NSError **error);
BOOL HGIRecoverIntegration(HoliNativeGit *native, NSString *root,
    HoliGitIntegrationAuthorizer authorize,
    HoliGitIntegrationCheckpoint _Nullable checkpoint, NSError **error);
BOOL HGIIntegrationRecoveryPending(NSString *root, NSError **error);

NS_ASSUME_NONNULL_END
