import { File, knownFolders, Utils } from '@nativescript/core'
import { createGitHubCredentials } from './github-credentials'
import { createGitHubHttp, type NativeRequest } from './github-http'
import { createNativeCredentialStore } from './native-credentials.ios'
import { createNativeVaultAcquisition } from './native-vault-acquisition.ios'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import { createNativeVaultSelectionRegistry } from './vault-selection-settings.ios'
import { createShellView } from './shell'
import type { ShellDependencies } from './shell-model'

export function createFixtureMobileShell() {
  const environment = NSProcessInfo.processInfo.environment
  const runId = environment.objectForKey('HOLI_MOBILE_SHELL_FIXTURE_RUN_ID') as string
  const credentials = () =>
    createGitHubCredentials(createNativeCredentialStore({ runId, slot: 'primary' }))
  const fixtureRoot = `${knownFolders.documents().path}/vaults/fixture/shell`
  const identity = HoliManagedIdentity.alloc().init()
  const identityError = new interop.Reference<NSError>()
  let record = identity.readIdentityAtRootError(fixtureRoot, identityError)
  if (!record && identityError.value?.code === 2)
    record = identity.createIdentityAtRootRemoteBranchEndpointError(
      fixtureRoot,
      'fixture/shell',
      'main',
      'https://github.com/fixture/shell.git',
      new interop.Reference<NSError>(),
    )
  if (
    !record ||
    !identity.identityMatchesRemoteBranchEndpointError(
      record,
      'fixture/shell',
      'main',
      'https://github.com/fixture/shell.git',
      new interop.Reference<NSError>(),
    )
  )
    throw new Error('Could not bind the shell checkout identity')
  const registry = createNativeVaultSelectionRegistry()
  registry.activate({ remote: 'fixture/shell', branch: 'main' })
  const reportFailure = (error: unknown) => {
    const failure = error as Error & {
      refusal?: { code: string; nativeError?: { domain: string; code: number } }
    }
    File.fromPath(`${knownFolders.documents().path}/shell-offline-probe.json`).writeTextSync(
      JSON.stringify({
        name: failure.name,
        code: failure.refusal?.code,
        native: failure.refusal?.nativeError
          ? { domain: failure.refusal.nativeError.domain, code: failure.refusal.nativeError.code }
          : undefined,
        frames: failure.stack
          ?.split('\n')
          .filter((line) => /^\s*at /.test(line))
          .slice(0, 5),
      }),
    )
  }
  const acquisition = createNativeVaultAcquisition({
    registry,
    workingCopy: (...args) => {
      File.fromPath(`${knownFolders.documents().path}/shell-offline-probe.json`).writeTextSync(
        '{"stage":"creating-working-copy"}',
      )
      try {
        const copy = createManagedWorkingCopyIOS(...args)
        return {
          ...copy,
          reopen: async () => {
            try {
              return await copy.reopen()
            } catch (error) {
              reportFailure(error)
              throw error
            }
          },
        }
      } catch (error) {
        reportFailure(error)
        throw error
      }
    },
  })
  let requestCount = 0
  const request: NativeRequest = async (options) => {
    const mode = environment.objectForKey('HOLI_MOBILE_SHELL_FIXTURE_RESPONSE') as
      string | undefined
    requestCount += 1
    if (mode === 'offline') throw new Error('Disposable GitHub response failure')
    if (mode === 'error-once' && requestCount === 1)
      throw new Error('Disposable GitHub response failure')
    const payload = options.url.endsWith('/login/device/code')
      ? {
          device_code: 'fixture-device-code',
          user_code: 'HOLI-1034',
          verification_uri: 'https://github.com/login/device',
          expires_in: 900,
          interval: 5,
        }
      : mode === 'waiting'
        ? { error: 'authorization_pending' }
        : { access_token: 'fixture-acceptance-token', token_type: 'bearer', scope: 'repo' }
    return {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      content: { toJSON: () => payload },
    } as Awaited<ReturnType<NativeRequest>>
  }
  const http = createGitHubHttp(request)
  const dependencies: ShellDependencies = {
    credentials,
    authOptions: { clientId: 'fixture-client-id', fetch: http.deviceAuth },
    openUrl: async (url) => await Utils.openUrlAsync(url),
    restoreVault: () => acquisition.restore(),
    openVault: (selection) => acquisition.open(selection),
  }
  return createShellView(dependencies)
}
