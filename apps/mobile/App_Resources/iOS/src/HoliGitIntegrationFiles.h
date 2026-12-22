#import "HoliGitIntegrationJournal.h"
#import <Foundation/Foundation.h>
#import <git2.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^HoliGitIntegrationFilesObserver)(NSString *phase, NSString *path);
FOUNDATION_EXPORT BOOL HGIPreflightIntegrationFiles(HoliGitIntegrationJournal *journal,
                                                    NSArray<NSDictionary *> *changes,
                                                    NSError **error);
FOUNDATION_EXPORT BOOL HGIApplyIntegrationFiles(HoliGitIntegrationJournal *journal,
                                                NSArray<NSDictionary *> *changes,
                                                HoliGitIntegrationFilesObserver _Nullable observer,
                                                NSError **error);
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

FOUNDATION_EXPORT NSDictionary * _Nullable HGIDiscoverResolutionFiles(HoliGitIntegrationJournal *journal,
    NSInteger (^policy)(NSString *), BOOL (^authorize)(NSDictionary *, NSError **), NSError **error);

NS_ASSUME_NONNULL_END
