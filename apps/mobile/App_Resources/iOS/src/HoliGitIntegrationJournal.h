#import <Foundation/Foundation.h>
#import <sys/stat.h>

NS_ASSUME_NONNULL_BEGIN

// All native mutations on one checkout share the retained .git directory's
// kernel lease. No lock name is created or repaired by this interface.
@interface HoliGitMutationLease : NSObject
+ (nullable instancetype)acquireAtRoot:(NSString *)root absent:(BOOL * _Nullable)absent error:(NSError **)error;
- (BOOL)validateGitFD:(int)gitFD error:(NSError **)error;
@end

@interface HoliGitIntegrationJournal : NSObject
/// Optional synchronous observation only; never supplies recovery authority.
/// Artifact paths are relative to .git; transaction phases use an empty path.
@property(nonatomic, copy, nullable) void (^checkpoint)(NSString *phase, NSString *path);
@property(nonatomic, readonly) NSString *transactionPath;
@property(nonatomic, readonly) int rootFD;
@property(nonatomic, readonly) int gitFD;
@property(nonatomic, readonly) int transactionFD;
/// Re-fences the retained root, .git, transaction base, transaction and lease
/// against their current names. Call before every destructive filesystem step.
- (BOOL)validateFence:(NSError **)error;
- (BOOL)validateOwnedEntries:(NSDictionary<NSString *, NSDictionary *> *)entries error:(NSError **)error;
/// Replaces only mutable progress fields; identity, plan and artifact ownership
/// are immutable. The updated state is fsync-published before returning.
- (BOOL)replaceProgress:(NSDictionary *)progress error:(NSError **)error;
- (nullable instancetype)createAtRoot:(NSString *)root
                                lease:(HoliGitMutationLease *)lease
                               remote:(NSString *)remote
                               branch:(NSString *)branch
                             nativeId:(nullable NSString *)nativeId
                                 plan:(NSData *)plan
                                error:(NSError **)error;
- (nullable instancetype)openAtPath:(NSString *)path lease:(HoliGitMutationLease *)lease error:(NSError **)error;
/// Commit has its own fixed namespace and may have no acquisition record.
- (nullable instancetype)createCommitAtRoot:(NSString *)root
                                      lease:(HoliGitMutationLease *)lease
                                 checkpoint:(nullable void (^)(NSString *phase, NSString *path))checkpoint
                                      rootFD:(int)rootFD
                                       gitFD:(int)gitFD
                                      remote:(NSString *)remote
                                      branch:(NSString *)branch
                                    nativeId:(nullable NSString *)nativeId
                                        plan:(NSData *)plan
                                       error:(NSError **)error;
- (nullable instancetype)openCommitAtPath:(NSString *)path lease:(nullable HoliGitMutationLease *)lease error:(NSError **)error;
/// Empty inventory means absent; transfers are represented by a proof, not a path.
+ (nullable NSDictionary *)commitInventoryAtRoot:(NSString *)root error:(NSError **)error;
+ (BOOL)resumeCommitReclamationAtRoot:(NSString *)root
                                lease:(HoliGitMutationLease *)lease
                    checkpoint:(nullable void (^)(NSString *phase, NSString *path))checkpoint
                         error:(NSError **)error;
/// The immutable artifacts list retains ownership records after cleanup;
/// artifactProgress maps each name to writing, ready, cleanup or cleaned.
/// Unowned or incomplete bootstrap metadata is retained and refused on open.
- (nullable NSDictionary *)readState:(NSError **)error;
- (BOOL)replaceState:(NSDictionary *)state error:(NSError **)error;
/// Records the inode before making it visible, then installs exclusively.
/// The record must permit absence until installation completes.
- (BOOL)stageOwned:(NSString *)name
            parent:(int)parent
              mode:(mode_t)mode
             bytes:(nullable NSData *)bytes
            record:(BOOL (^)(struct stat owner))record
             error:(NSError **)error;
/// Retrying the same image reconstructs only its recorded, unready inode.
/// Ready images are immutable; unknown, replaced and linked entries are refused.
- (BOOL)writeArtifact:(NSData *)data named:(NSString *)name error:(NSError **)error;
- (BOOL)cleanupRecordedArtifacts:(NSError **)error;
- (nullable NSData *)readArtifactNamed:(NSString *)name error:(NSError **)error;
/// Completes artifact cleanup and durably reclaims the entire owned transaction.
/// Transfers the active manifest to a fixed Git proof slot before deleting leaves.
- (BOOL)finalizeCompleted:(NSError **)error;
/// Read-only completion evidence: both owned manifest slots and namespace
/// identities must match; every recorded artifact must be cleaned and absent,
/// and no unknown entries may remain. Does not acquire a lease or replay.
+ (BOOL)hasFinalizedOwnershipInDirectory:(int)directoryFD
                                  base:(int)baseFD
                              manifest:(NSDictionary *)manifest
                                 error:(NSError **)error;
/// Read-only validated transfer evidence. nil without an error means absent;
/// never takes a lease or mutates the journal, checkout or Git state.
+ (nullable NSDictionary *)reclamationManifestAtRoot:(NSString *)root error:(NSError **)error;
/// Cold replay locks the proof first, then any surviving lease. Missing recorded
/// leaves/directory are allowed only with this transferred finalized proof.
+ (BOOL)resumeReclamationAtRoot:(NSString *)root
                          lease:(HoliGitMutationLease *)lease
                    checkpoint:(nullable void (^)(NSString *phase, NSString *path))checkpoint
                         error:(NSError **)error;
- (void)close;
@end

NS_ASSUME_NONNULL_END
