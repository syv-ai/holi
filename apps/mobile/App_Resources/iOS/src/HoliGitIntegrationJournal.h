#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface HoliGitIntegrationJournal : NSObject
@property(nonatomic, readonly) NSString *transactionPath;
@property(nonatomic, readonly) int rootFD;
@property(nonatomic, readonly) int gitFD;
@property(nonatomic, readonly) int transactionFD;
/// Re-fences the retained root, .git, transaction base, transaction and lease
/// against their current names. Call before every destructive filesystem step.
- (BOOL)validateFence:(NSError **)error;
/// Replaces only mutable progress fields; identity, plan and artifact ownership
/// are immutable. The updated state is fsync-published before returning.
- (BOOL)replaceProgress:(NSDictionary *)progress error:(NSError **)error;
- (nullable instancetype)createAtRoot:(NSString *)root
                               remote:(NSString *)remote
                               branch:(NSString *)branch
                             nativeId:(nullable NSString *)nativeId
                                 plan:(NSData *)plan
                                error:(NSError **)error;
- (nullable instancetype)openAtPath:(NSString *)path error:(NSError **)error;
- (nullable NSDictionary *)readState:(NSError **)error;
- (BOOL)replaceState:(NSDictionary *)state error:(NSError **)error;
- (BOOL)writeArtifact:(NSData *)data named:(NSString *)name error:(NSError **)error;
- (BOOL)cleanupRecordedArtifacts:(NSError **)error;
- (nullable NSData *)readArtifactNamed:(NSString *)name error:(NSError **)error;
- (BOOL)finalizeCompleted:(NSError **)error;
- (void)close;
@end

NS_ASSUME_NONNULL_END
