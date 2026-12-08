#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// The authorizer receives JSON-safe metadata only and must return exactly the
/// plan's requiredPaths (no duplicates), or nil to deny. Blocks run synchronously.
typedef NSArray<NSString *> * _Nullable (^HoliGitIntegrationAuthorizer)(NSDictionary<NSString *, id> *plan);
/// Synchronous checkpoint: transaction phases use an empty path; file-* events
/// use vault-relative paths, lock/metadata events use .git-relative paths.
/// May terminate the process to exercise real relaunch recovery; never reenter.
typedef void (^HoliGitIntegrationCheckpoint)(NSString *phase, NSString *path);

@class HoliGitCancellation;

@interface HoliNativeGit : NSObject
- (void)acquireAtRoot:(NSString *)root branch:(NSString *)branch username:(nullable NSString *)username password:(nullable NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary<NSString *, id> * _Nullable result, NSError * _Nullable error))completion;
/// identity is JSON with exactly remote, branch and nativeId. Returns a JSON-safe
/// receipt with outcome noop, already-contained or fast-forward. Failure is nil;
/// recoveryNeeded in NSError.userInfo means retain evidence and call recovery.
- (nullable NSDictionary<NSString *, id> *)integrateManaged:(NSString *)root identity:(NSString *)identity authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)integrateManaged:(NSString *)root identity:(NSString *)identity metadata:(nullable NSString *)metadata authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
/// Offline replay only, with fresh authorization before reading working content.
/// YES means recovery/cleanup finished (also for absent storage). An interrupted
/// preparation that exposed no locks/files is abandoned, not newly integrated.
- (BOOL)recoverIntegration:(NSString *)root authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint error:(NSError *_Nullable __autoreleasing *)error;
/// Read-only; absent storage/.git/transaction directory is not pending.
/// NO with a nonnil error means unsafe/unreadable, never an all-clear.
- (nullable NSDictionary<NSString *, id> *)retainedMergeStatus:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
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
/// Metadata only, before blob access. history=NO returns HEAD's entries;
/// history=YES returns trees [{treeOid, entries}] for every unpublished commit,
/// or [] for an empty range. Authorize each tree independently, never their union.
/// Both forms retain headTarget/baseTarget and managed identity for stale checks.
/// The entire range shares 4096 commits, 32768 file entries and a 5s deadline
/// (plus a 100000-entry traversal cap, including directories).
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

// Native offline commit transaction.
@interface HoliNativeGit (WorkingCopyCommit)
/// Read-only pending probe. NO with a nonnil error means unsafe/unreadable,
/// never an all-clear.
- (BOOL)commitRecoveryPending:(NSString *)root error:(NSError *_Nullable __autoreleasing *)error;
/// Replays or safely abandons a native commit transaction. Recovery is called
/// while the caller owns the canonical-root hold; it never acquires that hold.
- (BOOL)recoverCommit:(NSString *)root
               policy:(NSInteger (^)(NSString *path))policy
           checkpoint:(nullable HoliGitIntegrationCheckpoint)checkpoint
                error:(NSError *_Nullable __autoreleasing *)error;
- (nullable NSDictionary<NSString *, id> *)commitWorkingCopy:(NSString *)root
                                                      remote:(NSString *)remote
                                                      branch:(NSString *)branch
                                                       policy:(NSInteger (^)(NSString *path))policy
                                                     metadata:(NSString *)metadataJSON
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
