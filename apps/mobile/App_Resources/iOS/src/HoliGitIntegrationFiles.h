#import <Foundation/Foundation.h>
#import "HoliGitIntegrationJournal.h"

NS_ASSUME_NONNULL_BEGIN

/// Publishes caller-authorized file changes using durable, single-use inode witnesses
/// stored in journal progress. The observer runs synchronously after each durable phase.
typedef void (^HoliGitIntegrationFilesObserver)(NSString *phase, NSString *path);
FOUNDATION_EXPORT BOOL HGIPreflightIntegrationFiles(HoliGitIntegrationJournal *journal,
    NSArray<NSDictionary *> *changes, NSError **error);
FOUNDATION_EXPORT BOOL HGIApplyIntegrationFiles(HoliGitIntegrationJournal *journal,
    NSArray<NSDictionary *> *changes, HoliGitIntegrationFilesObserver _Nullable observer,
    NSError **error);
FOUNDATION_EXPORT BOOL HGICleanupIntegrationFiles(HoliGitIntegrationJournal *journal,
    NSError **error);

NS_ASSUME_NONNULL_END
