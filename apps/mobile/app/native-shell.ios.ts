import { Utils } from '@nativescript/core'
import { createGitHubCredentials } from './github-credentials'
import { nativeGitHubHttp } from './github-http.native'
import { listGitHubBranches, listGitHubRepositories } from './github-repositories'
import { createNativeCredentialStore } from './native-credentials.ios'
import { createNativeVaultAcquisition } from './native-vault-acquisition.ios'
import { createShellView } from './shell'
import { createMobileShell } from './shell-model'
import { createNoteMetadata } from './note-metadata'
import { noteMetadataSettings } from './note-metadata-settings.ios'
import { createNativeVaultRoot } from './native-vault-root.ios'
import { nativeFiles } from './native-files.ios'
import { createVaultStorage } from './vault-storage'
import { createNotesBrowser } from './notes-browser'
import { createNoteDrafts } from './note-drafts'
import type { ShellDependencies } from './shell-model'

export function createProductionMobileShell() {
  const clientId = NSBundle.mainBundle.objectForInfoDictionaryKey('HoliGitHubOAuthClientID') as
    string | null
  const credentials = () => createGitHubCredentials(createNativeCredentialStore())
  const acquisition = createNativeVaultAcquisition()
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
    notesFor: (selection) =>
      createNotesBrowser(
        createVaultStorage(nativeFiles, {
          remote: selection.remote,
          root: createNativeVaultRoot()(selection.remote, false),
        }),
      ),
  }
  return createShellView((publish) =>
    createMobileShell(
      {
        ...deps,
        notesFor: (selection) =>
          createNotesBrowser(
            createVaultStorage(nativeFiles, {
              remote: selection.remote,
              root: createNativeVaultRoot()(selection.remote, false),
            }),
            () => createNoteMetadata(noteMetadataSettings, selection.remote),
            createNoteDrafts({
              remote: selection.remote,
              branch: selection.branch,
              storage: createVaultStorage(nativeFiles, {
                remote: selection.remote,
                root: createNativeVaultRoot()(selection.remote, false),
              }),
              settings: noteMetadataSettings,
            }).open,
          ),
      },
      publish,
    ),
  )
}
