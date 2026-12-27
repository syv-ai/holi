import { Application, Utils } from '@nativescript/core'
import { createGitHubCredentials } from './github-credentials'
import { nativeGitHubHttp } from './github-http.native'
import { listGitHubBranches, listGitHubRepositories } from './github-repositories'
import { createNativeCredentialStore } from './native-credentials.ios'
import { createNativeVaultAcquisition } from './native-vault-acquisition.ios'
import { createShellView } from './shell'
import { createNoteAssistance } from './note-assistance'
import {
  createFoundationModelsNoteSession,
  foundationModelsAvailability,
  startFoundationModelsText,
} from './foundation-models.ios'
import { createNoteAgentController } from './note-agent-controller'
import { createMobileShell } from './shell-model'
import { createNoteMetadata } from './note-metadata'
import { noteMetadataSettings } from './note-metadata-settings.ios'
import { createNativeVaultRoot } from './native-vault-root.ios'
import { nativeFiles } from './native-files.ios'
import { createVaultStorage } from './vault-storage'
import { createNotesBrowser } from './notes-browser'
import { createNoteDrafts } from './note-drafts'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import type { ShellDependencies } from './shell-model'

export function createProductionMobileShell() {
  const clientId = NSBundle.mainBundle.objectForInfoDictionaryKey('HoliGitHubOAuthClientID') as
    string | null
  const credentials = () => createGitHubCredentials(createNativeCredentialStore())
  const acquisition = createNativeVaultAcquisition()
  const roots = createNativeVaultRoot()
  const storages = new Map<string, ReturnType<typeof createVaultStorage>>()
  const metadata = new Map<string, ReturnType<typeof createNoteMetadata>>()
  const metadataFor = (remote: string) => {
    remote = remote.toLowerCase()
    let store = metadata.get(remote)
    if (!store) {
      store = createNoteMetadata(noteMetadataSettings, remote)
      metadata.set(remote, store)
    }
    return store
  }
  const drafts = new Map<string, ReturnType<typeof createNoteDrafts>>()
  const storageFor = (remote: string) => {
    remote = remote.toLowerCase()
    let storage = storages.get(remote)
    if (!storage) {
      storage = createVaultStorage(
        nativeFiles,
        { remote, root: roots(remote, false) },
        { createParents: false },
      )
      storages.set(remote, storage)
    }
    return storage
  }
  const draftsFor = (selection: { remote: string; branch: string }) => {
    const key = JSON.stringify([selection.remote.toLowerCase(), selection.branch])
    let draftsForSelection = drafts.get(key)
    if (!draftsForSelection) {
      const workingCopy = createManagedWorkingCopyIOS(
        {
          remote: selection.remote,
          root: roots(selection.remote, false),
          branch: selection.branch,
        },
        () => credentials().readToken() ?? undefined,
      )
      draftsForSelection = createNoteDrafts({
        ...selection,
        storage: storageFor(selection.remote),
        settings: noteMetadataSettings,
        metadataFor: () => metadataFor(selection.remote),
        recoverBeforeCheckpoint: async () => {
          await workingCopy.reopen()
        },
        commitWorkingCopy: (metadata) => workingCopy.commitLocal(metadata),
        fetchWorkingCopy: (options) => workingCopy.fetch(options),
        publishWorkingCopy: (metadata, options) => workingCopy.publish(metadata, options),
        integrateFetched: (metadata) => workingCopy.integrateFetched(metadata),
        workingCopyStatus: () => workingCopy.status(),
        inspectMerge: () => workingCopy.inspectMerge(),
        readMergeSide: (mergeId, path, side) => workingCopy.readMergeSide(mergeId, path, side),
        captureMergeResult: (mergeId) => workingCopy.captureMergeResult(mergeId),
        acknowledgeMerge: (mergeId, entries) => workingCopy.acknowledgeMerge(mergeId, entries),
        completeMerge: (mergeId, acknowledgmentId, metadata) =>
          workingCopy.completeMerge(mergeId, acknowledgmentId, metadata),
        abortMerge: (mergeId) => workingCopy.abortMerge(mergeId),
      })
      drafts.set(key, draftsForSelection)
    }
    return draftsForSelection
  }
  const deps: ShellDependencies = {
    credentials,
    authOptions: { clientId: clientId ?? '', fetch: nativeGitHubHttp.deviceAuth },
    openUrl: async (url) => await Utils.openUrlAsync(url),
    restoreVault: () => acquisition.restore(),
    openVault: (selection) => acquisition.open(selection),
    listVaults: () => acquisition.list(),
    listRepositories: async (signal) => {
      const token = credentials().readToken()
      if (!token) throw new Error('Sign in required')
      return listGitHubRepositories({ token, fetch: nativeGitHubHttp.repositories, signal })
    },
    listBranches: async (remote, signal) => {
      const token = credentials().readToken()
      if (!token) throw new Error('Sign in required')
      return listGitHubBranches({ remote, token, fetch: nativeGitHubHttp.branches, signal })
    },
    acquireVault: (selection, signal) => acquisition.acquire(selection, { signal }),
    notesFor: (selection) => createNotesBrowser(storageFor(selection.remote)),
    syncFor: draftsFor,
  }
  const agent = createNoteAgentController(
    createFoundationModelsNoteSession,
    () =>
      ({
        available: '',
        'device-not-eligible': 'This device doesn’t support Apple Intelligence.',
        'apple-intelligence-not-enabled': 'Turn on Apple Intelligence in Settings.',
        'model-not-ready': 'Apple Intelligence is still getting ready.',
        unknown: 'Apple Intelligence is unavailable.',
      })[foundationModelsAvailability()],
    startFoundationModelsText,
  )
  Application.ios.addNotificationObserver(UIApplicationWillResignActiveNotification, () =>
    agent.dismiss(),
  )
  const summary = createNoteAssistance({
    availability: foundationModelsAvailability,
    start: startFoundationModelsText,
  })
  Application.on(Application.suspendEvent, () => {
    summary.invalidate()
    agent.dismiss()
    void Promise.all([...drafts.values()].map((coordinator) => coordinator.flushAll()))
  })
  return createShellView(
    (publish) =>
      createMobileShell(
        {
          ...deps,
          notesFor: (selection) =>
            createNotesBrowser(
              storageFor(selection.remote),
              () => metadataFor(selection.remote),
              draftsFor(selection).open,
              draftsFor(selection),
            ),
        },
        publish,
      ),
    summary,
    agent,
  )
}
