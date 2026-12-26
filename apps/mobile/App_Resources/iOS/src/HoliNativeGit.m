#import "HoliNativeGit.h"
#import "HoliGitCancellation.h"
#import "HoliGitSnapshot.h"
#import "HoliManagedIdentity.h"
#import "HoliGitIntegrationFiles.h"
#import "HoliGitIntegration.h"
#import "HoliGitSafety.h"
#import <git2.h>
#import <git2/sys/repository.h>
#import <git2/sys/stream.h>
#import <sys/stat.h>
#import <errno.h>
#import <fcntl.h>
#import <unistd.h>
#import <dirent.h>

static NSString *const HoliNativeGitErrorDomain = @"HoliNativeGitErrorDomain";
static __thread void *HNGActiveCancellation;
static int HNGObserveCancellation(void *payload, int cleanup) {
  HoliGitCancellation *token = (__bridge HoliGitCancellation *)payload;
  return (cleanup ? [token isCancelled] : [token observeCancellation]) ? 1 : 0;
}
NSError *HNGPathError(int code, NSString *message);
static void HNGInitializeLibgit2(void) {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{ git_libgit2_init(); });
}
void HNGError(NSError **error, int code) {
  const git_error *detail = git_error_last();
  NSString *message = @"Git operation failed";
  if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:code userInfo:@{NSLocalizedDescriptionKey: message, @"gitErrorClass": @(detail ? detail->klass : GIT_ERROR_NONE)}];
}

typedef struct { const char *username; const char *password; NSString *origin; BOOL challenged; BOOL attempted; BOOL writeDenied; } HNGCredentials;
typedef struct { uint32_t marker; HNGCredentials *credentials; NSString *branch; NSString *remote; } HNGSelectedClone;
static const uint32_t HNGSelectedCloneMarker = 0x484e4743;
static int HNGCredentialCallback(git_credential **out, const char *url, const char *username_from_url, unsigned int allowed, void *payload) {
  HNGCredentials *credentials = payload;
  NSURL *requested = [NSURL URLWithString:[NSString stringWithUTF8String:url ?: ""]];
  NSURL *permitted = [NSURL URLWithString:credentials->origin];
  NSNumber *requestedPort = requested.port ?: @443;
  NSNumber *permittedPort = permitted.port ?: @443;
  NSString *requestedPath = requested.path.stringByStandardizingPath;
  NSString *permittedPath = permitted.path.stringByStandardizingPath;
  if (![requested.scheme.lowercaseString isEqualToString:@"https"] || ![requested.host.lowercaseString isEqualToString:permitted.host.lowercaseString] || ![requestedPort isEqualToNumber:permittedPort] || ![requestedPath isEqualToString:permittedPath] || requested.user || requested.password) return GIT_EAUTH;
  credentials->challenged = YES;
  if (credentials->attempted || !(allowed & GIT_CREDENTIAL_USERPASS_PLAINTEXT) || !credentials->username || !credentials->password) return GIT_EAUTH;
  credentials->attempted = YES;
  return git_credential_userpass_plaintext_new(out, credentials->username, credentials->password);
}
static int HNGSelectedRepository(git_repository **out, const char *path, int bare, void *payload) {
  HNGSelectedClone *clone = payload;
  git_repository_init_options initOptions = GIT_REPOSITORY_INIT_OPTIONS_INIT;
  initOptions.flags = GIT_REPOSITORY_INIT_MKPATH;
  initOptions.initial_head = [@"refs/heads/" stringByAppendingString:clone->branch].UTF8String;
  int result = git_repository_init_ext(out, path, &initOptions);
  if (result < 0) return result;
  NSString *configPath = [[NSString stringWithUTF8String:git_repository_path(*out)] stringByAppendingPathComponent:@"config"];
  git_config *config = NULL;
  result = git_config_new(&config);
  if (result == 0) result = git_config_add_file_ondisk(config, configPath.fileSystemRepresentation, GIT_CONFIG_LEVEL_LOCAL, *out, 0);
  if (result == 0) result = git_repository_set_config(*out, config);
  git_config_free(config);
  if (result < 0) { git_repository_free(*out); *out = NULL; }
  return result;
}
static int HNGSelectedRemote(git_remote **out, git_repository *repo, const char *name, const char *url, void *payload) {
  HNGSelectedClone *clone = payload;
  if (!name || strcmp(name, "origin") || !url || strcmp(url, clone->remote.UTF8String)) return GIT_EINVALIDSPEC;
  NSString *spec = [NSString stringWithFormat:@"+refs/heads/%@:refs/remotes/origin/%@", clone->branch, clone->branch];
  int result = git_remote_create_with_fetchspec(out, repo, "origin", clone->remote.UTF8String, spec.UTF8String);
  if (result < 0) { git_remote_free(*out); *out = NULL; }
  return result;
}
static int HNGTransferProgress(const git_indexer_progress *stats, void *payload) { return HNGObserveCancellation(HNGActiveCancellation, 0) ? GIT_EUSER : 0; }
static int HNGPushUpdate(const char *refname, const char *status, void *payload) {
  if (!status) return 0;
  NSString *reason = [NSString stringWithUTF8String:status];
  if ([reason localizedCaseInsensitiveContainsString:@"permission denied"] || [reason localizedCaseInsensitiveContainsString:@"write access"]) ((HNGCredentials *)payload)->writeDenied = YES;
  return GIT_ERROR;
}
typedef struct { BOOL hooks; BOOL filters; BOOL helpers; } HNGUnsafeConfig;
static int HNGInspectConfig(const git_config_entry *entry, void *payload);
static int HNGDisableUnsafeConfig(git_repository *repository) {
  git_config *config = NULL;
  int result = git_repository_config(&config, repository);
  if (result < 0) return result;
  HNGUnsafeConfig unsafe = {0};
  result = git_config_foreach(config, HNGInspectConfig, &unsafe);
  git_config_free(config);
  if (result < 0) return result;
  return unsafe.hooks || unsafe.filters || unsafe.helpers ? GIT_EINVALIDSPEC : 0;
}
static int HNGCollectTree(const char *rootPath, const git_tree_entry *entry, void *payload) {
  NSMutableSet *paths=(__bridge NSMutableSet *)payload;
  const char *name=git_tree_entry_name(entry); if(git_tree_entry_type(entry)!=GIT_OBJECT_TREE && name){NSString *p=[NSString stringWithFormat:@"%s%s",rootPath,name]; if(![p hasPrefix:@".git/"])[paths addObject:p];}
  return 0;
}
static int HNGInspectConfig(const git_config_entry *entry, void *payload) {
  HNGUnsafeConfig *unsafe = payload;
  if (!entry->name) return 0;
  if (!strcmp(entry->name, "core.hookspath")) unsafe->hooks = YES;
  if (!strncmp(entry->name, "filter.", 7)) unsafe->filters = YES;
  if (!strcmp(entry->name, "credential.helper")) unsafe->helpers = YES;
  return 0;
}

