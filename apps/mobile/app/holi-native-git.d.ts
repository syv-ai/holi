/// <reference types="@nativescript/ios" />
declare class HoliNativeGit extends NSObject {
  acquireAtRootBranchUsernamePasswordCancellationCompletion(
    root: string,
    branch: string,
    username: string | null,
    password: string | null,
    cancellation: HoliGitCancellation,
    completion: (result: NSDictionary<string, NSObject> | null, error: NSError | null) => void,
  ): void
  fetchManagedIdentityUsernamePasswordCancellationCompletion(
    root: string,
    identity: NSDictionary<string, NSObject>,
    username: string,
    password: string,
    cancellation: HoliGitCancellation,
    completion: (result: NSDictionary<string, NSObject> | null, error: NSError | null) => void,
  ): void
  publishManagedPlanUsernamePasswordCancellationCompletion(
    root: string,
    plan: NSDictionary<string, NSObject>,
    username: string,
    password: string,
    cancellation: HoliGitCancellation,
    completion: (result: NSDictionary<string, NSObject> | null, error: NSError | null) => void,
  ): void
  static alloc(): HoliNativeGit
  init(): this
  initWithOwnerRepositoryNameEndpointError(
    owner: string,
    repositoryName: string,
    endpoint: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): HoliNativeGit | null
  integrateManagedIdentityAuthorizeCheckpointError(
    root: string,
    identity: string,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  integrateManagedIdentityMetadataAuthorizeCheckpointError(
    root: string,
    identity: string,
    metadata: string | null,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  recoverIntegrationAuthorizeCheckpointError(
    root: string,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  retainedMergeStatusError(
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  readRetainedMergeSideIdentityMergeIdPathSideAuthorizeError(
    root: string,
    identity: string,
    mergeId: string,
    path: string,
    side: string,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  captureRetainedMergeResultIdentityMergeIdPolicyAuthorizeError(
    root: string,
    identity: string,
    mergeId: string,
    policy: (path: string) => number,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  completeRetainedMergeIdentityMergeIdAcknowledgmentIdMetadataPolicyAuthorizeCheckpointError(
    root: string,
    identity: string,
    mergeId: string,
    acknowledgmentId: string,
    metadata: string,
    policy: (path: string) => number,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  acknowledgeRetainedMergeIdentityMergeIdResultEntriesPolicyAuthorizeCheckpointError(
    root: string,
    identity: string,
    mergeId: string,
    resultEntries: string,
    policy: (path: string) => number,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  abortRetainedMergeIdentityMergeIdAuthorizeCheckpointError(
    root: string,
    identity: string,
    mergeId: string,
    authorize: (plan: NSDictionary<string, NSObject>) => NSArray<string> | null,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  integrationRecoveryPendingError(
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  embeddedVersion(): string
  managedIdentityError(
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  integrationPlanIdentityError(
    root: string,
    identity: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  prepareIntegrationPlanAuthorizedPathsError(
    root: string,
    plan: NSDictionary<string, NSObject>,
    authorizedPaths: NSArray<string>,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  committedEntriesHistoryError(
    root: string,
    history: boolean,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  publishManagedPlanUsernamePasswordError(
    root: string,
    plan: NSDictionary<string, NSObject>,
    username: string,
    password: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  materializeManagedPlanError(
    root: string,
    plan: NSDictionary<string, NSObject>,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  canonicalRootError(
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): string | null
  workingCopyIdentityError(
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  workingCopyCandidatesError(
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSArray<NSDictionary<string, NSObject>> | null
  authorizeWorkingCopyPathRootError(
    path: string,
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  commitRecoveryPendingError(
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  recoverCommitPolicyCheckpointError(
    root: string,
    policy: (path: string) => number,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  commitWorkingCopyRemoteBranchPolicyMetadataExpectedNativeIdCheckpointError(
    root: string,
    remote: string,
    branch: string,
    policy: (path: string) => number,
    metadata: string,
    expectedNativeId: string | null,
    checkpoint: ((phase: string, path: string) => void) | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  prepareWorkingCopyTreeRemoteBranchPolicyError(
    root: string,
    remote: string,
    branch: string,
    policy: (path: string) => number,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  workingCopyStatusRootError(
    paths: NSArray<string>,
    root: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSArray<NSDictionary<string, NSObject>> | null
  runOperationRootRemoteUsernamePasswordError(
    operation: string,
    root: string,
    remote: string,
    username: string | null,
    password: string | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  runSelectedBranchOperationRootRemoteOwnerRepositoryNameBranchUsernamePasswordError(
    operation: string,
    root: string,
    remote: string,
    owner: string,
    repositoryName: string,
    branch: string,
    username: string | null,
    password: string | null,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
}
