#import "HoliGitIntegrationJournal.h"
#import "HoliGitSnapshot.h"
#import "HoliNativeGit.h"

NS_ASSUME_NONNULL_BEGIN

typedef NS_ENUM(NSInteger, HGCRetainedDisposition) {
  HGCRetainedRefused,
  HGCRetainedAbandoned,
  HGCRetainedPublished,
};

BOOL HGCValidateRetainedCommit(NSDictionary *manifest);
BOOL HGIIsPrivateJournalName(NSString *name);

@interface HoliGitSnapshot (CommitObjects)
- (nullable instancetype)initWithObjectsAtRoot:(NSString *)root error:(NSError **)error;
@end
NSDictionary * _Nullable HGCCompleteRetainedCommit(HoliNativeGit *native, HoliGitIntegrationJournal *journal,
    NSDictionary *ack, NSDictionary *metadata, NSData *index, NSDictionary *privateOwners,
    BOOL (^validate)(NSError **), NSError **error);
HGCRetainedDisposition HGCRecoverRetainedCommit(HoliNativeGit *native, HoliGitIntegrationJournal *journal,
    NSDictionary *privateOwners, BOOL (^validate)(NSError **), NSError **error);
BOOL HGCClearAbandonedCommit(HoliGitIntegrationJournal *journal, NSError **error);

@interface HoliGitIntegrationJournal (RetainedCommitCleanup)
- (BOOL)cleanupRecordedArtifactsWithPrefix:(nullable NSString *)prefix error:(NSError **)error;
- (BOOL)replaceProgress:(NSDictionary *)progress forgettingCleanedArtifactsWithPrefix:(NSString *)prefix error:(NSError **)error;
@end

NS_ASSUME_NONNULL_END
