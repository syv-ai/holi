#import <Foundation/Foundation.h>
#import <sys/stat.h>

NS_ASSUME_NONNULL_BEGIN

@interface HoliGitMutationLease : NSObject
+ (nullable instancetype)acquireAtRoot:(NSString *)root absent:(BOOL * _Nullable)absent error:(NSError **)error;
- (BOOL)validateGitFD:(int)gitFD error:(NSError **)error;
@end

@interface HoliGitIntegrationJournal : NSObject
@property(nonatomic, copy, nullable) void (^checkpoint)(NSString *phase, NSString *path);
@property(nonatomic, readonly) NSString *transactionPath;
@property(nonatomic, readonly) int rootFD;
@property(nonatomic, readonly) int gitFD;
@property(nonatomic, readonly) int transactionFD;
- (BOOL)validateFence:(NSError **)error;
- (BOOL)validateOwnedEntries:(NSDictionary<NSString *, NSDictionary *> *)entries error:(NSError **)error;
- (BOOL)replaceProgress:(NSDictionary *)progress error:(NSError **)error;
- (nullable instancetype)createAtRoot:(NSString *)root
                                lease:(HoliGitMutationLease *)lease
                               remote:(NSString *)remote
                               branch:(NSString *)branch
                             nativeId:(nullable NSString *)nativeId
                                 plan:(NSData *)plan
                                error:(NSError **)error;
- (nullable instancetype)openAtPath:(NSString *)path lease:(HoliGitMutationLease *)lease error:(NSError **)error;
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
+ (nullable NSDictionary *)commitInventoryAtRoot:(NSString *)root error:(NSError **)error;
+ (BOOL)resumeCommitReclamationAtRoot:(NSString *)root
                                lease:(HoliGitMutationLease *)lease
                    checkpoint:(nullable void (^)(NSString *phase, NSString *path))checkpoint
                         error:(NSError **)error;
- (nullable NSDictionary *)readState:(NSError **)error;
- (BOOL)replaceState:(NSDictionary *)state error:(NSError **)error;
- (BOOL)stageOwned:(NSString *)name
            parent:(int)parent
              mode:(mode_t)mode
             bytes:(nullable NSData *)bytes
            record:(BOOL (^)(struct stat owner))record
             error:(NSError **)error;
- (BOOL)writeArtifact:(NSData *)data named:(NSString *)name error:(NSError **)error;
- (BOOL)cleanupRecordedArtifacts:(NSError **)error;
- (nullable NSData *)readArtifactNamed:(NSString *)name error:(NSError **)error;
- (BOOL)finalizeCompleted:(NSError **)error;
+ (BOOL)hasFinalizedOwnershipInDirectory:(int)directoryFD
                                  base:(int)baseFD
                              manifest:(NSDictionary *)manifest
                                 error:(NSError **)error;
+ (nullable NSDictionary *)reclamationManifestAtRoot:(NSString *)root error:(NSError **)error;
+ (BOOL)resumeReclamationAtRoot:(NSString *)root
                          lease:(HoliGitMutationLease *)lease
                    checkpoint:(nullable void (^)(NSString *phase, NSString *path))checkpoint
                         error:(NSError **)error;
- (void)close;
@end

NS_ASSUME_NONNULL_END