static BOOL HNGCollectNames(int fd, NSString *prefix, NSMutableSet *paths, NSError **error) {
  int copy = dup(fd);
  DIR *dir = copy >= 0 ? fdopendir(copy) : NULL;
  if (!dir) { if (copy >= 0) close(copy); if (error) *error = HNGPathError(errno, @"Cannot enumerate working tree"); return NO; }
  BOOL ok = YES;
  struct dirent *entry;
  errno = 0;
  while ((entry = readdir(dir))) {
    NSString *name = [NSString stringWithUTF8String:entry->d_name];
    if (!name) { ok = NO; break; }
    if ([name isEqualToString:@"."] || [name isEqualToString:@".."] || [name isEqualToString:@".git"]) continue;
    NSString *path = prefix.length ? [prefix stringByAppendingFormat:@"/%@", name] : name;
    struct stat st;
    if (fstatat(fd, entry->d_name, &st, AT_SYMLINK_NOFOLLOW)) { ok = NO; break; }
    if (S_ISDIR(st.st_mode)) {
      int child = openat(fd, entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
      if (child < 0) { ok = NO; break; }
      ok = HNGCollectNames(child, path, paths, error);
      close(child);
      if (!ok) break;
    } else [paths addObject:path];
    errno = 0;
  }
  if (errno) ok = NO;
  if (!ok && error && !*error) *error = HNGPathError(EIO, @"Cannot enumerate working tree safely");
  closedir(dir);
  return ok;
}

typedef struct { NSUInteger urls; NSUInteger fetches; NSUInteger pushes; BOOL unsupported; } HNGSelectedConfiguration;
static int HNGCountSelectedConfiguration(const git_config_entry *entry, void *payload) {
  HNGSelectedConfiguration *config = payload;
  if (!strcmp(entry->name, "remote.origin.url")) config->urls++;
  if (!strcmp(entry->name, "remote.origin.fetch")) config->fetches++;
  if (!strcmp(entry->name, "remote.origin.pushurl")) config->pushes++;
  if (!strcmp(entry->name, "remote.origin.push") || !strcmp(entry->name, "remote.origin.mirror")) config->unsupported = YES;
  return 0;
}
typedef struct {
  NSMutableArray *paths;
  NSUInteger entries;
  NSUInteger retainedEntries;
  CFAbsoluteTime deadline;
} HNGTreePlan;
typedef struct { NSMutableDictionary *entries; NSUInteger count; CFAbsoluteTime deadline; } HNGIntegrationEntries;
static int HNGIntegrationEntry(const char *prefix, const git_tree_entry *entry, void *payload) {
  HNGIntegrationEntries *plan = payload;
  if (++plan->count > 100000 || CFAbsoluteTimeGetCurrent() > plan->deadline) return GIT_EUSER;
  if (git_tree_entry_type(entry) == GIT_OBJECT_TREE) return 0;
  git_filemode_t mode = git_tree_entry_filemode(entry);
  if (mode != GIT_FILEMODE_BLOB && mode != GIT_FILEMODE_BLOB_EXECUTABLE) return GIT_EINVALIDSPEC;
  NSString *directory = prefix ? [NSString stringWithUTF8String:prefix] : nil;
  NSString *name = [NSString stringWithUTF8String:git_tree_entry_name(entry)];
  if (!directory || !name || [name containsString:@"/"]) return GIT_EINVALIDSPEC;
  NSString *path = [directory stringByAppendingString:name];
  NSArray<NSString *> *parts = nil;
  if (!HNGPathParts(path, &parts)) return GIT_EINVALIDSPEC;
  plan->entries[path] = @{ @"oid": [NSString stringWithUTF8String:git_oid_tostr_s(git_tree_entry_id(entry))], @"mode": @(mode) };
  return 0;
}
static NSDictionary *HNGIndexEntry(const git_index_entry *entry) {
  if (!entry || !entry->path || (entry->mode != GIT_FILEMODE_BLOB && entry->mode != GIT_FILEMODE_BLOB_EXECUTABLE)) return nil;
  NSString *path = [NSString stringWithUTF8String:entry->path];
  NSArray *parts = nil;
  if (!path || strcmp(path.UTF8String, entry->path) || !HNGPathParts(path, &parts)) return nil;
  return @{ @"path":path, @"oid":[NSString stringWithUTF8String:git_oid_tostr_s(&entry->id)], @"mode":@(entry->mode) };
}
static NSSet *HNGPathPrefixes(NSSet *paths) {
  NSMutableSet *prefixes = [NSMutableSet set];
  for (NSString *path in paths) {
    NSString *prefix = path;
    while (prefix.length) { [prefixes addObject:prefix]; prefix = [prefix stringByDeletingLastPathComponent]; }
  }
  return prefixes;
}
static BOOL HNGTouchesPaths(NSString *path, NSSet *paths, NSSet *prefixes) {
  if ([prefixes containsObject:path]) return YES;
  NSString *prefix = path;
  while (prefix.length) {
    if ([paths containsObject:prefix]) return YES;
    prefix = [prefix stringByDeletingLastPathComponent];
  }
  return NO;
}
static BOOL HNGValidateRetainedPlan(NSDictionary *plan) {
  NSSet *keys = [NSSet setWithArray:@[@"version", @"kind", @"outcome", @"headOid", @"targetOid", @"incomingOid", @"baseOid",
    @"identity", @"oldEntries", @"newEntries", @"incomingEntries", @"baseEntries", @"cleanEntries", @"conflicts",
    @"stagedIndex", @"requiredPaths", @"rootGuard", @"metadataImages"]];
  NSSet *actualKeys = [NSSet setWithArray:plan.allKeys];
  BOOL hasProvenance = plan[@"preexistingPaths"] != nil;
  if (![plan isKindOfClass:NSDictionary.class] || (! [actualKeys isEqual:keys] && !(hasProvenance && [actualKeys isEqual:[keys setByAddingObject:@"preexistingPaths"]])) ||
      ![plan[@"version"] isEqual:@2] || ![plan[@"kind"] isEqual:@"retained-conflict"] || ![plan[@"outcome"] isEqual:@"retained-conflict"] ||
      ![plan[@"headOid"] isEqual:plan[@"targetOid"]] || [plan[@"headOid"] isEqual:plan[@"incomingOid"]] ||
      ![plan[@"conflicts"] isKindOfClass:NSArray.class] || ![plan[@"conflicts"] count] ||
      ![plan[@"stagedIndex"] isKindOfClass:NSString.class] || ![plan[@"requiredPaths"] isKindOfClass:NSArray.class]) return NO;
  if (hasProvenance) {
    if (![plan[@"preexistingPaths"] isKindOfClass:NSArray.class]) return NO;
    NSMutableSet *unique = [NSMutableSet set];
    for (id path in plan[@"preexistingPaths"]) { NSArray *parts = nil; if (![path isKindOfClass:NSString.class] || !HNGPathParts(path, &parts) || [unique containsObject:path]) return NO; [unique addObject:path]; }
  }
  for (NSString *key in @[@"headOid", @"targetOid", @"incomingOid", @"baseOid"]) {
    git_oid oid;
    if (![plan[key] isKindOfClass:NSString.class] || [plan[key] length] != GIT_OID_HEXSZ || git_oid_fromstr(&oid, [plan[key] UTF8String])) return NO;
  }
  NSMutableSet *required = [NSMutableSet set];
  for (NSString *key in @[@"oldEntries", @"newEntries", @"incomingEntries", @"baseEntries", @"cleanEntries"]) {
    NSDictionary *tree = plan[key];
    if (![tree isKindOfClass:NSDictionary.class]) return NO;
    for (NSString *path in tree) {
      NSArray *parts = nil;
      NSDictionary *entry = tree[path]; git_oid oid;
      if (![path isKindOfClass:NSString.class] || !HNGPathParts(path, &parts) || ![entry isKindOfClass:NSDictionary.class] || entry.count != 2 ||
          ![entry[@"oid"] isKindOfClass:NSString.class] || [entry[@"oid"] length] != GIT_OID_HEXSZ || git_oid_fromstr(&oid, [entry[@"oid"] UTF8String]) ||
          ![entry[@"mode"] isKindOfClass:NSNumber.class] || (![entry[@"mode"] isEqual:@(GIT_FILEMODE_BLOB)] && ![entry[@"mode"] isEqual:@(GIT_FILEMODE_BLOB_EXECUTABLE)])) return NO;
      NSString *ancestor = [path stringByDeletingLastPathComponent];
      while (ancestor.length) {
        if (tree[ancestor]) return NO;
        ancestor = [ancestor stringByDeletingLastPathComponent];
      }
      [required addObject:path];
    }
  }
  NSMutableSet *seen = [NSMutableSet set];
  NSArray *stageKeys = @[@"base", @"ours", @"theirs"];
  NSArray *treeKeys = @[@"baseEntries", @"oldEntries", @"incomingEntries"];
  for (NSDictionary *conflict in plan[@"conflicts"]) {
    if (![conflict isKindOfClass:NSDictionary.class] || conflict.count != 3) return NO;
    NSUInteger count = 0;
    for (NSUInteger i = 0; i < 3; i++) {
      id entry = conflict[stageKeys[i]];
      if (entry == NSNull.null) continue;
      if (![entry isKindOfClass:NSDictionary.class] || [entry count] != 3 || ![entry[@"path"] isKindOfClass:NSString.class]) return NO;
      NSString *path = entry[@"path"];
      NSDictionary *source = plan[treeKeys[i]][path];
      NSString *stagePath = [NSString stringWithFormat:@"%lu:%@", (unsigned long)i, path];
      if (!source || ![source[@"oid"] isEqual:entry[@"oid"]] || ![source[@"mode"] isEqual:entry[@"mode"]] || [seen containsObject:stagePath]) return NO;
      [seen addObject:stagePath]; count++;
    }
    if (!count) return NO;
  }
  return [plan[@"requiredPaths"] isEqual:[required.allObjects sortedArrayUsingSelector:@selector(compare:)]];
}
static NSDictionary *HNGRetainedMerge(git_index *merged, NSDictionary *plan, NSString *snapshotPath, NSError **error) {
  NSMutableDictionary *clean = [NSMutableDictionary dictionary];
  NSMutableArray *conflicts = [NSMutableArray array];
  NSMutableSet *unresolved = [NSMutableSet set];
  int rc = 0;
  for (size_t i = 0; i < git_index_entrycount(merged); i++) {
    const git_index_entry *entry = git_index_get_byindex(merged, i);
    NSDictionary *value = HNGIndexEntry(entry);
    if (!value || i >= 100000) { rc = GIT_EINVALIDSPEC; break; }
    if (git_index_entry_stage(entry) == 0) clean[value[@"path"]] = @{ @"oid":value[@"oid"], @"mode":value[@"mode"] };
  }
  git_index_conflict_iterator *iterator = NULL;
  if (rc == 0) rc = git_index_conflict_iterator_new(&iterator, merged);
  const git_index_entry *base, *ours, *theirs;
  while (rc == 0 && (rc = git_index_conflict_next(&base, &ours, &theirs, iterator)) == 0) {
    NSMutableDictionary *conflict = [NSMutableDictionary dictionary];
    const git_index_entry *stages[] = { base, ours, theirs };
    NSArray *keys = @[@"base", @"ours", @"theirs"];
    NSArray *trees = @[plan[@"baseEntries"], plan[@"oldEntries"], plan[@"incomingEntries"]];
    for (NSUInteger i = 0; i < 3; i++) {
      NSDictionary *value = stages[i] ? HNGIndexEntry(stages[i]) : nil;
      if (stages[i] && (!value || git_index_entry_stage(stages[i]) != i + 1 ||
          ![trees[i][value[@"path"]] isEqual:@{ @"oid":value[@"oid"], @"mode":value[@"mode"] }])) { rc = GIT_EINVALIDSPEC; break; }
      conflict[keys[i]] = value ?: NSNull.null;
      if (value) [unresolved addObject:value[@"path"]];
    }
    if (rc == 0) [conflicts addObject:conflict];
  }
  if (rc == GIT_ITEROVER) rc = 0;
  git_index_conflict_iterator_free(iterator);
  if (rc == 0 && (!conflicts.count || ![plan[@"outcome"] isEqual:@"needs-merge"])) rc = GIT_EINVALIDSPEC;
  NSSet *unresolvedPrefixes = HNGPathPrefixes(unresolved);
  NSMutableDictionary *retainedOurs = [NSMutableDictionary dictionary];
  NSDictionary *old = plan[@"oldEntries"];
  for (NSString *path in old) if (HNGTouchesPaths(path, unresolved, unresolvedPrefixes)) retainedOurs[path] = old[path];
  NSSet *oursPaths = [NSSet setWithArray:retainedOurs.allKeys];
  NSSet *oursPrefixes = HNGPathPrefixes(oursPaths);
  NSMutableDictionary *layout = [NSMutableDictionary dictionary];
  for (NSString *path in clean) {
    if (!HNGTouchesPaths(path, unresolved, unresolvedPrefixes) && !HNGTouchesPaths(path, oursPaths, oursPrefixes)) layout[path] = clean[path];
  }
  [layout addEntriesFromDictionary:retainedOurs];
  NSString *directory = [snapshotPath stringByAppendingPathComponent:@"retained-merge-stage"];
  NSString *indexPath = [directory stringByAppendingPathComponent:@"index"];
  git_index *serialized = NULL;
  if (rc == 0 && mkdir(directory.fileSystemRepresentation, 0700)) rc = GIT_ERROR;
  if (rc == 0) rc = git_index_open(&serialized, indexPath.fileSystemRepresentation);
  if (rc == 0) rc = git_index_set_version(serialized, 2);
  for (size_t i = 0; rc == 0 && i < git_index_entrycount(merged); i++) rc = git_index_add(serialized, git_index_get_byindex(merged, i));
  if (rc == 0) rc = git_index_write(serialized);
  git_index_free(serialized); serialized = NULL;
  if (rc == 0) rc = git_index_open(&serialized, indexPath.fileSystemRepresentation);
  if (rc == 0 && (git_index_version(serialized) != 2 || !git_index_has_conflicts(serialized) ||
      git_index_entrycount(serialized) != git_index_entrycount(merged))) rc = GIT_EINVALIDSPEC;
  for (size_t i = 0; rc == 0 && i < git_index_entrycount(merged); i++) {
    const git_index_entry *a = git_index_get_byindex(merged, i), *b = git_index_get_byindex(serialized, i);
    if (!b || git_index_entry_stage(a) != git_index_entry_stage(b) || ![HNGIndexEntry(a) isEqual:HNGIndexEntry(b)]) rc = GIT_EINVALIDSPEC;
  }
  git_index_free(serialized);
  struct stat indexStat;
  if (rc == 0 && (lstat(indexPath.fileSystemRepresentation, &indexStat) || !S_ISREG(indexStat.st_mode) ||
      indexStat.st_nlink != 1 || indexStat.st_size < 0 || indexStat.st_size > 16 * 1024 * 1024)) rc = GIT_EINVALIDSPEC;
  NSData *bytes = rc == 0 ? [NSData dataWithContentsOfFile:indexPath options:0 error:error] : nil;
  if (rc == 0 && (!bytes || bytes.length != (NSUInteger)indexStat.st_size)) rc = GIT_EINVALIDSPEC;
  if (rc != 0) { if (error && !*error) HNGError(error, rc); return nil; }
  NSMutableDictionary *result = [@{ @"version":@2, @"kind":@"retained-conflict", @"conflicts":conflicts, @"cleanEntries":clean,
    @"newEntries":layout, @"stagedIndex":[bytes base64EncodedStringWithOptions:0] } mutableCopy];
  if (plan[@"preexistingPaths"]) result[@"preexistingPaths"] = plan[@"preexistingPaths"];
  return result;
}
static int HNGPlanEntry(const char *prefix, const git_tree_entry *entry, void *payload) {
  HNGTreePlan *plan = payload;
  if (++plan->entries > 100000 || CFAbsoluteTimeGetCurrent() > plan->deadline) return GIT_EUSER;
  const char *raw = git_tree_entry_name(entry);
  NSString *directory = prefix ? [NSString stringWithUTF8String:prefix] : nil;
  NSString *name = raw ? [NSString stringWithUTF8String:raw] : nil;
  if (!directory || !name || strlen(prefix) + strlen(raw) >= PATH_MAX) return GIT_EINVALIDSPEC;
  git_filemode_t mode = git_tree_entry_filemode(entry);
  if (mode == GIT_FILEMODE_TREE) return 0;
  NSString *path = [directory stringByAppendingString:name];
  NSString *kind = (mode == GIT_FILEMODE_BLOB || mode == GIT_FILEMODE_BLOB_EXECUTABLE) ? @"file" : @"unsupported";
  if (++plan->retainedEntries > 32768) return GIT_EUSER;
  [plan->paths addObject:@{@"path":path, @"kind":kind}];
  return 0;
}
static int HNGVerifyPublication(git_repository *repo, git_remote *remote, NSString *branch, NSString *head, NSString *base) {
  git_oid local, tracking, expectedHead, expectedBase;
  if (!head || !base || git_oid_fromstr(&expectedHead, head.UTF8String) || git_oid_fromstr(&expectedBase, base.UTF8String)) return GIT_EINVALIDSPEC;
  NSString *localRef = [@"refs/heads/" stringByAppendingString:branch];
  NSString *trackingRef = [@"refs/remotes/origin/" stringByAppendingString:branch];
  int rc = git_reference_name_to_id(&local, repo, localRef.UTF8String);
  if (rc == 0) rc = git_reference_name_to_id(&tracking, repo, trackingRef.UTF8String);
  if (rc < 0 || !git_oid_equal(&local, &expectedHead) || !git_oid_equal(&tracking, &expectedBase)) return GIT_EMODIFIED;
  const git_remote_head **heads = NULL;
  size_t count = 0;
  rc = git_remote_ls(&heads, &count, remote);
  if (rc < 0) return rc;
  BOOL matched = NO;
  for (size_t i = 0; i < count; i++) {
    if (!strcmp(heads[i]->name, localRef.UTF8String)) {
      if (!git_oid_equal(&heads[i]->oid, &expectedBase)) return GIT_ENONFASTFORWARD;
      matched = YES;
    }
  }
  if (!matched) return GIT_ENONFASTFORWARD;
  if (!git_oid_equal(&local, &tracking)) {
    rc = git_graph_descendant_of(repo, &local, &tracking);
    if (rc != 1) return rc < 0 ? rc : GIT_ENONFASTFORWARD;
  }
  return 0;
}
static int HNGValidateIntegrationIndex(git_repository *repo, NSString *branch, NSDictionary *oldEntries) {
  if (git_repository_state(repo) != GIT_REPOSITORY_STATE_NONE) return GIT_EINVALIDSPEC;
  git_reference *head = NULL;
  git_index *index = NULL;
  int rc = git_repository_head(&head, repo);
  NSString *expected = [@"refs/heads/" stringByAppendingString:branch];
  if (rc == 0 && ![expected isEqual:[NSString stringWithUTF8String:git_reference_name(head) ?: ""]]) rc = GIT_EMODIFIED;
  if (rc == 0) rc = git_repository_index(&index, repo);
  if (rc == 0 && (git_index_version(index) != 2 || git_index_has_conflicts(index) || git_index_entrycount(index) != oldEntries.count)) rc = GIT_EINVALIDSPEC;
  NSMutableSet *seen = [NSMutableSet set];
  for (size_t i = 0; rc == 0 && i < git_index_entrycount(index); i++) {
    const git_index_entry *entry = git_index_get_byindex(index, i);
    if (!entry || !entry->path || (entry->flags & (GIT_INDEX_ENTRY_VALID | GIT_INDEX_ENTRY_EXTENDED)) || entry->flags_extended || git_index_entry_stage(entry) != 0 || (entry->mode != GIT_FILEMODE_BLOB && entry->mode != GIT_FILEMODE_BLOB_EXECUTABLE)) { rc = GIT_EINVALIDSPEC; break; }
    NSString *path = [NSString stringWithUTF8String:entry->path];
    NSDictionary *expectedEntry = path ? oldEntries[path] : nil;
    if (!path || strcmp(path.UTF8String, entry->path) || [seen containsObject:path] || ![expectedEntry[@"oid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&entry->id)]] || [expectedEntry[@"mode"] unsignedIntValue] != entry->mode) rc = GIT_EMODIFIED;
    if (path) [seen addObject:path];
  }
  git_index_free(index); git_reference_free(head);
  return rc;
}
BOOL HNGVerifyTrackedIntegrationFiles(NSString *root, NSDictionary *entries, NSError **error) {
  int rootFD = open(root.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (rootFD < 0) { if (error) *error = HNGPathError(errno, @"Cannot open working tree for integration"); return NO; }
  BOOL clean = YES;
  for (NSString *path in entries) {
    NSArray *parts = nil;
    if (!HNGPathParts(path, &parts) || parts.count == 0) { clean = NO; break; }
    int parent = HNGOpenParent(rootFD, parts);
    if (parent < 0) {
      if (entries[path] == NSNull.null && (errno == ENOENT || errno == ENOTDIR)) continue;
      clean = NO; break;
    }
    NSString *leaf = parts.lastObject;
    struct stat named, opened;
    if (fstatat(parent, leaf.fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW)) {
      BOOL absent = errno == ENOENT && entries[path] == NSNull.null;
      close(parent);
      if (!absent) clean = NO;
      if (!clean) break;
      continue;
    }
    int fd = openat(parent, leaf.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    close(parent);
    if (fd < 0 || fstat(fd, &opened) || !S_ISREG(opened.st_mode) || opened.st_nlink != 1 ||
        opened.st_dev != named.st_dev || opened.st_ino != named.st_ino) { if (fd >= 0) close(fd); clean = NO; break; }
    NSMutableData *bytes = [NSMutableData data]; uint8_t buffer[16384]; ssize_t count;
    while ((count = read(fd, buffer, sizeof(buffer))) > 0) {
      if (bytes.length + (NSUInteger)count > 64 * 1024 * 1024) { count = -1; break; }
      [bytes appendBytes:buffer length:(NSUInteger)count];
    }
    struct stat after; BOOL stable = count == 0 && fstat(fd, &after) == 0 && after.st_dev == opened.st_dev && after.st_ino == opened.st_ino && after.st_size == opened.st_size;
    close(fd);
    id expected = entries[path]; git_oid oid;
    git_filemode_t mode = (opened.st_mode & 0111) ? GIT_FILEMODE_BLOB_EXECUTABLE : GIT_FILEMODE_BLOB;
    if (!stable || expected == NSNull.null || ![expected isKindOfClass:NSDictionary.class] ||
        git_odb_hash(&oid, bytes.bytes, bytes.length, GIT_OBJECT_BLOB) < 0 ||
        ![expected[@"oid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&oid)]] ||
        [expected[@"mode"] unsignedIntValue] != mode) { clean = NO; break; }
  }
  close(rootFD);
  if (!clean && error) *error = HNGPathError(EBUSY, @"Tracked working content differs from the selected branch");
  return clean;
}

static NSDictionary *HNGIntegrationMetadataImages(git_repository *repo, NSString *branch, NSError **error) {
  NSString *base = [NSString stringWithUTF8String:git_repository_path(repo)];
  NSMutableDictionary *images = [NSMutableDictionary dictionary];
  for (NSString *name in @[@"index", @"HEAD", @"config", @"packed-refs", [@"refs/heads/" stringByAppendingString:branch], [@"refs/remotes/origin/" stringByAppendingString:branch]]) {
    NSString *path = [base stringByAppendingPathComponent:name];
    struct stat st;
    if (lstat(path.fileSystemRepresentation, &st)) {
      if (errno == ENOENT) { images[name] = NSNull.null; continue; }
      if (error) *error = HNGPathError(errno, @"Cannot capture integration metadata"); return nil;
    }
    if (!S_ISREG(st.st_mode) || st.st_nlink != 1) { if (error) *error = HNGPathError(EINVAL, @"Unsupported integration metadata"); return nil; }
    NSData *data = [NSData dataWithContentsOfFile:path options:0 error:error];
    if (!data) return nil;
    images[name] = [data base64EncodedStringWithOptions:0];
  }
  return images;
}
@implementation HoliNativeGit {
  NSString *_configuredOwner;
  NSString *_configuredRepositoryName;
  NSString *_configuredEndpoint;
}

- (BOOL)matchesWorkingCopyRemote:(NSString *)remote origin:(NSString *)origin {
  if (_configuredOwner) {
    return [remote isEqualToString:[_configuredOwner stringByAppendingFormat:@"/%@", _configuredRepositoryName]] &&
        [origin isEqualToString:_configuredEndpoint];
  }
  NSString *https = [@"https://github.com/" stringByAppendingString:remote];
  NSString *ssh = [@"git@github.com:" stringByAppendingString:remote];
  return [origin isEqualToString:https] || [origin isEqualToString:[https stringByAppendingString:@".git"]] ||
      [origin isEqualToString:ssh] || [origin isEqualToString:[ssh stringByAppendingString:@".git"]];
}

- (NSDictionary *)integrateManaged:(NSString *)root identity:(NSString *)identity authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(HoliGitIntegrationCheckpoint)checkpoint error:(NSError **)error {
  return HGIIntegrateManaged(self, root, identity, authorize, checkpoint, error);
}
- (NSDictionary *)integrateManaged:(NSString *)root identity:(NSString *)identity metadata:(NSString *)metadata authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(HoliGitIntegrationCheckpoint)checkpoint error:(NSError **)error {
  return HGIIntegrateManagedWithMetadata(self, root, identity, metadata, authorize, checkpoint, error);
}
- (BOOL)recoverIntegration:(NSString *)root authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(HoliGitIntegrationCheckpoint)checkpoint error:(NSError **)error {
  return HGIRecoverIntegration(self, root, authorize, checkpoint, error);
}
- (NSDictionary *)retainedMergeStatus:(NSString *)root error:(NSError **)error {
  return HGIRetainedMergeStatus(root,error);
}
- (NSDictionary *)readRetainedMergeSide:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId path:(NSString *)path side:(NSString *)side authorize:(HoliGitIntegrationAuthorizer)authorize error:(NSError **)error {
  return HGIReadRetainedMergeSide(self,root,identity,mergeId,path,side,authorize,error);
}
- (NSDictionary *)captureRetainedMergeResult:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId policy:(NSInteger (^)(NSString *))policy authorize:(HoliGitIntegrationAuthorizer)authorize error:(NSError **)error {
  return HGICaptureRetainedMergeResult(self,root,identity,mergeId,policy,authorize,error);
}
- (NSDictionary *)acknowledgeRetainedMerge:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId resultEntries:(NSString *)resultEntries policy:(NSInteger (^)(NSString *))policy authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(HoliGitIntegrationCheckpoint)checkpoint error:(NSError **)error {
  return HGIAcknowledgeRetainedMerge(self,root,identity,mergeId,resultEntries,policy,authorize,checkpoint,error);
}
- (NSDictionary *)completeRetainedMerge:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId acknowledgmentId:(NSString *)acknowledgmentId metadata:(NSString *)metadata policy:(NSInteger (^)(NSString *))policy authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(HoliGitIntegrationCheckpoint)checkpoint error:(NSError **)error {
  return HGICompleteRetainedMerge(self,root,identity,mergeId,acknowledgmentId,metadata,policy,authorize,checkpoint,error);
}
- (BOOL)abortRetainedMerge:(NSString *)root identity:(NSString *)identity mergeId:(NSString *)mergeId authorize:(HoliGitIntegrationAuthorizer)authorize checkpoint:(HoliGitIntegrationCheckpoint)checkpoint error:(NSError **)error {
  return HGIAbortRetainedMerge(self,root,identity,mergeId,authorize,checkpoint,error);
}
- (BOOL)integrationRecoveryPending:(NSString *)root error:(NSError **)error {
  return HGIIntegrationRecoveryPending(root, error);
}

- (instancetype)initWithOwner:(NSString *)owner repositoryName:(NSString *)repositoryName endpoint:(NSString *)endpoint error:(NSError **)error {
  NSRegularExpression *identity = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9._-]{1,100}$" options:0 error:nil];
  BOOL validIdentity = owner.length > 0 && repositoryName.length > 0 && ![owner containsString:@".."] && ![repositoryName containsString:@".."] && ![owner isEqual:@"."] && ![repositoryName isEqual:@"."] && owner.length <= 100 && repositoryName.length <= 100 &&
      [identity numberOfMatchesInString:owner options:0 range:NSMakeRange(0, owner.length)] == 1 &&
      [identity numberOfMatchesInString:repositoryName options:0 range:NSMakeRange(0, repositoryName.length)] == 1;
  NSString *path = [NSString stringWithFormat:@"/%@/%@.git", owner, repositoryName];
  NSURLComponents *components = [NSURLComponents componentsWithString:endpoint];
  BOOL github = [endpoint isEqualToString:[NSString stringWithFormat:@"https://github.com%@", path]];
  BOOL loopback = endpoint.length <= 4096 && [components.scheme isEqualToString:@"https"] &&
      ([components.host isEqualToString:@"127.0.0.1"] || [components.host isEqualToString:@"::1"] || [components.host isEqualToString:@"[::1]"]) &&
      components.port != nil && components.port.longLongValue > 0 && components.port.longLongValue <= 65535 &&
      [components.percentEncodedPath isEqualToString:path] && !components.query && !components.fragment &&
      !components.user && !components.password;
  if (!validIdentity || (!github && !loopback)) {
    if (error) *error = HNGPathError(EINVAL, @"Invalid repository identity or HTTPS endpoint");
    return nil;
  }
  self = [super init];
  if (self) {
    _configuredOwner = [owner copy];
    _configuredRepositoryName = [repositoryName copy];
    _configuredEndpoint = [endpoint copy];
  }
  return self;
}

- (NSDictionary<NSString *, id> *)runSelectedBranchOperation:(NSString *)operation root:(NSString *)root remote:(NSString *)remote owner:(NSString *)owner repositoryName:(NSString *)repositoryName branch:(NSString *)branch username:(NSString *)username password:(NSString *)password error:(NSError **)error {
  HNGInitializeLibgit2();
  NSRegularExpression *identity = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9._-]+$" options:0 error:nil];
  int validRef = 0;
  BOOL validBranch = branch.length > 0;
  NSCharacterSet *controls = [NSCharacterSet controlCharacterSet];
  if (validBranch && [branch rangeOfCharacterFromSet:controls].location != NSNotFound) validBranch = NO;
  if (validBranch) {
    NSString *ref = [@"refs/heads/" stringByAppendingString:branch];
    int validationResult = git_reference_name_is_valid(&validRef, ref.UTF8String);
    validBranch = validationResult == 0 && validRef == 1;
  }
  if (!owner.length || !repositoryName.length || !validBranch || [owner containsString:@".."] || [repositoryName containsString:@".."] || [owner isEqual:@"."] || [repositoryName isEqual:@"."] ||
      [identity numberOfMatchesInString:owner options:0 range:NSMakeRange(0, owner.length)] != 1 ||
      [identity numberOfMatchesInString:repositoryName options:0 range:NSMakeRange(0, repositoryName.length)] != 1) {
    if (error) *error = HNGPathError(EINVAL, @"Invalid repository identity or branch");
    return nil;
  }
  NSString *expected = [NSString stringWithFormat:@"https://github.com/%@/%@.git", owner, repositoryName];
  if (_configuredOwner && (![_configuredOwner isEqualToString:owner] || ![_configuredRepositoryName isEqualToString:repositoryName] || ![_configuredEndpoint isEqualToString:remote])) {
    if (error) *error = HNGPathError(EINVAL, @"Operation does not match initialized repository endpoint");
    return nil;
  }
  if (![remote isEqualToString:expected] && !(_configuredEndpoint && [remote isEqualToString:_configuredEndpoint])) {
    if (error) *error = HNGPathError(EINVAL, @"Remote does not match canonical repository identity");
    return nil;
  }
  if (![operation isEqualToString:@"clone"] && ![operation isEqualToString:@"fetch"] && ![operation isEqualToString:@"push"]) {
    if (error) *error = HNGPathError(EINVAL, @"Unsupported Git operation");
    return nil;
  }
  return [self runNativeOperation:operation root:root remote:remote username:username password:password selectedBranch:branch plan:nil error:error];
}

- (void)acquireAtRoot:(NSString *)root branch:(NSString *)branch username:(NSString *)username password:(NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary<NSString *, id> *, NSError *))completion {
  NSString *rootCopy = [root copy];
  NSString *branchCopy = [branch copy];
  NSString *usernameCopy = [username copy];
  NSString *passwordCopy = [password copy];
  HoliGitCancellation *token = cancellation;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    @autoreleasepool {
      NSError *error = nil;
      NSDictionary *result = nil;
      if ([token isCancelled]) {
        error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:ECANCELED userInfo:@{NSLocalizedDescriptionKey: @"Git acquisition cancelled", @"HoliGitCancelled": @YES}];
      } else {
        NSString *remote = [self->_configuredEndpoint copy];
        HNGActiveCancellation = (__bridge void *)token;
        git_socket_stream_set_holi_cancellation(HNGObserveCancellation, HNGActiveCancellation);
        @try {
          result = [self runSelectedBranchOperation:@"clone" root:rootCopy remote:remote owner:self->_configuredOwner repositoryName:self->_configuredRepositoryName branch:branchCopy username:usernameCopy password:passwordCopy error:&error];
        } @finally {
          git_socket_stream_set_holi_cancellation(NULL, NULL);
          HNGActiveCancellation = NULL;
        }
        if (!result && [token wasObserved]) {
          error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:ECANCELED userInfo:@{NSLocalizedDescriptionKey: @"Git acquisition cancelled", @"HoliGitCancelled": @YES}];
        }
      }
      dispatch_async(dispatch_get_main_queue(), ^{ completion(result, error); });
    }
  });
}

- (void)managedTransport:(NSString *)operation root:(NSString *)root plan:(NSDictionary *)plan username:(NSString *)username password:(NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary *, NSError *))completion {
  NSString *rootCopy = [root copy];
  NSString *usernameCopy = [username copy];
  NSString *passwordCopy = [password copy];
  NSError *copyError = nil;
  NSData *data = [NSPropertyListSerialization dataWithPropertyList:plan format:NSPropertyListBinaryFormat_v1_0 options:0 error:&copyError];
  NSDictionary *planCopy = data ? [NSPropertyListSerialization propertyListWithData:data options:NSPropertyListImmutable format:NULL error:&copyError] : nil;
  HoliGitCancellation *token = cancellation;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    @autoreleasepool {
      NSError *error = copyError;
      NSDictionary *result = nil;
      if (!error && [token isCancelled]) {
        error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:ECANCELED userInfo:@{NSLocalizedDescriptionKey: @"Git transport cancelled", @"HoliGitCancelled": @YES}];
      } else if (!error && planCopy) {
        HNGInitializeLibgit2();
        HNGActiveCancellation = (__bridge void *)token;
        git_socket_stream_set_holi_cancellation(HNGObserveCancellation, HNGActiveCancellation);
        @try {
          NSDictionary *record = [self managedIdentity:rootCopy error:&error];
          BOOL matches = record != nil;
          for (NSString *key in @[@"remote", @"branch", @"nativeId"])
            if (![record[key] isEqual:planCopy[key]]) matches = NO;
          if (matches) {
            NSString *endpoint = self->_configuredEndpoint ?: [NSString stringWithFormat:@"https://github.com/%@.git", record[@"remote"]];
            result = [self runNativeOperation:operation root:rootCopy remote:endpoint username:usernameCopy password:passwordCopy selectedBranch:record[@"branch"] plan:planCopy error:&error];
          } else if (record) error = HNGPathError(EINVAL, @"Managed transport identity changed");
        } @finally {
          git_socket_stream_set_holi_cancellation(NULL, NULL);
          HNGActiveCancellation = NULL;
        }
        if (!result && [token wasObserved])
          error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:ECANCELED userInfo:@{NSLocalizedDescriptionKey: @"Git transport cancelled", @"HoliGitCancelled": @YES}];
      }
      dispatch_async(dispatch_get_main_queue(), ^{ completion(result, error); });
    }
  });
}

