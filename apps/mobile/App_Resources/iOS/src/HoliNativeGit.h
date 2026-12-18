#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

typedef NSArray<NSString *> * _Nullable (^HoliGitIntegrationAuthorizer)(NSDictionary<NSString *, id> *plan);
typedef void (^HoliGitIntegrationCheckpoint)(NSString *phase, NSString *path);

@class HoliGitCancellation;

@interface HoliNativeGit : NSObject
- (void)fetchManaged:(NSString *)root identity:(NSDictionary *)identity username:(NSString *)username password:(NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary * _Nullable result, NSError * _Nullable error))completion;
- (void)publishManaged:(NSString *)root plan:(NSDictionary *)plan username:(NSString *)username password:(NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary * _Nullable result, NSError * _Nullable error))completion;
- (void)acquireAtRoot:(NSString *)root branch:(NSString *)branch username:(nullable NSString *)username password:(nullable NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary<NSString *, id> * _Nullable result, NSError * _Nullable error))completion;
- (nullable NSDictionary<NSString *, id> *)integrateManaged:(NSString *)root identity:(NSString *)identity authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)integrateManaged:(NSString *)root identity:(NSString *)identity metadata:(nullable NSString *)metadata authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
- (BOOL)recoverIntegration:(NSString *)root authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)retainedMergeStatus:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)readRetainedMergeSide:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId path:(NSString *)path side:(NSString *)side authorize:(HoliGitIntegrationAuthorizer)authorize error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)captureRetainedMergeResult:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId policy:(NSInteger (^)(NSString *))policy authorize:(HoliGitIntegrationAuthorizer)authorize error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)completeRetainedMerge:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId acknowledgmentId:(NSString *)acknowledgmentId metadata:(NSString *)metadata policy:(NSInteger (^)(NSString *))policy authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)acknowledgeRetainedMerge:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId resultEntries:(NSString *)resultEntries policy:(NSInteger (^)(NSString *))policy authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
- (BOOL)abortRetainedMerge:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
- (BOOL)integrationRecoveryPending:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (nullable instancetype)initWithOwner:(NSString *)owner
                        repositoryName:(NSString *)repositoryName
                               endpoint:(NSString *)endpoint
                                  error:(NSError *_Nullable __autoreleasing *)error;
- (NSString *)embeddedVersion;
- (nullable NSDictionary<NSString *, id> *)managedIdentity:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)integrationPlan:(NSString *)root identity:(NSString *)identity error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary *)prepareIntegration:(NSString *)root plan:(NSDictionary *)plan authorizedPaths:(NSArray<NSString *> *)authorizedPaths error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary *)prepareIntegration:(NSString *)root plan:(NSDictionary *)plan authorizedPaths:(NSArray<NSString *> *)authorizedPaths metadata:(nullable NSString *)metadata error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)committedEntries:(NSString *)root history:(BOOL)history error:(NSError *_Nullable __autoreleasing *)error;
- (BOOL)materializeManaged:(NSString *)root plan:(NSDictionary *)plan error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSString *)canonicalRoot:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)workingCopyIdentity:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSArray<NSDictionary<NSString *, id> *> *)workingCopyCandidates:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (BOOL)authorizeWorkingCopyPath:(NSString *)path root:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSArray<NSDictionary<NSString *, id> *> *)workingCopyStatus:(NSArray<NSString *> *)paths root:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)runOperation:(NSString *)operation
                                                   root:(NSString *)root
                                                  remote:(NSString *)remote
                                               username:(nullable NSString *)username
                                               password:(nullable NSString *)password
                                                  error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)runSelectedBranchOperation:(NSString *)operation
                                                                 root:(NSString *)root
                                                               remote:(NSString *)remote
                                                                owner:(NSString *)owner
                                                             repositoryName:(NSString *)repositoryName
                                                                 branch:(NSString *)branch
                                                             username:(nullable NSString *)username
                                                             password:(nullable NSString *)password
                                                                error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary *)publishManaged:(NSString *)root plan:(NSDictionary *)plan username:(NSString *)username password:(NSString *)password error:(NSError *_Nullable __autoreleasing *)error;
@end

@interface HoliNativeGit (WorkingCopyCommit)
- (BOOL)commitRecoveryPending:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
- (BOOL)recoverCommit:(NSString *)root
               policy:(NSInteger (^)(NSString *path))policy
           checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint
                error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)commitWorkingCopy:(NSString *)root
                                                      remote:(NSString *)remote
                                                      branch:(NSString *)branch
                                                       policy:(NSInteger (^)(NSString *path))policy
                                                     metadata:(NSString *)metadataJSON
                                              expectedNativeId:(nullable NSString *)expectedNativeId
                                                   checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint
                                                        error:(NSError *_Nullable __autoreleasing *)error;
@end

@interface HoliNativeGit (TreePreparation)
- (nullable NSDictionary<NSString *, id> *)prepareWorkingCopyTree:(NSString *)root
                                                            remote:(NSString *)remote
                                                             branch:(NSString *)branch
                                                             policy:(NSInteger (^)(NSString *path))policy
                                                              error:(NSError *_Nullable __autoreleasing *)error;
@end

NS_ASSUME_NONNULL_END
