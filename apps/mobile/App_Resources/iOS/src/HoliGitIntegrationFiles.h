#import "HoliGitIntegrationJournal.h"
#import <Foundation/Foundation.h>
#import <git2.h>

NS_ASSUME_NONNULL_BEGIN

/// Publishes caller-authorized file changes using durable, single-use inode witnesses
/// stored in journal progress. The observer runs synchronously after each durable phase.
typedef void (^HoliGitIntegrationFilesObserver)(NSString *phase, NSString *path);
/// Preflight durably records file and parent
/// witnesses without mutating working entries. Progress namespaces files,
/// filesPrepared and fileDirectories belong to this module; other fields survive.
FOUNDATION_EXPORT BOOL HGIPreflightIntegrationFiles(HoliGitIntegrationJournal *journal,
                                                    NSArray<NSDictionary *> *changes,
                                                    NSError **error);
FOUNDATION_EXPORT BOOL HGIApplyIntegrationFiles(HoliGitIntegrationJournal *journal,
                                                NSArray<NSDictionary *> *changes,
                                                HoliGitIntegrationFilesObserver _Nullable observer,
                                                NSError **error);
/// Resumes per-artifact cleanup without inspecting or changing working files.
/// Immutable artifact cleanup belongs to Journal, not this module.
FOUNDATION_EXPORT BOOL HGICleanupIntegrationFiles(HoliGitIntegrationJournal *journal,
                                                  NSError **error);

FOUNDATION_EXPORT NSDictionary * _Nullable HGIIntegrationFileOwners(NSDictionary *state, NSError **error);
FOUNDATION_EXPORT BOOL HGIVerifyRetainedIntegrationFiles(HoliGitIntegrationJournal *journal, BOOL capture, NSError **error);
FOUNDATION_EXPORT BOOL HGIPreflightAbortIntegrationFiles(HoliGitIntegrationJournal *journal, NSError **error);
FOUNDATION_EXPORT BOOL HGIPrepareAbortIntegrationFiles(HoliGitIntegrationJournal *journal, NSError **error);
FOUNDATION_EXPORT BOOL HGIApplyAbortIntegrationFiles(HoliGitIntegrationJournal *journal, HoliGitIntegrationFilesObserver _Nullable observer, NSError **error);
FOUNDATION_EXPORT BOOL HGICleanupAbortedIntegrationFiles(HoliGitIntegrationJournal *journal, NSError **error);

FOUNDATION_EXPORT BOOL HGIFenceRetainedWorkingPaths(int root, NSSet<NSString *> *paths, NSError **error);
FOUNDATION_EXPORT NSDictionary * _Nullable HGICapturePremergePermissions(int root, NSDictionary *entries, NSError **error);
FOUNDATION_EXPORT BOOL HGIVerifyAcknowledgedInversePermissions(NSDictionary *state, NSArray *changes, NSError **error);

FOUNDATION_EXPORT NSDictionary * _Nullable HGICaptureResolutionFiles(HoliGitIntegrationJournal *journal,
    NSDictionary *entries, NSSet *witnessPaths, NSDictionary * _Nullable expected, NSInteger (^policy)(NSString *), git_repository * _Nullable repo, NSError **error);

NS_ASSUME_NONNULL_END