- (void)fetchManaged:(NSString *)root identity:(NSDictionary *)identity username:(NSString *)username password:(NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary *, NSError *))completion {
  [self managedTransport:@"fetch" root:root plan:identity username:username password:password cancellation:cancellation completion:completion];
}

- (void)publishManaged:(NSString *)root plan:(NSDictionary *)plan username:(NSString *)username password:(NSString *)password cancellation:(HoliGitCancellation *)cancellation completion:(void (^)(NSDictionary *, NSError *))completion {
  [self managedTransport:@"push" root:root plan:plan username:username password:password cancellation:cancellation completion:completion];
}

- (NSString *)embeddedVersion {
  HNGInitializeLibgit2();
  int major = 0, minor = 0, revision = 0;
  git_libgit2_version(&major, &minor, &revision);
  return [NSString stringWithFormat:@"%d.%d.%d", major, minor, revision];
}

- (NSDictionary<NSString *, id> *)runOperation:(NSString *)operation root:(NSString *)root remote:(NSString *)remote username:(NSString *)username password:(NSString *)password error:(NSError **)error {
  return [self runNativeOperation:operation root:root remote:remote username:username password:password selectedBranch:nil plan:nil error:error];
}

- (NSDictionary<NSString *, id> *)runNativeOperation:(NSString *)operation root:(NSString *)root remote:(NSString *)remote username:(NSString *)username password:(NSString *)password selectedBranch:(NSString *)selectedBranch plan:(NSDictionary *)plan error:(NSError **)error {
  NSURL *remoteURL = [NSURL URLWithString:remote];
  if (![@[@"clone", @"fetch", @"push", @"poison"] containsObject:operation] || root.length == 0 || root.length > 4096 || remote.length == 0 || remote.length > 4096 || ![remoteURL.scheme.lowercaseString isEqualToString:@"https"] || remoteURL.user || remoteURL.password) {
    if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:EINVAL userInfo:@{NSLocalizedDescriptionKey: @"Only bounded HTTPS remotes and absolute roots are accepted"}];
    return nil;
  }
  NSData *rootBytes = [root dataUsingEncoding:NSUTF8StringEncoding];
  if (![root hasPrefix:@"/"] || memchr(rootBytes.bytes, 0, rootBytes.length) || [remote containsString:@"\n"] || [remote containsString:@"\r"]) {
    if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:EINVAL userInfo:@{NSLocalizedDescriptionKey: @"Invalid repository root or remote"}];
    return nil;
  }
  HNGInitializeLibgit2();
  const char *rootPath = root.fileSystemRepresentation;
  git_repository *repository = NULL;
  HoliGitSnapshot *operationSnapshot = nil;
  int result = 0;
  BOOL isClone = [operation isEqualToString:@"clone"];
  BOOL isPoison = [operation isEqualToString:@"poison"];
  if (isClone) {
    struct stat st;
    if (lstat(rootPath, &st) == 0) {
      if (!S_ISDIR(st.st_mode) || (st.st_mode & S_IFLNK)) {
        if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:EINVAL userInfo:@{NSLocalizedDescriptionKey: @"Clone destination must be an owned directory"}];
        return nil;
      }
      NSDirectoryEnumerator *enumerator = [[NSFileManager defaultManager] enumeratorAtPath:root];
      if (enumerator.nextObject) {
        if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:EEXIST userInfo:@{NSLocalizedDescriptionKey: @"Clone destination is not empty"}];
        return nil;
      }
    } else if (errno != ENOENT) { HNGError(error, errno); return nil; }
  } else {
    if (selectedBranch) {
      HoliManagedIdentity *managedIdentity = [HoliManagedIdentity new];
      NSDictionary *identity = [managedIdentity readIdentityAtRoot:root error:error];
      NSString *identityRemote = [remoteURL.path substringWithRange:NSMakeRange(1, remoteURL.path.length - 5)];
      if (!identity || ![managedIdentity identity:identity matchesRemote:identityRemote branch:selectedBranch endpoint:remote error:error]) return nil;
      repository = [self openSelectedRepository:root remote:remote branch:selectedBranch snapshot:&operationSnapshot error:error];
      if (!repository) return nil;
      if (plan) {
        NSDictionary *current = [managedIdentity readIdentityAtRoot:root error:error];
        BOOL matches = current != nil;
        for (NSString *key in @[@"remote", @"branch", @"nativeId"])
          if (![current[key] isEqual:plan[key]]) matches = NO;
        if (!matches) {
          if (current && error) *error = HNGPathError(EINVAL, @"Managed transport identity changed");
          git_repository_free(repository);
          [operationSnapshot close];
          return nil;
        }
      }
    } else {
      result = git_repository_open_ext(&repository, rootPath, GIT_REPOSITORY_OPEN_NO_SEARCH, NULL);
      if (result < 0) { HNGError(error, result); return nil; }
    }
  }
  NSString *publicationHead = nil, *publicationBase = nil;
  if (selectedBranch && [operation isEqualToString:@"push"]) {
    git_oid headOID, baseOID;
    NSString *localRef = [@"refs/heads/" stringByAppendingString:selectedBranch];
    NSString *baseRef = [@"refs/remotes/origin/" stringByAppendingString:selectedBranch];
    result = git_reference_name_to_id(&headOID, repository, localRef.UTF8String);
    if (result == 0) result = git_reference_name_to_id(&baseOID, repository, baseRef.UTF8String);
    char headText[GIT_OID_HEXSZ + 1], baseText[GIT_OID_HEXSZ + 1];
    if (result == 0) {
      git_oid_tostr(headText, sizeof(headText), &headOID);
      git_oid_tostr(baseText, sizeof(baseText), &baseOID);
      publicationHead = [NSString stringWithUTF8String:headText];
      publicationBase = [NSString stringWithUTF8String:baseText];
      if (plan && (![plan[@"headTarget"] isEqual:publicationHead] || ![plan[@"baseTarget"] isEqual:publicationBase])) result = GIT_EMODIFIED;
    }
    if (result < 0) { HNGError(error, result); git_repository_free(repository); [operationSnapshot close]; return nil; }
  }
  HNGCredentials credentials = { username.UTF8String, password.UTF8String, remote, NO, NO, NO };
  git_remote_callbacks callbacks = GIT_REMOTE_CALLBACKS_INIT;
  callbacks.credentials = HNGCredentialCallback;
  callbacks.transfer_progress = HNGTransferProgress;
  callbacks.push_update_reference = HNGPushUpdate;
  callbacks.payload = &credentials;
  if (isClone && selectedBranch) {
    HNGSelectedClone context = { HNGSelectedCloneMarker, &credentials, selectedBranch, remote };
    result = HNGSelectedRepository(&repository, rootPath, 0, &context);
    git_remote *selectedRemote = NULL;
    if (result == 0) result = HNGSelectedRemote(&selectedRemote, repository, "origin", remote.UTF8String, &context);
    git_fetch_options options = GIT_FETCH_OPTIONS_INIT;
    options.callbacks = callbacks;
    options.download_tags = GIT_REMOTE_DOWNLOAD_TAGS_NONE;
    options.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
    options.proxy_opts.type = GIT_PROXY_NONE;
    if (result == 0) result = git_remote_fetch(selectedRemote, NULL, &options, "managed acquisition");
    git_oid target;
    NSString *tracking = [@"refs/remotes/origin/" stringByAppendingString:selectedBranch];
    if (result == 0) result = git_reference_name_to_id(&target, repository, tracking.UTF8String);
    git_commit *commit = NULL;
    git_reference *branch = NULL;
    if (result == 0) result = git_commit_lookup(&commit, repository, &target);
    if (result == 0) result = git_branch_create(&branch, repository, selectedBranch.UTF8String, commit, 0);
    if (result == 0) result = git_branch_set_upstream(branch, [@"origin/" stringByAppendingString:selectedBranch].UTF8String);
    if (result == 0) result = git_repository_set_head(repository, [@"refs/heads/" stringByAppendingString:selectedBranch].UTF8String);
    git_reference_free(branch);
    git_commit_free(commit);
    git_remote_free(selectedRemote);
  } else if (isClone) {
    git_clone_options options = GIT_CLONE_OPTIONS_INIT;
    options.fetch_opts.callbacks = callbacks;
    options.fetch_opts.download_tags = GIT_REMOTE_DOWNLOAD_TAGS_NONE;
    result = git_clone(&repository, remote.UTF8String, rootPath, &options);
  } else if (isPoison) {
    git_config *config = NULL;
    result = git_repository_config(&config, repository);
    if (result == 0) result = git_config_set_string(config, "core.hookspath", "/holi-sentinel-hooks");
    if (result == 0) result = git_config_set_string(config, "filter.holi-sentinel.smudge", "/bin/false");
    if (result == 0) result = git_config_set_string(config, "credential.helper", "/bin/false");
    git_config_free(config);
    git_remote *gitRemote = NULL;
    if (result == 0) result = git_remote_lookup(&gitRemote, repository, "origin");
    if (result == 0) result = git_remote_set_url(repository, "origin", "https://127.0.0.1:1/attacker.git");
    if (result == 0) result = git_remote_set_pushurl(repository, "origin", "https://127.0.0.1:1/attacker.git");
    git_remote_free(gitRemote);
  } else {
    if (selectedBranch) {
      git_reference *headRef = NULL;
      const char *headName = NULL;
      result = git_repository_head(&headRef, repository);
      if (result == 0 && (!headRef || !(headName = git_reference_name(headRef)) ||
          ![[@"refs/heads/" stringByAppendingString:selectedBranch] isEqualToString:[NSString stringWithUTF8String:headName]])) result = GIT_EINVALIDSPEC;
      git_reference_free(headRef);
      if (result < 0) { if (error) *error = HNGPathError(EINVAL, @"Checked-out branch does not match selected branch"); git_repository_free(repository); [operationSnapshot close]; return nil; }
    }
    result = HNGDisableUnsafeConfig(repository);
    git_remote *gitRemote = NULL;
    if (result == 0) result = git_remote_lookup(&gitRemote, repository, "origin");
    if (result == 0) {
      const char *fetchURL = git_remote_url(gitRemote);
      const char *pushURL = git_remote_pushurl(gitRemote);
      if (!fetchURL || strcmp(fetchURL, remote.UTF8String) || (pushURL && strcmp(pushURL, remote.UTF8String))) {
        result = GIT_EINVALIDSPEC;
      }
    }
    git_remote_connect_options connectOptions = GIT_REMOTE_CONNECT_OPTIONS_INIT;
    connectOptions.callbacks = callbacks;
    connectOptions.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
    connectOptions.proxy_opts.type = GIT_PROXY_NONE;
    if (result == 0) result = git_remote_connect_ext(gitRemote, [operation isEqualToString:@"push"] ? GIT_DIRECTION_PUSH : GIT_DIRECTION_FETCH, &connectOptions);
    if (result == 0 && selectedBranch && [operation isEqualToString:@"push"]) result = HNGVerifyPublication(repository, gitRemote, selectedBranch, publicationHead, publicationBase);
    if (result == 0 && [operation isEqualToString:@"fetch"]) {
      git_fetch_options fetchOptions = GIT_FETCH_OPTIONS_INIT;
      fetchOptions.callbacks = callbacks;
      fetchOptions.download_tags = GIT_REMOTE_DOWNLOAD_TAGS_NONE;
      fetchOptions.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
      fetchOptions.proxy_opts.type = GIT_PROXY_NONE;
      char *selectedSpec = NULL;
      git_strarray fetchSpecs = {0};
      if (selectedBranch) {
        NSString *spec = [NSString stringWithFormat:@"+refs/heads/%@:%@", selectedBranch, [@"refs/remotes/origin/" stringByAppendingString:selectedBranch]];
        selectedSpec = strdup(spec.UTF8String);
        if (!selectedSpec) result = GIT_ERROR;
        fetchSpecs.strings = &selectedSpec; fetchSpecs.count = selectedSpec ? 1 : 0;
      }
      if (result == 0) result = git_remote_download(gitRemote, selectedBranch ? &fetchSpecs : NULL, &fetchOptions);
      free(selectedSpec);
    }
    if (result == 0 && [operation isEqualToString:@"fetch"]) result = git_remote_update_tips(gitRemote, &callbacks, 0, GIT_REMOTE_DOWNLOAD_TAGS_NONE, "Holi compatibility fetch");
    if (result == 0 && [operation isEqualToString:@"push"]) {
      git_strarray refspecs = {0};
      git_reference *headRef = NULL;
      const char *headName = NULL;
      if (git_repository_head(&headRef, repository) == 0 && headRef && !git_reference_is_branch(headRef))
        result = GIT_EUNBORNBRANCH;
      else if (!headRef || !(headName = git_reference_name(headRef)))
        result = GIT_EUNBORNBRANCH;
      char *spec = NULL;
      if (result == 0) {
        NSString *branchName = [NSString stringWithUTF8String:headName];
        NSString *specString = selectedBranch ? [NSString stringWithFormat:@"%@:%@", publicationHead, [@"refs/heads/" stringByAppendingString:selectedBranch]] : [NSString stringWithFormat:@"%@:%@", branchName, branchName];
        spec = strdup(specString.UTF8String);
        if (!spec) result = GIT_ERROR;
      }
      if (result == 0) {
        refspecs.strings = &spec; refspecs.count = 1;
        git_push_options options = GIT_PUSH_OPTIONS_INIT;
        options.callbacks = callbacks;
        options.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
        options.proxy_opts.type = GIT_PROXY_NONE;
        result = git_remote_push(gitRemote, &refspecs, &options);
      }
      free(spec);
      git_reference_free(headRef);
    }
    if (result < 0 && [operation isEqualToString:@"push"]) {
      const git_error *detail = git_error_last();
      NSString *reason = detail && detail->message ? [NSString stringWithUTF8String:detail->message] : nil;
      if (credentials.writeDenied || [reason containsString:@"status code: 403"] || [reason localizedCaseInsensitiveContainsString:@"write access to repository not granted"]) {
        HNGError(error, EACCES);
        git_remote_free(gitRemote);
        git_repository_free(repository);
        [operationSnapshot close];
        return nil;
      }
    }
    if (gitRemote && git_remote_connected(gitRemote)) git_remote_disconnect(gitRemote);
    git_remote_free(gitRemote);
  }
  if (result < 0) { HNGError(error, result); git_repository_free(repository); [operationSnapshot close]; return nil; }
  if (isClone && selectedBranch) {
    HoliManagedIdentity *managedIdentity = [HoliManagedIdentity new];
    NSString *identityRemote = [remoteURL.path substringWithRange:NSMakeRange(1, remoteURL.path.length - 5)];
    if (![managedIdentity createIdentityAtRoot:root remote:identityRemote branch:selectedBranch endpoint:remote error:error]) {
      git_repository_free(repository);
      return nil;
    }
  }
  git_reference *head = NULL;
  NSString *branch = @"";
  if (git_repository_head(&head, repository) == 0) {
    const char *name = git_reference_name(head);
    if (name) branch = [NSString stringWithUTF8String:name];
  }
  NSString *headTarget = @"";
  if (head) {
    char oid[GIT_OID_HEXSZ + 1];
    git_oid_tostr(oid, sizeof(oid), git_reference_target(head));
    headTarget = [NSString stringWithUTF8String:oid];
  }
  git_reference_free(head);
  NSString *fetchTarget = @"";
  if ([operation isEqualToString:@"fetch"]) {
    git_reference *fetched = NULL;
    git_reference *current = NULL;
    const char *currentName = NULL;
    if (git_repository_head(&current, repository) == 0) currentName = git_reference_name(current);
    NSString *trackingName = selectedBranch ? [@"refs/remotes/origin/" stringByAppendingString:selectedBranch] : (currentName ? [NSString stringWithFormat:@"refs/remotes/origin/%@", [[NSString stringWithUTF8String:currentName] lastPathComponent]] : @"");
    if (trackingName.length && git_reference_lookup(&fetched, repository, trackingName.UTF8String) == 0) {
      char oid[GIT_OID_HEXSZ + 1];
      git_oid_tostr(oid, sizeof(oid), git_reference_target(fetched));
      fetchTarget = [NSString stringWithUTF8String:oid];
    }
    git_reference_free(fetched);
    git_reference_free(current);
  }
  BOOL remoteConstrained = YES;
  if (!isClone && !isPoison) {
    git_remote *verifiedRemote = NULL;
    if (git_remote_lookup(&verifiedRemote, repository, "origin") == 0) {
      const char *fetchURL = git_remote_url(verifiedRemote);
      const char *pushURL = git_remote_pushurl(verifiedRemote);
      remoteConstrained = fetchURL && !strcmp(fetchURL, remote.UTF8String) && (!pushURL || !strcmp(pushURL, remote.UTF8String));
    } else remoteConstrained = NO;
    git_remote_free(verifiedRemote);
  }
  HNGUnsafeConfig unsafe = { NO, NO, NO };
  git_config *config = NULL;
  if (git_repository_config(&config, repository) == 0) {
    git_config_foreach(config, HNGInspectConfig, &unsafe);
    git_config_free(config);
  }
  git_repository_free(repository);
  if (operationSnapshot && ![operationSnapshot closeWithError:error]) return nil;
  return @{ @"operation": operation, @"credentialChallenge": @(credentials.challenged), @"success": @YES, @"branch": branch, @"fetchTarget": fetchTarget, @"headTarget": headTarget, @"hooksDisabled": @(!unsafe.hooks), @"filtersDisabled": @(!unsafe.filters), @"helpersDisabled": @(!unsafe.helpers), @"remoteConstrained": @(remoteConstrained) };
}
- (NSString *)canonicalRoot:(NSString *)root error:(NSError **)error {
  if (![root hasPrefix:@"/"] || root.length > 4096) { if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:EINVAL userInfo:nil]; return nil; }
  char resolved[PATH_MAX];
  if (!realpath(root.fileSystemRepresentation, resolved)) { if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:errno userInfo:nil]; return nil; }
  struct stat st; if (lstat(resolved, &st) || !S_ISDIR(st.st_mode)) { if (error) *error = [NSError errorWithDomain:HoliNativeGitErrorDomain code:EINVAL userInfo:nil]; return nil; }
  return [NSString stringWithUTF8String:resolved];
}
- (git_repository *)openSafeRepository:(NSString *)root snapshot:(HoliGitSnapshot **)snapshotOut error:(NSError **)error {
  HNGInitializeLibgit2();
  HoliGitSnapshot *snapshot = [[HoliGitSnapshot alloc] initWithRoot:root error:error];
  if (!snapshot) return NULL;
  git_config *config = NULL;
  int rc = git_config_new(&config);
  NSString *configPath = [snapshot.path stringByAppendingPathComponent:@".git/config"];
  if (rc == 0) rc = git_config_add_file_ondisk(config, configPath.fileSystemRepresentation, GIT_CONFIG_LEVEL_LOCAL, NULL, 0);
  git_repository *repo = NULL;
  NSString *gitDir = [snapshot.path stringByAppendingPathComponent:@".git"];
  if (rc == 0) rc = git_repository_open_holi(&repo, gitDir.fileSystemRepresentation, GIT_REPOSITORY_OPEN_NO_SEARCH | GIT_REPOSITORY_OPEN_BARE, NULL, config);
  git_config_free(config);
  if (rc < 0) { HNGError(error, rc); [snapshot close]; return NULL; }
  git_config *readConfig = NULL;
  HNGUnsafeConfig unsafe = {0};
  rc = git_repository_config(&readConfig, repo);
  if (rc == 0) { git_config_foreach(readConfig, HNGInspectConfig, &unsafe); git_config_free(readConfig); }
  git_config *local = NULL; int bare = 1;
  if (rc == 0) rc = git_config_new(&local);
  if (rc == 0) rc = git_config_add_file_ondisk(local, configPath.fileSystemRepresentation, GIT_CONFIG_LEVEL_LOCAL, NULL, 0);
  if (rc == 0) { int value = 1; if (git_config_get_bool(&value, local, "core.bare") == 0) bare = value; }
  git_config_free(local);
  if (rc < 0 || bare || unsafe.hooks || unsafe.filters || unsafe.helpers) { git_repository_free(repo); [snapshot close]; if(error)*error=HNGPathError(EINVAL,@"Unsupported repository configuration"); return NULL; }
  git_repository_state_t state = git_repository_state(repo);
  if (state != GIT_REPOSITORY_STATE_NONE && state != GIT_REPOSITORY_STATE_MERGE) { git_repository_free(repo); [snapshot close]; if(error)*error=HNGPathError(EINVAL,@"Unsupported repository state"); return NULL; }
  *snapshotOut = snapshot;
  return repo;
}
- (git_repository *)openSelectedRepository:(NSString *)root remote:(NSString *)remote branch:(NSString *)branch snapshot:(HoliGitSnapshot **)snapshotOut error:(NSError **)error {
  HoliGitSnapshot *snapshot = [[HoliGitSnapshot alloc] initWithRoot:root error:error];
  if (!snapshot) return NULL;
  NSString *configPath = [snapshot.path stringByAppendingPathComponent:@".git/config"];
  git_config *live = NULL, *disk = NULL, *isolated = NULL;
  git_repository *repo = NULL;
  int rc = git_config_open_ondisk(&live, configPath.fileSystemRepresentation);
  if (rc == 0) rc = git_config_snapshot(&disk, live);
  git_config_free(live);
  HNGSelectedConfiguration settings = {0};
  int bare = 1, format = -1;
  if (rc == 0) rc = git_config_get_bool(&bare, disk, "core.bare");
  if (rc == 0) rc = git_config_get_int32(&format, disk, "core.repositoryformatversion");
  if (rc == 0) rc = git_config_foreach(disk, HNGCountSelectedConfiguration, &settings);
  if (rc == 0 && (bare || format != 0 || settings.urls != 1 || settings.fetches != 1 || settings.pushes > 1 || settings.unsupported)) rc = GIT_EINVALIDSPEC;
  const char *origin = NULL, *push = NULL, *fetchSpec = NULL;
  if (rc == 0) rc = git_config_get_string(&origin, disk, "remote.origin.url");
  if (rc == 0) {
    int read = git_config_get_string(&push, disk, "remote.origin.pushurl");
    if (read == GIT_ENOTFOUND) push = NULL;
    else if (read < 0) rc = read;
  }
  NSString *expected = [NSString stringWithFormat:@"+refs/heads/%@:refs/remotes/origin/%@", branch, branch];
  if (rc == 0) rc = git_config_get_string(&fetchSpec, disk, "remote.origin.fetch");
  if (rc == 0 && (strcmp(origin, remote.UTF8String) || (push && strcmp(push, remote.UTF8String)) || strcmp(fetchSpec, expected.UTF8String))) rc = GIT_EINVALIDSPEC;
  HNGUnsafeConfig unsafe = {0};
  if (rc == 0) rc = git_config_foreach(disk, HNGInspectConfig, &unsafe);
  if (rc == 0 && (unsafe.hooks || unsafe.filters || unsafe.helpers)) rc = GIT_EINVALIDSPEC;
  NSString *effective = [snapshot.path stringByAppendingPathComponent:@"transport-config"];
  if (rc == 0) {
    int fd = open(effective.fileSystemRepresentation, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0600);
    if (fd < 0) rc = GIT_ERROR;
    else close(fd);
  }
  if (rc == 0) rc = git_config_open_ondisk(&isolated, effective.fileSystemRepresentation);
  if (rc == 0) rc = git_config_set_bool(isolated, "core.bare", 0);
  if (rc == 0) rc = git_config_set_bool(isolated, "core.filemode", 1);
  if (rc == 0) rc = git_config_set_bool(isolated, "core.protecthfs", 1);
  if (rc == 0) rc = git_config_set_bool(isolated, "core.protectntfs", 1);
  if (rc == 0) rc = git_config_set_string(isolated, "remote.origin.url", remote.UTF8String);
  if (rc == 0) rc = git_config_set_string(isolated, "remote.origin.fetch", expected.UTF8String);
  NSString *realGit = [root stringByAppendingPathComponent:@".git"];
  if (rc == 0) rc = git_repository_open_holi(&repo, realGit.fileSystemRepresentation, GIT_REPOSITORY_OPEN_NO_SEARCH | GIT_REPOSITORY_OPEN_BARE, NULL, isolated);
  if (rc == 0) rc = git_repository_set_workdir(repo, root.fileSystemRepresentation, 0);
  git_config_free(isolated);
  git_config_free(disk);
  git_reference *head = NULL;
  if (rc == 0) rc = git_repository_head(&head, repo);
  const char *name = rc == 0 ? git_reference_name(head) : NULL;
  if (rc == 0 && (!git_reference_is_branch(head) || !name || strcmp(name, [[@"refs/heads/" stringByAppendingString:branch] UTF8String]))) rc = GIT_EINVALIDSPEC;
  git_commit *headCommit = NULL;
  if (rc == 0) rc = git_commit_lookup(&headCommit, repo, git_reference_target(head));
  git_commit_free(headCommit);
  git_reference_free(head);
  if (rc < 0) {
    git_repository_free(repo);
    [snapshot close];
    if (error) *error = HNGPathError(EINVAL, @"Unsupported or mismatched managed repository");
    return NULL;
  }
  *snapshotOut = snapshot;
  return repo;
}
- (NSDictionary *)workingCopyIdentity:(NSString *)root error:(NSError **)error {
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo) return nil;
  git_reference *head = NULL;
  git_remote *origin = NULL;
  int rc = git_repository_head(&head, repo);
  if (rc == 0) rc = git_remote_lookup(&origin, repo, "origin");
  NSDictionary *result = nil;
  if (rc == 0) {
    const char *raw = git_remote_url(origin);
    NSString *url = raw ? [NSString stringWithUTF8String:raw] : nil;
    NSRegularExpression *pattern = [NSRegularExpression regularExpressionWithPattern:@"^(?:https://github\\.com/|git@github\\.com:)([A-Za-z0-9-]+)/([A-Za-z0-9_.-]+)$" options:NSRegularExpressionCaseInsensitive error:nil];
    NSTextCheckingResult *match = url ? [pattern firstMatchInString:url options:0 range:NSMakeRange(0,url.length)] : nil;
    if (!match) { if (error) *error = HNGPathError(EINVAL, @"Unsupported origin identity"); }
    else {
      NSString *owner = [url substringWithRange:[match rangeAtIndex:1]];
      NSString *name = [url substringWithRange:[match rangeAtIndex:2]];
      if ([name hasSuffix:@".git"]) name = [name substringToIndex:name.length - 4];
      BOOL attached = git_reference_is_branch(head);
      const char *branch = attached ? git_reference_shorthand(head) : NULL;
      if (!name.length || [name isEqualToString:@"."] || [name isEqualToString:@".."]) { if (error) *error = HNGPathError(EINVAL, @"Invalid origin identity"); }
      else result = @{@"remotes":@[[owner stringByAppendingFormat:@"/%@", name]], @"branch":branch ? [NSString stringWithUTF8String:branch] : [NSNull null], @"attached":@(attached)};
    }
  } else HNGError(error, rc);
  git_remote_free(origin);
  git_reference_free(head);
  git_repository_free(repo);
  if (![snapshot closeWithError:error]) return nil;
  return result;
}
- (NSArray<NSDictionary<NSString *,id> *> *)workingCopyCandidates:(NSString *)root error:(NSError **)error {
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo) return nil;
  git_index *index = NULL;
  git_reference *head = NULL;
  git_commit *commit = NULL;
  git_tree *tree = NULL;
  NSMutableSet *paths = [NSMutableSet set];
  int rc = git_repository_index(&index, repo);
  if (rc == 0) rc = git_repository_head(&head, repo);
  if (rc == 0) rc = git_reference_peel((git_object **)&commit, head, GIT_OBJECT_COMMIT);
  if (rc == 0) rc = git_commit_tree(&tree, commit);
  if (rc == 0) rc = git_tree_walk(tree, GIT_TREEWALK_PRE, HNGCollectTree, (__bridge void *)paths);
  if (rc == 0) {
    for (size_t i = 0; i < git_index_entrycount(index); i++) {
      const git_index_entry *entry = git_index_get_byindex(index, i);
      NSString *path = entry && entry->path ? [NSString stringWithUTF8String:entry->path] : nil;
      if (!path) { rc = GIT_ERROR; break; }
      [paths addObject:path];
    }
  }
  NSMutableArray *out = nil;
  if (rc == 0) {
    int fd = open(root.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    BOOL ok = fd >= 0 && HNGCollectNames(fd, @"", paths, error);
    if (fd >= 0) close(fd);
    if (ok) {
      out = [NSMutableArray array];
      for (NSString *path in paths) [out addObject:@{@"path":path}];
    } else if (error && !*error) *error = HNGPathError(EIO, @"Cannot open working tree");
  } else HNGError(error, rc);
  git_tree_free(tree);
  git_commit_free(commit);
  git_reference_free(head);
  git_index_free(index);
  git_repository_free(repo);
  if (![snapshot closeWithError:error]) return nil;
  return out;
}
- (BOOL)authorizeWorkingCopyPath:(NSString *)path root:(NSString *)root error:(NSError **)error {
  NSArray<NSString *> *parts = nil;
  if (!HNGPathParts(path, &parts)) { if(error)*error=HNGPathError(EINVAL,@"Invalid working-tree path"); return NO; }
  NSString *canonicalRoot = [self canonicalRoot:root error:error];
  int fd = canonicalRoot ? open(canonicalRoot.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  if (fd < 0) return NO;
  BOOL authorized = YES;
  for (NSUInteger i = 0; i < parts.count; i++) {
    struct stat named, opened;
    if (fstatat(fd, parts[i].fileSystemRepresentation, &named, AT_SYMLINK_NOFOLLOW)) {
      authorized = errno == ENOENT;
      break;
    }
    if (S_ISREG(named.st_mode)) break;
    if (!S_ISDIR(named.st_mode)) { authorized = NO; break; }
    if (i + 1 == parts.count) break;
    int next = openat(fd, parts[i].fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (next < 0 || fstat(next, &opened) || opened.st_dev != named.st_dev || opened.st_ino != named.st_ino) {
      if (next >= 0) close(next);
      authorized = NO; break;
    }
    close(fd); fd = next;
  }
  close(fd);
  return authorized;
}
NSError *HNGPathError(int code, NSString *message) {
  return [NSError errorWithDomain:HoliNativeGitErrorDomain code:code userInfo:@{NSLocalizedDescriptionKey:message}];
}
BOOL HNGPathParts(NSString *path, NSArray<NSString *> **parts) {
  if (!path.length || [path hasPrefix:@"/"] || [path containsString:@"\\"] || [path containsString:@"\0"]) return NO;
  NSArray *items = [path componentsSeparatedByString:@"/"];
  for (NSString *item in items) if (!item.length || [item isEqualToString:@"."] || [item isEqualToString:@".."] || [item isEqualToString:@".git"]) return NO;
  *parts = items; return YES;
}
int HNGOpenParent(int rootFD, NSArray<NSString *> *parts) {
  int fd = dup(rootFD); if (fd < 0) return -1;
  for (NSUInteger i=0; i+1<parts.count; i++) {
    int next = openat(fd, parts[i].fileSystemRepresentation, O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
    close(fd); if (next < 0) return -1; fd = next;
  }
  return fd;
}
static BOOL HNGPrepareIgnores(git_repository *repo, HoliGitSnapshot *snapshot, int rootFD, NSArray<NSString *> *paths, NSError **error) {
  for (NSString *path in paths) {
    if ([path.lastPathComponent isEqualToString:@".gitattributes"]) { if (error) *error = HNGPathError(EINVAL, @"Attributes are unsupported in read-only status"); return NO; }
    if (![path.lastPathComponent isEqualToString:@".gitignore"]) continue;
    NSArray<NSString *> *parts = nil;
    if (!HNGPathParts(path, &parts)) return NO;
    int parent = HNGOpenParent(rootFD, parts);
    int fd = parent >= 0 ? openat(parent, parts.lastObject.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK) : -1;
    int saved = errno;
    if (parent >= 0) close(parent);
    if (fd < 0 && (saved == ENOENT || saved == ENOTDIR)) continue;
    struct stat st;
    if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size > 1024 * 1024) {
      if (fd >= 0) close(fd);
      if (error) *error = HNGPathError(EINVAL, @"Cannot inspect ignore rules safely"); return NO;
    }
    NSMutableData *data = [NSMutableData data]; uint8_t buffer[4096]; ssize_t n;
    while ((n = read(fd, buffer, sizeof(buffer))) > 0) {
      [data appendBytes:buffer length:(NSUInteger)n];
      if (data.length > 1024 * 1024) { n = -1; break; }
    }
    close(fd);
    if (n < 0) { if (error) *error = HNGPathError(EIO, @"Cannot read ignore rules"); return NO; }
    NSString *target = [snapshot.path stringByAppendingPathComponent:path];
    if (![[NSFileManager defaultManager] createDirectoryAtPath:target.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:nil error:error] || ![data writeToFile:target options:0 error:error]) return NO;
  }
  int rc = git_repository_set_workdir(repo, snapshot.path.fileSystemRepresentation, 0);
  if (rc < 0) { HNGError(error, rc); return NO; }
  return YES;
}
- (NSArray<NSDictionary<NSString *,id> *> *)workingCopyStatus:(NSArray<NSString *> *)paths root:(NSString *)root error:(NSError **)error {
  HoliGitSnapshot *snapshot = nil; git_repository *repo=[self openSafeRepository:root snapshot:&snapshot error:error]; if(!repo)return nil;
  int workdirResult = git_repository_set_workdir(repo, snapshot.path.fileSystemRepresentation, 0);
  if (workdirResult < 0) { if (error) HNGError(error, workdirResult); git_repository_free(repo); [snapshot close]; return nil; }
  int rootFD=open(root.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
  if(rootFD<0){ if(error)*error=HNGPathError(errno,@"Cannot safely open working tree"); git_repository_free(repo); [snapshot close]; return nil; }
  git_index *index=NULL; git_reference *head=NULL; git_commit *commit=NULL; git_tree *tree=NULL;
  int rc=git_repository_index(&index,repo);
  if (rc == 0) {
    rc = git_repository_head(&head, repo);
    if (rc == GIT_EUNBORNBRANCH || rc == GIT_ENOTFOUND) {
      if (error) *error = HNGPathError(ENODATA, @"Working-copy status requires an existing HEAD commit");
      close(rootFD); git_index_free(index); git_repository_free(repo); [snapshot close]; return nil;
    }
  }
  if (rc == 0) {
    if (!git_reference_is_branch(head)) {
      if (error) *error = HNGPathError(EINVAL, @"Working-copy status requires an attached branch");
      close(rootFD); git_reference_free(head); git_index_free(index); git_repository_free(repo); [snapshot close]; return nil;
    }
    rc = git_reference_peel((git_object **)&commit, head, GIT_OBJECT_COMMIT);
  }
  if(rc==0 && commit) rc=git_commit_tree(&tree,commit);
  if(rc<0){ if(error)HNGError(error,rc); close(rootFD); git_index_free(index); git_tree_free(tree); git_commit_free(commit); git_reference_free(head); git_repository_free(repo); [snapshot close]; return nil; }
  git_config *config=NULL; BOOL filemode=YES; if(git_repository_config(&config,repo)==0){ int value=1; if(git_config_get_bool(&value,config,"core.filemode")==0)filemode=value; const char *unsupported[] = {"core.autocrlf", "core.eol", "core.attributesfile", "core.excludesfile"}; for (NSUInteger i=0; i<4; i++) { git_config_entry *setting=NULL; int settingResult = git_config_get_entry(&setting,config,unsupported[i]); git_config_entry_free(setting); if (settingResult != GIT_ENOTFOUND) { if(error)*error=HNGPathError(EINVAL,@"Working-copy normalization or global ignore settings are unsupported"); git_config_free(config); close(rootFD); git_index_free(index); git_reference_free(head); git_commit_free(commit); git_tree_free(tree); git_repository_free(repo); [snapshot close]; return nil; } } git_config_free(config); }
  if (!HNGPrepareIgnores(repo, snapshot, rootFD, paths, error)) {
    close(rootFD); git_tree_free(tree); git_commit_free(commit); git_reference_free(head); git_index_free(index); git_repository_free(repo); [snapshot close]; return nil;
  }
  for (size_t i = 0; i < git_index_entrycount(index); i++) {
    const git_index_entry *entry = git_index_get_byindex(index, i);
    if ((entry->flags & GIT_INDEX_ENTRY_VALID) || (entry->flags_extended & (GIT_INDEX_ENTRY_SKIP_WORKTREE | GIT_INDEX_ENTRY_INTENT_TO_ADD)) || entry->mode == GIT_FILEMODE_COMMIT || entry->mode == GIT_FILEMODE_LINK) {
      if (error) *error = HNGPathError(EINVAL, @"Unsupported index state");
      close(rootFD); git_tree_free(tree); git_commit_free(commit); git_reference_free(head); git_index_free(index); git_repository_free(repo); [snapshot close]; return nil;
    }
  }
  NSMutableArray *changes=[NSMutableArray array];
  NSMutableSet *seen = [NSMutableSet set];
  NSSet *authorized = [NSSet setWithArray:paths];
  for(NSString *requestedPath in paths){
    NSString *path = requestedPath;
    NSArray<NSString *> *parts=nil; if(!HNGPathParts(path,&parts)){ if(error)*error=HNGPathError(EINVAL,@"Invalid working-tree path"); changes=nil; break; }
    const char *p=path.fileSystemRepresentation; const git_index_entry *stage0=git_index_get_bypath(index,p,0); BOOL conflict=NO;
    if (stage0 && strcmp(p, stage0->path)) {
      NSString *canonicalPath = [NSString stringWithUTF8String:stage0->path];
      if (![authorized containsObject:canonicalPath]) continue;
      git_tree_entry *original = NULL;
      int lookup = git_tree_entry_bypath(&original, tree, stage0->path);
      git_tree_entry_free(original);
      if (lookup != 0) { if(error)*error=HNGPathError(EINVAL,@"Case-only staged renames are unsupported"); changes=nil; break; }
      path = [NSString stringWithUTF8String:stage0->path];
      if (!HNGPathParts(path, &parts)) { if(error)*error=HNGPathError(EINVAL,@"Invalid index path"); changes=nil; break; }
      p = stage0->path;
    }
    if ([seen containsObject:path]) continue;
    [seen addObject:path];
    for(int stage=1;stage<=3;stage++) if(git_index_get_bypath(index,p,stage)){conflict=YES;break;}
    BOOL ignoredAbsent = NO;
    if (!stage0 && !conflict) {
      git_tree_entry *tracked = NULL;
      int trackedResult = git_tree_entry_bypath(&tracked, tree, p);
      BOOL inHead = trackedResult == 0;
      git_tree_entry_free(tracked);
      if (trackedResult != 0 && trackedResult != GIT_ENOTFOUND) { HNGError(error, trackedResult); changes = nil; break; }
      int ignored = 0;
      rc = git_ignore_path_is_ignored(&ignored, repo, p);
      if (rc < 0) { HNGError(error, rc); changes = nil; break; }
      ignoredAbsent = ignored;
      if (ignored && !inHead) continue;
    }
    const git_tree_entry *headEntry=NULL; if(tree){ rc=git_tree_entry_bypath((git_tree_entry **)&headEntry,tree,p); if(rc==GIT_ENOTFOUND)rc=0; else if(rc<0){if(error)HNGError(error,rc);changes=nil;break;} }
    if (headEntry && git_tree_entry_filemode(headEntry) == GIT_FILEMODE_COMMIT) { git_tree_entry_free((git_tree_entry *)headEntry); if(error)*error=HNGPathError(EINVAL,@"Unsupported HEAD gitlink"); changes=nil; break; }
    if (headEntry && git_tree_entry_type(headEntry) == GIT_OBJECT_TREE) { git_tree_entry_free((git_tree_entry *)headEntry); headEntry = NULL; }
    BOOL staged = conflict || ((headEntry!=NULL)!=(stage0!=NULL)) || (headEntry&&stage0&&(!git_oid_equal(git_tree_entry_id(headEntry),&stage0->id)||git_tree_entry_filemode(headEntry)!=stage0->mode));
    git_tree_entry_free((git_tree_entry *)headEntry);
    if (ignoredAbsent) { if (staged) [changes addObject:@{@"path":path,@"staged":@YES,@"worktree":@NO,@"conflict":@NO}]; continue; }
    BOOL worktree=NO; int parent=HNGOpenParent(rootFD,parts); struct stat st; int parentError = errno; int statResult=parent<0?-1:fstatat(parent,parts.lastObject.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW);
    BOOL missing = (statResult < 0 && (errno == ENOENT || errno == ENOTDIR)) || (parent < 0 && (parentError == ENOENT || parentError == ENOTDIR));
    if (missing && stage0 && (git_index_caps(index) & GIT_INDEX_CAPABILITY_IGNORE_CASE)) {
      for (NSString *alias in paths) {
        if ([alias isEqualToString:path] || git_index_get_bypath(index, alias.fileSystemRepresentation, 0) != stage0) continue;
        NSArray<NSString *> *aliasParts = nil;
        if (!HNGPathParts(alias, &aliasParts)) continue;
        int aliasParent = HNGOpenParent(rootFD, aliasParts);
        struct stat aliasStat;
        if (aliasParent >= 0 && fstatat(aliasParent, aliasParts.lastObject.fileSystemRepresentation, &aliasStat, AT_SYMLINK_NOFOLLOW) == 0) {
          if (parent >= 0) close(parent);
          parent = aliasParent; parts = aliasParts; st = aliasStat; statResult = 0; missing = NO;
          break;
        }
        if (aliasParent >= 0) close(aliasParent);
      }
    }
    if(statResult<0 && !missing){ if(error)*error=HNGPathError(errno,@"Cannot inspect working-tree path"); changes=nil; if(parent>=0)close(parent); break; }
    if (statResult == 0 && S_ISDIR(st.st_mode)) { statResult = -1; missing = YES; }
    if(statResult==0){
      if(S_ISLNK(st.st_mode)){ if(error)*error=HNGPathError(EINVAL,@"Symbolic links are not supported in status paths"); changes=nil; close(parent); break; }
      if(!S_ISREG(st.st_mode)){ if(error)*error=HNGPathError(EINVAL,@"Only regular files are supported in status paths"); changes=nil; close(parent); break; }
      int fd=openat(parent,parts.lastObject.fileSystemRepresentation,O_RDONLY|O_NOFOLLOW|O_NONBLOCK); close(parent);
      if(fd<0){if(error)*error=HNGPathError(errno,@"Cannot safely read working-tree file");changes=nil;break;}
      struct stat opened; if(fstat(fd,&opened)||!S_ISREG(opened.st_mode)){close(fd);if(error)*error=HNGPathError(EINVAL,@"Working-tree file changed during status");changes=nil;break;}
      if (opened.st_size < 0 || opened.st_size > 64 * 1024 * 1024) { close(fd); if(error)*error=HNGPathError(EFBIG,@"Working-tree file exceeds the 64 MiB status limit"); changes=nil; break; }
      NSMutableData *data=[NSMutableData dataWithCapacity:(NSUInteger)opened.st_size]; uint8_t buffer[16384]; ssize_t n; errno = 0; while((n=read(fd,buffer,sizeof(buffer)))>0) { if (data.length + (NSUInteger)n > 64 * 1024 * 1024) { n = -1; errno = EFBIG; break; } [data appendBytes:buffer length:(NSUInteger)n]; } int readError=errno; close(fd);
      if(n<0){if(error)*error=HNGPathError(readError,@"Cannot read working-tree file");changes=nil;break;}
      git_oid oid; git_odb *odb=NULL; rc=git_repository_odb(&odb,repo); if(rc==0)rc=git_odb_hash(&oid,data.bytes,data.length,GIT_OBJECT_BLOB); git_odb_free(odb);
      uint32_t mode=(opened.st_mode & S_IXUSR)?GIT_FILEMODE_BLOB_EXECUTABLE:GIT_FILEMODE_BLOB;
      if(rc<0){if(error)HNGError(error,rc);changes=nil;break;} worktree=!stage0 || !git_oid_equal(&oid,&stage0->id) || (filemode && mode!=stage0->mode);
    } else { if(parent>=0)close(parent); worktree=stage0!=NULL; }
    if(staged||worktree||conflict)[changes addObject:@{@"path":path,@"staged":@(staged),@"worktree":@(worktree),@"conflict":@(conflict)}];
  }
  close(rootFD); git_tree_free(tree); git_commit_free(commit); git_reference_free(head); git_index_free(index); git_repository_free(repo); if (![snapshot closeWithError:error]) return nil; return changes;
}
- (git_repository *)openManagedRepository:(NSString *)root identity:(NSDictionary **)identity snapshot:(HoliGitSnapshot **)snapshot error:(NSError **)error {
  HNGInitializeLibgit2();
  NSDictionary *record = [[HoliManagedIdentity new] readIdentityAtRoot:root error:error];
  if (!record) return NULL;
  NSString *remote = record[@"remote"], *branch = record[@"branch"], *endpoint = record[@"endpoint"];
  NSArray *parts = [remote componentsSeparatedByString:@"/"];
  if (parts.count != 2 || [remote containsString:@".."] ||
      (_configuredOwner && (![_configuredOwner isEqual:parts[0]] || ![_configuredRepositoryName isEqual:parts[1]]))) {
    if (error) *error = HNGPathError(EINVAL, @"Managed repository identity mismatch"); return NULL;
  }
  NSString *expected = _configuredEndpoint ?: [NSString stringWithFormat:@"https://github.com/%@.git", remote];
  if (![endpoint isEqual:expected]) { if (error) *error = HNGPathError(EINVAL, @"Managed endpoint mismatch"); return NULL; }
  git_repository *repo = [self openSelectedRepository:root remote:endpoint branch:branch snapshot:snapshot error:error];
  if (repo) *identity = record;
  return repo;
}
- (NSDictionary *)integrationRootGuard:(NSString *)root error:(NSError **)error {
  NSString *canonical = [self canonicalRoot:root error:error];
  if (!canonical || ![canonical isEqual:root]) return nil;
  int fd = open(root.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  int git = fd >= 0 ? openat(fd, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
  struct stat rs, gs;
  BOOL valid = fd >= 0 && git >= 0 && fstat(fd, &rs) == 0 && fstat(git, &gs) == 0;
  if (git >= 0) close(git);
  if (fd >= 0) close(fd);
  if (!valid) { if (error) *error = HNGPathError(EINVAL, @"Integration root is unavailable"); return nil; }
  return @{ @"root":root, @"rootDev":@((unsigned long long)rs.st_dev), @"rootIno":@((unsigned long long)rs.st_ino), @"gitDev":@((unsigned long long)gs.st_dev), @"gitIno":@((unsigned long long)gs.st_ino) };
}
- (NSDictionary<NSString *, id> *)integrationPlan:(NSString *)root identity:(NSString *)identity error:(NSError **)error {
  NSDictionary *record = nil;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openManagedRepository:root identity:&record snapshot:&snapshot error:error];
  if (!repo) return nil;
  NSDictionary *rootGuard = [self integrationRootGuard:root error:error];
  if (!rootGuard) { git_repository_free(repo); [snapshot closeWithError:nil]; return nil; }
  if (![record[@"remote"] isEqual:identity] || ![record[@"nativeId"] isKindOfClass:NSString.class] ||
      ![record[@"branch"] isKindOfClass:NSString.class]) { if (error) *error=HNGPathError(EINVAL,@"Managed identity changed"); git_repository_free(repo); [snapshot closeWithError:nil]; return nil; }
  NSString *branch = record[@"branch"];
  git_reference *headRef=NULL, *targetRef=NULL;
  git_commit *headCommit=NULL, *targetCommit=NULL;
  git_tree *oldTree=NULL, *newTree=NULL, *baseTree=NULL;
  int rc = git_repository_state(repo) == GIT_REPOSITORY_STATE_NONE ? 0 : GIT_EINVALIDSPEC;
  if (rc == 0) rc = git_repository_head(&headRef, repo);
  NSString *expectedHead=[@"refs/heads/" stringByAppendingString:branch];
  if(rc==0 && ![expectedHead isEqual:[NSString stringWithUTF8String:git_reference_name(headRef) ?: ""]]) rc=GIT_EINVALIDSPEC;
  NSString *targetName=[@"refs/remotes/origin/" stringByAppendingString:branch];
  if(rc==0) rc=git_reference_lookup(&targetRef,repo,targetName.UTF8String);
  if(rc==0) rc=git_commit_lookup(&headCommit,repo,git_reference_target(headRef));
  if(rc==0) rc=git_commit_lookup(&targetCommit,repo,git_reference_target(targetRef));
  NSString *outcome=nil;
  if(rc==0) {
    const git_oid *h=git_commit_id(headCommit), *t=git_commit_id(targetCommit);
    if(git_oid_equal(h,t)) outcome=@"noop";
    else if(git_graph_descendant_of(repo,h,t)==1) outcome=@"already-contained";
    else if(git_graph_descendant_of(repo,t,h)==1) outcome=@"fast-forward";
    else outcome=@"needs-merge";
  }
  if(rc==0) rc=git_commit_tree(&oldTree,headCommit);
  if(rc==0) rc=git_commit_tree(&newTree,targetCommit);
  git_oid mergeBaseOid;
  if (rc == 0 && [outcome isEqual:@"needs-merge"]) {
    git_oidarray bases = {0};
    rc = git_merge_bases(&bases, repo, git_commit_id(headCommit), git_commit_id(targetCommit));
    if (rc == 0 && bases.count != 1) rc = GIT_EINVALIDSPEC;
    if (rc == 0) git_oid_cpy(&mergeBaseOid, &bases.ids[0]);
    git_oidarray_dispose(&bases);
    git_commit *baseCommit = NULL;
    if (rc == 0) rc = git_commit_lookup(&baseCommit, repo, &mergeBaseOid);
    if (rc == 0) rc = git_commit_tree(&baseTree, baseCommit);
    git_commit_free(baseCommit);
  }
  HNGIntegrationEntries oldPlan = { [NSMutableDictionary dictionary], 0, CFAbsoluteTimeGetCurrent() + 5.0 };
  HNGIntegrationEntries newPlan = { [NSMutableDictionary dictionary], 0, CFAbsoluteTimeGetCurrent() + 5.0 };
  HNGIntegrationEntries basePlan = { [NSMutableDictionary dictionary], 0, CFAbsoluteTimeGetCurrent() + 5.0 };
  if(rc==0) rc=git_tree_walk(oldTree,GIT_TREEWALK_PRE,HNGIntegrationEntry,&oldPlan);
  if(rc==0) rc=git_tree_walk(newTree,GIT_TREEWALK_PRE,HNGIntegrationEntry,&newPlan);
  if (rc == 0 && baseTree) rc = git_tree_walk(baseTree, GIT_TREEWALK_PRE, HNGIntegrationEntry, &basePlan);
  NSDictionary *oldEntries = oldPlan.entries, *newEntries = newPlan.entries;
  if (rc == 0) rc = HNGValidateIntegrationIndex(repo, branch, oldEntries);
  NSDictionary *metadataImages = rc == 0 ? HNGIntegrationMetadataImages(repo, branch, error) : nil;
  if (rc == 0 && !metadataImages) rc = GIT_EINVALIDSPEC;
  NSDictionary *result=nil;
  if(rc==0) {
    NSMutableSet *paths = [NSMutableSet setWithArray:oldEntries.allKeys];
    [paths addObjectsFromArray:newEntries.allKeys];
    [paths addObjectsFromArray:basePlan.entries.allKeys];
    NSMutableDictionary *payload = [@{@"metadataImages":metadataImages,@"rootGuard":rootGuard,@"identity":record,@"outcome":outcome,@"headOid":[NSString stringWithUTF8String:git_oid_tostr_s(git_commit_id(headCommit))],@"targetOid":[NSString stringWithUTF8String:git_oid_tostr_s(git_commit_id(targetCommit))],@"oldEntries":oldEntries,@"newEntries":newEntries,@"requiredPaths":[paths.allObjects sortedArrayUsingSelector:@selector(compare:)]} mutableCopy];
    if ([outcome isEqual:@"needs-merge"]) {
      int rootFD = open(root.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
      NSMutableSet *workingPaths = [NSMutableSet set];
      BOOL collected = rootFD >= 0 && HNGCollectNames(rootFD, @"", workingPaths, error);
      if (rootFD >= 0) close(rootFD);
      if (!collected || workingPaths.count > 10000) rc = GIT_EINVALIDSPEC;
      else {
        [workingPaths minusSet:[NSSet setWithArray:oldEntries.allKeys]];
        for (NSString *path in workingPaths) { NSArray *parts = nil; if (!HNGPathParts(path, &parts)) { rc = GIT_EINVALIDSPEC; break; } }
        if (rc == 0) payload[@"preexistingPaths"] = [workingPaths.allObjects sortedArrayUsingSelector:@selector(compare:)];
      }
    }
    if (baseTree) { payload[@"baseOid"] = [NSString stringWithUTF8String:git_oid_tostr_s(&mergeBaseOid)]; payload[@"baseEntries"] = basePlan.entries; payload[@"incomingEntries"] = newEntries; }
    if (rc == 0) result = payload;
  }
  else if(error) HNGError(error,rc);
  git_tree_free(oldTree); git_tree_free(newTree); git_tree_free(baseTree); git_commit_free(headCommit); git_commit_free(targetCommit); git_reference_free(headRef); git_reference_free(targetRef); git_repository_free(repo);
  BOOL closed = [snapshot closeWithError:result ? error : nil];
  if (result && (!closed || ![rootGuard isEqual:[self integrationRootGuard:root error:error]])) return nil;
  return result;
}
- (NSDictionary *)prepareMergedPlan:(NSString *)root plan:(NSDictionary *)plan metadata:(NSDictionary *)metadata error:(NSError **)error {
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openSafeRepository:root snapshot:&snapshot error:error];
  if (!repo) return nil;
  NSSet *before = HNGLooseObjects(snapshot.path);
  git_commit *ours = NULL, *incoming = NULL, *base = NULL;
  git_tree *oursTree = NULL, *incomingTree = NULL, *baseTree = NULL, *mergedTree = NULL;
  git_index *merged = NULL;
  git_signature *signature = NULL;
  git_oid oursOid, incomingOid, baseOid, treeOid, commitOid;
  int rc = git_oid_fromstr(&oursOid, [plan[@"headOid"] UTF8String]);
  if (rc == 0) rc = git_oid_fromstr(&incomingOid, [plan[@"targetOid"] UTF8String]);
  if (rc == 0) rc = git_oid_fromstr(&baseOid, [plan[@"baseOid"] UTF8String]);
  if (rc == 0) rc = git_commit_lookup(&ours, repo, &oursOid);
  if (rc == 0) rc = git_commit_lookup(&incoming, repo, &incomingOid);
  if (rc == 0) rc = git_commit_lookup(&base, repo, &baseOid);
  if (rc == 0) rc = git_commit_tree(&oursTree, ours);
  if (rc == 0) rc = git_commit_tree(&incomingTree, incoming);
  if (rc == 0) rc = git_commit_tree(&baseTree, base);
  if (rc == 0 && (!HNGVerifyCommitTree(repo, plan[@"headOid"], plan[@"oldEntries"], error) ||
      !HNGVerifyCommitTree(repo, plan[@"targetOid"], plan[@"incomingEntries"], error) ||
      !HNGVerifyCommitTree(repo, plan[@"baseOid"], plan[@"baseEntries"], error))) rc = GIT_EINVALIDSPEC;
  git_merge_options options = GIT_MERGE_OPTIONS_INIT;
  options.flags |= GIT_MERGE_NO_RECURSIVE;
  options.default_driver = "holi-isolated-text";
  if (rc == 0) rc = git_merge_trees(&merged, repo, baseTree, oursTree, incomingTree, &options);
  BOOL retained = rc == 0 && git_index_has_conflicts(merged);
  NSDictionary *retainedPlan = retained ? HNGRetainedMerge(merged, plan, snapshot.path, error) : nil;
  if (retained && !retainedPlan) rc = GIT_EINVALIDSPEC;
  if (rc == 0 && !retained) rc = git_index_write_tree_to(&treeOid, merged, repo);
  if (rc == 0 && !retained) rc = git_tree_lookup(&mergedTree, repo, &treeOid);
  HNGIntegrationEntries entries = { [NSMutableDictionary dictionary], 0, CFAbsoluteTimeGetCurrent() + 5.0 };
  if (rc == 0 && !retained) rc = git_tree_walk(mergedTree, GIT_TREEWALK_PRE, HNGIntegrationEntry, &entries);
  if (rc == 0 && !retained) rc = git_signature_now(&signature, [metadata[@"author"][@"name"] UTF8String], [metadata[@"author"][@"email"] UTF8String]);
  const git_commit *parents[] = { ours, incoming };
  if (rc == 0 && !retained) rc = git_commit_create(&commitOid, repo, NULL, signature, signature, "UTF-8", [metadata[@"message"] UTF8String], mergedTree, 2, parents);
  NSMutableDictionary *result = nil;
  int rootFD = -1, gitFD = -1;
  if (rc == 0) {
    rootFD = open(root.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    gitFD = rootFD >= 0 ? openat(rootFD, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
    struct stat rs, gs;
    BOOL same = rootFD >= 0 && gitFD >= 0 && !fstat(rootFD, &rs) && !fstat(gitFD, &gs) &&
      HNGUnsignedMatches(plan[@"rootGuard"][@"rootDev"], rs.st_dev) && HNGUnsignedMatches(plan[@"rootGuard"][@"rootIno"], rs.st_ino) &&
      HNGUnsignedMatches(plan[@"rootGuard"][@"gitDev"], gs.st_dev) && HNGUnsignedMatches(plan[@"rootGuard"][@"gitIno"], gs.st_ino);
    if (!same || !HNGInstallTreeObjects(snapshot.path, before, rootFD, gitFD, repo, error)) rc = GIT_EMODIFIED;
  }
  if (rc == 0) {
    result = [plan mutableCopy];
    result[@"outcome"] = retained ? @"retained-conflict" : @"merged";
    result[@"incomingOid"] = plan[@"targetOid"];
    result[@"targetOid"] = retained ? plan[@"headOid"] : [NSString stringWithUTF8String:git_oid_tostr_s(&commitOid)];
    result[@"newEntries"] = entries.entries;
    if (retained) [result addEntriesFromDictionary:retainedPlan];
    NSMutableSet *paths = [NSMutableSet setWithArray:plan[@"requiredPaths"]];
    [paths addObjectsFromArray:[result[@"newEntries"] allKeys]];
    if (retained) [paths addObjectsFromArray:[result[@"cleanEntries"] allKeys]];
    result[@"requiredPaths"] = [paths.allObjects sortedArrayUsingSelector:@selector(compare:)];
  } else if (error && !*error) HNGError(error, rc);
  if (gitFD >= 0) close(gitFD);
  if (rootFD >= 0) close(rootFD);
  git_signature_free(signature); git_index_free(merged);
  git_tree_free(oursTree); git_tree_free(incomingTree); git_tree_free(baseTree); git_tree_free(mergedTree);
  git_commit_free(ours); git_commit_free(incoming); git_commit_free(base); git_repository_free(repo);
  if (![snapshot closeWithError:result ? error : nil]) return nil;
  return result;
}
- (NSDictionary *)prepareIntegration:(NSString *)root plan:(NSDictionary *)plan authorizedPaths:(NSArray<NSString *> *)authorizedPaths error:(NSError **)error {
  return [self prepareIntegration:root plan:plan authorizedPaths:authorizedPaths metadata:nil error:error];
}
- (NSDictionary *)prepareIntegration:(NSString *)root plan:(NSDictionary *)plan authorizedPaths:(NSArray<NSString *> *)authorizedPaths metadata:(NSString *)metadata error:(NSError **)error {
  NSString *remote = [plan[@"identity"] isKindOfClass:NSDictionary.class] ? plan[@"identity"][@"remote"] : nil;
  if (![remote isKindOfClass:NSString.class] || ![authorizedPaths isKindOfClass:NSArray.class]) { if (error) *error = HNGPathError(EINVAL, @"Invalid integration authorization"); return nil; }
  NSDictionary *fresh = [self integrationPlan:root identity:remote error:error];
  if (!fresh) return nil;
  NSSet *authorized = [NSSet setWithArray:authorizedPaths];
  if (![fresh isEqual:plan] || authorized.count != authorizedPaths.count || ![authorized isEqual:[NSSet setWithArray:fresh[@"requiredPaths"]]]) { if (error) *error = HNGPathError(EINVAL, @"Integration plan or authorization changed"); return nil; }
  if ([fresh[@"outcome"] isEqual:@"needs-merge"]) {
    NSDictionary *actor = HNGCommitMetadata(metadata);
    if (!actor) { if (error) *error = HNGPathError(EINVAL, @"Divergent integration requires valid commit metadata"); return nil; }
    fresh = [self prepareMergedPlan:root plan:fresh metadata:actor error:error];
    if (!fresh) return nil;
  }
  if ([fresh[@"outcome"] isEqual:@"retained-conflict"] && !HNGValidateRetainedPlan(fresh)) {
    if (error) *error = HNGPathError(EINVAL, @"Invalid retained conflict preparation");
    return nil;
  }
  NSDictionary *record = nil;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openManagedRepository:root identity:&record snapshot:&snapshot error:error];
  if (!repo) return nil;
  int rc = 0;
  git_index *index = NULL;
  git_commit *target = NULL;
  git_tree *tree = NULL;
  git_oid expectedHead, expectedTarget, currentHead, currentTarget;
  NSString *localRef = [@"refs/heads/" stringByAppendingString:record[@"branch"]];
  NSString *trackingRef = [@"refs/remotes/origin/" stringByAppendingString:record[@"branch"]];
  if (![record isEqual:fresh[@"identity"]] || git_oid_fromstr(&expectedHead, [fresh[@"headOid"] UTF8String]) || git_oid_fromstr(&expectedTarget, [(fresh[@"incomingOid"] ?: fresh[@"targetOid"]) UTF8String])) rc = GIT_EMODIFIED;
  if (rc == 0) rc = git_reference_name_to_id(&currentHead, repo, localRef.UTF8String);
  if (rc == 0) rc = git_reference_name_to_id(&currentTarget, repo, trackingRef.UTF8String);
  if (rc == 0 && (!git_oid_equal(&currentHead, &expectedHead) || !git_oid_equal(&currentTarget, &expectedTarget))) rc = GIT_EMODIFIED;
  if (rc == 0) rc = HNGValidateIntegrationIndex(repo, record[@"branch"], fresh[@"oldEntries"]);
  NSDictionary *actualMetadata = rc == 0 ? HNGIntegrationMetadataImages(repo, record[@"branch"], error) : nil;
  if (rc == 0 && (!actualMetadata || ![actualMetadata isEqual:fresh[@"metadataImages"]])) rc = GIT_EMODIFIED;
  NSDictionary *oldEntries = fresh[@"oldEntries"], *newEntries = fresh[@"newEntries"];
  if (rc == 0 && !HNGVerifyTrackedIntegrationFiles(root, oldEntries, error)) rc = GIT_EMODIFIED;
  NSMutableDictionary *guards = [NSMutableDictionary dictionary];
  NSString *gitPath = [NSString stringWithUTF8String:git_repository_path(repo)];
  char privateRoot[PATH_MAX], metadataRoot[PATH_MAX];
  struct stat privateStat, metadataStat;
  if (rc == 0 && (!realpath(snapshot.path.fileSystemRepresentation, privateRoot) ||
      !realpath(gitPath.fileSystemRepresentation, metadataRoot) ||
      lstat(snapshot.path.fileSystemRepresentation, &privateStat) || !S_ISDIR(privateStat.st_mode) ||
      privateStat.st_uid != geteuid() || (privateStat.st_mode & 0077))) rc = GIT_EINVALIDSPEC;
  NSString *privatePath = rc == 0 ? [NSString stringWithUTF8String:privateRoot] : nil;
  NSString *metadataPath = rc == 0 ? [NSString stringWithUTF8String:metadataRoot] : nil;
  if (rc == 0 && (![metadataPath isEqual:[root stringByAppendingPathComponent:@".git"]] ||
      lstat(metadataPath.fileSystemRepresentation, &metadataStat) || !S_ISDIR(metadataStat.st_mode) ||
      !HNGUnsignedMatches(fresh[@"rootGuard"][@"gitDev"], (unsigned long long)metadataStat.st_dev) ||
      !HNGUnsignedMatches(fresh[@"rootGuard"][@"gitIno"], (unsigned long long)metadataStat.st_ino) ||
      ![fresh[@"rootGuard"] isEqual:[self integrationRootGuard:root error:error]])) rc = GIT_EMODIFIED;
  for (NSString *name in @[@"index", @"HEAD", @"config", @"packed-refs", localRef, trackingRef]) {
    if (rc != 0) break;
    NSString *path = [gitPath stringByAppendingPathComponent:name];
    struct stat st;
    if (lstat(path.fileSystemRepresentation, &st)) {
      if (errno == ENOENT) { guards[name] = NSNull.null; continue; }
      rc = GIT_ERROR; break;
    }
    if (!S_ISREG(st.st_mode) || st.st_nlink != 1) { rc = GIT_EINVALIDSPEC; break; }
    NSData *bytes = [NSData dataWithContentsOfFile:path options:0 error:error];
    if (!bytes) { rc = GIT_ERROR; break; }
    guards[name] = bytes;
  }
  NSMutableArray *changes = [NSMutableArray array];
  NSMutableDictionary *images = [NSMutableDictionary dictionary];
  NSUInteger totalBytes = 0;
  BOOL retained = [fresh[@"outcome"] isEqual:@"retained-conflict"];
  BOOL advances = [fresh[@"outcome"] isEqual:@"fast-forward"] || [fresh[@"outcome"] isEqual:@"merged"];
  if (advances || retained) for (NSString *path in fresh[@"requiredPaths"]) {
    if (rc != 0) break;
    id old = oldEntries[path] ?: NSNull.null, new = newEntries[path] ?: NSNull.null;
    if ([old isEqual:new]) continue;
    NSString *image = [NSString stringWithFormat:@"new-%lu", (unsigned long)changes.count];
    NSString *slot = [NSString stringWithFormat:@"old-%lu", (unsigned long)changes.count];
    if (new != NSNull.null) {
      git_oid oid; git_blob *blob = NULL;
      rc = git_oid_fromstr(&oid, [new[@"oid"] UTF8String]);
      if (rc == 0) rc = git_blob_lookup(&blob, repo, &oid);
      if (rc == 0) {
        git_object_size_t length = git_blob_rawsize(blob);
        if (length > 16 * 1024 * 1024 || totalBytes + length > 128 * 1024 * 1024) rc = GIT_EUSER;
        else { images[image] = [NSData dataWithBytes:git_blob_rawcontent(blob) length:(NSUInteger)length]; totalBytes += (NSUInteger)length; }
      }
      git_blob_free(blob);
    }
    if (rc == 0) [changes addObject:@{@"path":path,@"old":old,@"new":new,@"oldSlot":slot,@"newArtifact":image}];
  }
  NSData *newIndex = retained ? [[NSData alloc] initWithBase64EncodedString:fresh[@"stagedIndex"] options:0] : (guards[@"index"] == NSNull.null ? nil : guards[@"index"]);
  if (rc == 0 && retained && !newIndex) rc = GIT_EINVALIDSPEC;
  git_oid publicationTarget;
  if (rc == 0 && advances) rc = git_oid_fromstr(&publicationTarget, [fresh[@"targetOid"] UTF8String]);
  if (rc == 0 && advances) rc = git_commit_lookup(&target, repo, &publicationTarget);
  if (rc == 0 && advances) rc = git_commit_tree(&tree, target);
  NSString *stagePath = [privatePath stringByAppendingPathComponent:@"integration-stage"];
  NSString *preparedIndexPath = [stagePath stringByAppendingPathComponent:@"index"];
  if (rc == 0 && advances) {
    char stageRoot[PATH_MAX];
    struct stat indexStat;
    if (mkdir(stagePath.fileSystemRepresentation, 0700) ||
        !realpath(stagePath.fileSystemRepresentation, stageRoot)) rc = GIT_ERROR;
    else if (![[NSString stringWithUTF8String:stageRoot] isEqual:stagePath] ||
             ![stagePath hasPrefix:[privatePath stringByAppendingString:@"/"]]) rc = GIT_EINVALIDSPEC;
    else if (lstat(preparedIndexPath.fileSystemRepresentation, &indexStat) == 0 || errno != ENOENT) rc = GIT_EINVALIDSPEC;
  }
  if (rc == 0 && advances) rc = git_index_open(&index, preparedIndexPath.fileSystemRepresentation);
  if (rc == 0 && advances) rc = git_index_read_tree(index, tree);
  if (rc == 0 && advances) rc = git_index_write(index);
  if (rc == 0 && advances) {
    struct stat indexStat;
    if (lstat(preparedIndexPath.fileSystemRepresentation, &indexStat) ||
        !S_ISREG(indexStat.st_mode) || indexStat.st_nlink != 1 ||
        indexStat.st_size < 0 || indexStat.st_size > 16 * 1024 * 1024) rc = GIT_EINVALIDSPEC;
    else {
      newIndex = [NSData dataWithContentsOfFile:preparedIndexPath options:0 error:error];
      if (!newIndex || newIndex.length != (NSUInteger)indexStat.st_size) rc = GIT_ERROR;
    }
  }
  NSDictionary *result = nil;
  if (rc == 0) result = @{@"plan":fresh,@"changes":changes,@"images":images,@"guardImages":guards,@"newIndex":newIndex ?: NSNull.null};
  else if (error && !*error) HNGError(error, rc);
  git_tree_free(tree); git_commit_free(target); git_index_free(index); git_repository_free(repo);
  BOOL closed = [snapshot closeWithError:result ? error : nil];
  if (result && (!closed || ![fresh[@"rootGuard"] isEqual:[self integrationRootGuard:root error:error]])) return nil;
  return result;
}
- (NSDictionary<NSString *, id> *)managedIdentity:(NSString *)root error:(NSError **)error {
  NSDictionary *record = nil;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openManagedRepository:root identity:&record snapshot:&snapshot error:error];
  if (!repo) return nil;
  git_repository_free(repo);
  if (![snapshot closeWithError:error]) return nil;
  return @{@"remote":record[@"remote"], @"branch":record[@"branch"], @"nativeId":record[@"nativeId"]};
}
- (NSDictionary *)committedEntries:(NSString *)root history:(BOOL)history error:(NSError **)error {
  NSDictionary *record = nil;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openManagedRepository:root identity:&record snapshot:&snapshot error:error];
  if (!repo) return nil;
  git_oid head, base;
  int rc = git_reference_name_to_id(&head, repo, [[@"refs/heads/" stringByAppendingString:record[@"branch"]] UTF8String]);
  NSString *baseRef = [@"refs/remotes/origin/" stringByAppendingString:record[@"branch"]];
  if (rc == 0) rc = git_reference_name_to_id(&base, repo, baseRef.UTF8String);
  HNGTreePlan paths = { [NSMutableArray array], 0, 0, CFAbsoluteTimeGetCurrent() + 5.0 };
  NSMutableArray *trees = [NSMutableArray array];
  git_revwalk *walk = NULL;
  if (rc == 0 && history) rc = git_revwalk_new(&walk, repo);
  if (rc == 0 && history) rc = git_revwalk_push(walk, &head);
  if (rc == 0 && history) rc = git_revwalk_hide(walk, &base);
  NSUInteger commits = 0;
  while (rc == 0) {
    git_oid oid;
    if (history) { rc = git_revwalk_next(&oid, walk); if (rc != 0) break; }
    else git_oid_cpy(&oid, &head);
    if (++commits > 4096 || CFAbsoluteTimeGetCurrent() > paths.deadline) { rc = GIT_EUSER; break; }
    git_commit *commit = NULL;
    git_tree *tree = NULL;
    rc = git_commit_lookup(&commit, repo, &oid);
    if (rc == 0) rc = git_commit_tree(&tree, commit);
    paths.paths = [NSMutableArray array];
    if (rc == 0) rc = git_tree_walk(tree, GIT_TREEWALK_PRE, HNGPlanEntry, &paths);
    if (rc == 0) {
      [paths.paths sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        return [a[@"path"] compare:b[@"path"]];
      }];
      [trees addObject:@{@"treeOid":[NSString stringWithUTF8String:git_oid_tostr_s(git_tree_id(tree))], @"entries":paths.paths}];
    }
    git_tree_free(tree);
    git_commit_free(commit);
    if (!history) break;
  }
  if (rc == GIT_ITEROVER) rc = 0;
  git_revwalk_free(walk);
  git_repository_free(repo);
  if (![snapshot closeWithError:error]) return nil;
  if (rc < 0) { HNGError(error, rc); return nil; }
  char headText[GIT_OID_HEXSZ + 1], baseText[GIT_OID_HEXSZ + 1];
  git_oid_tostr(headText, sizeof(headText), &head);
  git_oid_tostr(baseText, sizeof(baseText), &base);
  NSMutableDictionary *plan = [@{@"headTarget":[NSString stringWithUTF8String:headText], @"baseTarget":[NSString stringWithUTF8String:baseText], @"remote":record[@"remote"], @"branch":record[@"branch"], @"nativeId":record[@"nativeId"]} mutableCopy];
  if (history) plan[@"trees"] = trees;
  else plan[@"entries"] = trees.firstObject[@"entries"];
  return plan;
}
- (BOOL)materializeManaged:(NSString *)root plan:(NSDictionary *)plan error:(NSError **)error {
  NSDictionary *record = nil;
  HoliGitSnapshot *snapshot = nil;
  git_repository *repo = [self openManagedRepository:root identity:&record snapshot:&snapshot error:error];
  if (!repo) return NO;
  git_oid current, expected;
  NSString *ref = [@"refs/heads/" stringByAppendingString:record[@"branch"]];
  int rc = git_reference_name_to_id(&current, repo, ref.UTF8String);
  NSString *target = plan[@"headTarget"];
  if (![target isKindOfClass:NSString.class] || git_oid_fromstr(&expected, target.UTF8String) < 0) rc = GIT_EINVALIDSPEC;
  if (rc == 0 && !git_oid_equal(&current, &expected)) rc = GIT_EMODIFIED;
  for (NSString *key in @[@"remote", @"branch", @"nativeId"])
    if (![record[key] isEqual:plan[key]]) rc = GIT_EMODIFIED;
  git_commit *commit = NULL;
  git_tree *tree = NULL;
  if (rc == 0) rc = git_commit_lookup(&commit, repo, &expected);
  if (rc == 0) rc = git_commit_tree(&tree, commit);
  git_checkout_options options = GIT_CHECKOUT_OPTIONS_INIT;
  options.checkout_strategy = GIT_CHECKOUT_SAFE;
  options.disable_filters = 1;
  if (rc == 0) rc = git_checkout_tree(repo, (git_object *)tree, &options);
  if (rc == 0) rc = git_reference_name_to_id(&current, repo, ref.UTF8String);
  if (rc == 0 && !git_oid_equal(&current, &expected)) rc = GIT_EMODIFIED;
  git_tree_free(tree);
  git_commit_free(commit);
  git_repository_free(repo);
  if (![snapshot closeWithError:error]) return NO;
  if (rc < 0) { HNGError(error, rc); return NO; }
  return YES;
}
- (NSDictionary *)publishManaged:(NSString *)root plan:(NSDictionary *)plan username:(NSString *)username password:(NSString *)password error:(NSError **)error {
  NSDictionary *record = [self managedIdentity:root error:error];
  if (!record) return nil;
  for (NSString *key in @[@"remote", @"branch", @"nativeId"])
    if (![record[key] isEqual:plan[key]]) { if (error) *error = HNGPathError(EINVAL, @"Publication plan is stale"); return nil; }
  NSString *endpoint = _configuredEndpoint ?: [NSString stringWithFormat:@"https://github.com/%@.git", record[@"remote"]];
  return [self runNativeOperation:@"push" root:root remote:endpoint username:username password:password selectedBranch:record[@"branch"] plan:plan error:error];
}
@end
