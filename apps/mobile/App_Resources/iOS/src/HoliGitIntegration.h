#import "HoliNativeGit.h"

NS_ASSUME_NONNULL_BEGIN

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

NSDictionary * _Nullable HGIRetainedMergeStatus(NSString *root, NSError **error);
NSDictionary * _Nullable HGIReadRetainedMergeSide(HoliNativeGit *native, NSString *root, NSString *identity, NSString *mergeId, NSString *path, NSString *side, HoliGitIntegrationAuthorizer authorize, NSError **error);
NSDictionary * _Nullable HGICaptureRetainedMergeResult(HoliNativeGit *native, NSString *root, NSString *identity, NSString *mergeId, NSInteger (^policy)(NSString *), HoliGitIntegrationAuthorizer authorize, NSError **error);
NSDictionary * _Nullable HGIAcknowledgeRetainedMerge(HoliNativeGit *native, NSString *root, NSString *identity, NSString *mergeId,
    NSString *resultEntries, NSInteger (^policy)(NSString *), HoliGitIntegrationAuthorizer authorize,
    HoliGitIntegrationCheckpoint _Nullable checkpoint, NSError **error);
NSDictionary * _Nullable HGICompleteRetainedMerge(HoliNativeGit *native, NSString *root, NSString *identity, NSString *mergeId,
    NSString *acknowledgmentId, NSString *metadata, NSInteger (^policy)(NSString *), HoliGitIntegrationAuthorizer authorize,
    HoliGitIntegrationCheckpoint _Nullable checkpoint, NSError **error);
BOOL HGIAbortRetainedMerge(HoliNativeGit *native, NSString *root, NSString *identity, NSString *mergeId,
    HoliGitIntegrationAuthorizer authorize, HoliGitIntegrationCheckpoint _Nullable checkpoint, NSError **error);
NS_ASSUME_NONNULL_END
