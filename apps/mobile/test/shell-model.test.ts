import { describe, expect, it, vi } from 'vitest'
import { createGitHubCredentials, type CredentialStore } from '../app/github-credentials'
import { createMobileShell } from '../app/shell-model'
import type { DeviceAuthHttp } from '../app/device-auth'
import { AcquisitionCancelled } from '../app/working-copy'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function memoryStore(initial: string | null = null) {
  let token = initial
  const store: CredentialStore = {
    read: () => token,
    write: (value) => {
      token = value
    },
    remove: () => {
      token = null
    },
  }
  return store
}

const deviceReply = {
  device_code: 'device-code',
  user_code: 'ABCD-EFGH',
  verification_uri: 'https://github.com/login/device',
  expires_in: 600,
  interval: 0,
}

function response(json: () => Promise<unknown>) {
  return { ok: true, status: 200, json }
}

function shellFor(store: CredentialStore, fetch: DeviceAuthHttp, overrides = {}) {
  const publish = vi.fn()
  const shell = createMobileShell(
    {
      credentials: () => createGitHubCredentials(store),
      authOptions: { clientId: 'public-client', fetch, wait: async () => {} },
      openUrl: async () => true,
      restoreVault: async () => ({ remote: 'owner/repo', branch: 'main' }),
      openVault: async (selection: { remote: string; branch: string }) => selection,
      listVaults: () => [],
      listRepositories: async () => [],
      listBranches: async () => [],
      acquireVault: async (selection: { remote: string; branch: string }) => selection,
      notesFor: () => ({
        folder: async () => ({ folders: [], notes: [] }),
        note: async (path) => ({ path, text: '' }),
      }),
      ...overrides,
    },
    publish,
  )
  return { shell, publish }
}

describe('mobile shell model', () => {
  it('returns a completed local opening with its loading state settled', async () => {
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply))
    const selected = { remote: 'owner/repo', branch: 'main' }
    expect(await shell.openVault(selected)).toEqual(selected)
    expect(shell.getState()).toMatchObject({ vault: selected, vaultLoading: false })
  })

  it('discovers pushable repositories, requires a returned branch, and activates only after acquisition', async () => {
    const store = memoryStore('token')
    const repository = {
      remote: 'owner/private',
      owner: { login: 'owner', kind: 'user' as const },
      private: true,
      defaultBranch: 'missing',
      canPush: true,
    }
    let activated: { remote: string; branch: string } | undefined
    const { shell } = shellFor(store, async () => response(async () => deviceReply), {
      listRepositories: async () => [
        repository,
        { ...repository, remote: 'owner/readonly', canPush: false },
      ],
      listBranches: async () => ['main'],
      acquireVault: async (selection: { remote: string; branch: string }) => {
        activated = selection
        return selection
      },
    })
    await shell.showRepositories()
    await shell.chooseRepository('owner/readonly')
    expect(shell.getState().screen).toBe('repositories')
    await shell.chooseRepository('owner/private')
    expect(shell.getState().branch).toBeUndefined()
    await shell.acquireVault()
    expect(activated).toBeUndefined()
    shell.chooseBranch('main')
    await shell.acquireVault()
    expect(shell.getState().vault).toEqual({ remote: 'owner/private', branch: 'main' })
  })

  it('finishes local reopening and reports its failure even when GitHub is cancelled', async () => {
    const reopened = deferred<{ remote: string; branch: string }>()
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      openVault: () => reopened.promise,
    })
    await shell.restore()
    const opening = shell.openVault({ remote: 'owner/repo', branch: 'other' })
    shell.cancel()
    reopened.reject(new Error('Checkout unavailable'))
    await opening
    expect(shell.getState()).toMatchObject({
      vault: { remote: 'owner/repo', branch: 'main' },
      vaultLoading: false,
      vaultError: expect.any(String),
      auth: 'idle',
    })
  })

  it('restores a saved vault while Keychain reading fails', async () => {
    const store = memoryStore()
    store.read = () => {
      throw new Error('Keychain unavailable')
    }
    const { shell } = shellFor(store, async () => response(async () => deviceReply))
    await shell.restore()
    expect(shell.getState()).toMatchObject({
      credentialAvailable: false,
      credentialError: expect.any(String),
      vault: { remote: 'owner/repo', branch: 'main' },
      vaultLoading: false,
    })
  })

  it('keeps credential-removal failure visible for retry', async () => {
    const store = memoryStore('disposable-token')
    store.remove = () => {
      throw new Error('Keychain unavailable')
    }
    const { shell } = shellFor(store, async () => response(async () => deviceReply))
    await shell.restore()
    await shell.signOut()
    expect(shell.getState()).toMatchObject({
      credentialAvailable: true,
      credentialError: expect.any(String),
    })
    expect(createGitHubCredentials(store).readToken()).not.toBeNull()
  })

  it('cancels while the device-code response is pending', async () => {
    const body = deferred<unknown>()
    const store = memoryStore()
    const { shell } = shellFor(store, async () => response(() => body.promise))
    const signingIn = shell.signIn()
    shell.cancel()
    body.resolve(deviceReply)
    await signingIn
    expect(shell.getState()).toMatchObject({ auth: 'idle' })
    expect(shell.getState().code).toBeUndefined()
    expect(store.read()).toBeNull()
  })

  it.each(['cancel', 'dispose', 'signOut'] as const)(
    'does not store a token or publish signed-in state after %s while token JSON is pending',
    async (interruption) => {
      const tokenBody = deferred<unknown>()
      const tokenReadStarted = deferred<void>()
      let calls = 0
      const store = memoryStore()
      const { shell, publish } = shellFor(store, async () => {
        calls++
        return response(() => {
          if (calls === 1) return Promise.resolve(deviceReply)
          tokenReadStarted.resolve()
          return tokenBody.promise
        })
      })
      const signingIn = shell.signIn()
      await tokenReadStarted.promise
      const stateStart = publish.mock.calls.length
      const finish =
        interruption === 'cancel'
          ? () => shell.cancel()
          : interruption === 'dispose'
            ? () => shell.dispose()
            : () => shell.signOut()
      await finish()
      tokenBody.resolve({ access_token: 'secret-token' })
      await signingIn
      expect(store.read()).toBeNull()
      expect(
        publish.mock.calls.slice(stateStart).some(([state]) => state.credentialAvailable),
      ).toBe(false)
    },
  )

  it('persists successful authorization across model construction and sign-out', async () => {
    let calls = 0
    const store = memoryStore()
    const fetch: DeviceAuthHttp = async () => {
      calls++
      return response(async () => (calls === 1 ? deviceReply : { access_token: 'secret-token' }))
    }
    const first = shellFor(store, fetch)
    await first.shell.signIn()
    expect(first.shell.getState()).toMatchObject({ credentialAvailable: true, auth: 'idle' })
    const second = shellFor(store, fetch)
    await second.shell.restore()
    expect(second.shell.getState().credentialAvailable).toBe(true)
    await second.shell.signOut()
    expect(store.read()).toBeNull()
    const third = shellFor(store, fetch)
    await third.shell.restore()
    expect(third.shell.getState().credentialAvailable).toBe(false)
  })

  it('completes delayed offline restore when authorization is cancelled', async () => {
    const restored = deferred<{ remote: string; branch: string }>()
    const store = memoryStore()
    const { shell } = shellFor(store, async () => response(async () => deviceReply), {
      restoreVault: () => restored.promise,
    })
    const restoring = shell.restore()
    const signingIn = shell.signIn()
    shell.cancel()
    restored.resolve({ remote: 'owner/repo', branch: 'main' })
    await Promise.all([restoring, signingIn])
    expect(shell.getState()).toMatchObject({
      vault: { remote: 'owner/repo', branch: 'main' },
      vaultLoading: false,
      auth: 'idle',
    })
  })

  it('discards delayed discovery after leaving the picker and isolates published selections', async () => {
    const repositories = deferred<
      {
        remote: string
        owner: { login: string; kind: 'user' }
        private: boolean
        defaultBranch: string
        canPush: boolean
      }[]
    >()
    const selection = { remote: 'owner/repo', branch: 'main' }
    const { shell, publish } = shellFor(
      memoryStore('token'),
      async () => response(async () => deviceReply),
      {
        listVaults: () => [selection],
        listRepositories: () => repositories.promise,
      },
    )
    await shell.restore()
    const opening = shell.showRepositories()
    shell.closePicker()
    repositories.resolve([
      {
        remote: 'owner/new',
        owner: { login: 'owner', kind: 'user' },
        private: true,
        defaultBranch: 'main',
        canPush: true,
      },
    ])
    await opening
    expect(shell.getState().screen).toBe('notes')
    const exposed = shell.getState()
    exposed.remembered[0].remote = 'changed/repo'
    expect(shell.getState().remembered[0].remote).toBe('owner/repo')
    expect(publish.mock.calls.at(-1)?.[0].screen).toBe('notes')
  })

  it('holds acquisition ownership until drained and honors the native commit result after abort', async () => {
    const acquired = deferred<{ remote: string; branch: string }>()
    const remembered = { remote: 'owner/old', branch: 'main' }
    const { shell } = shellFor(
      memoryStore('token'),
      async () => response(async () => deviceReply),
      {
        listVaults: () => [remembered],
        listRepositories: async () => [
          {
            remote: 'owner/new',
            owner: { login: 'owner', kind: 'user' },
            private: true,
            defaultBranch: 'main',
            canPush: true,
          },
        ],
        listBranches: async () => ['main'],
        acquireVault: () => acquired.promise,
      },
    )
    await shell.restore()
    await shell.showRepositories()
    await shell.chooseRepository('owner/new')
    shell.chooseBranch('main')
    const acquisition = shell.acquireVault()
    shell.cancelAcquisition()
    await shell.openVault({ remote: 'owner/other', branch: 'main' })
    shell.closePicker()
    expect(shell.getState()).toMatchObject({
      acquisitionLoading: true,
      acquisitionCancelling: true,
      vault: { remote: 'owner/repo', branch: 'main' },
    })
    acquired.resolve({ remote: 'owner/new', branch: 'main' })
    await acquisition
    expect(shell.getState()).toMatchObject({
      acquisitionLoading: false,
      vault: { remote: 'owner/new', branch: 'main' },
      remembered: [remembered],
    })
  })

  it('keeps saved-list retry visible after restore and sanitizes discovery failures', async () => {
    const store = memoryStore('token')
    const secretError = new Error('native secret token')
    const { shell } = shellFor(store, async () => response(async () => deviceReply), {
      listVaults: () => {
        throw secretError
      },
      listRepositories: async () => {
        throw secretError
      },
    })
    await shell.restore()
    expect(shell.getState().vaultError).toBeTruthy()
    await shell.showRepositories()
    expect(shell.getState().discoveryError).not.toContain('native secret token')
    expect(store.read()).toBe('token')
  })

  it('classifies drained acquisition cancellation separately from native failures', async () => {
    const failure = deferred<{ remote: string; branch: string }>()
    const { shell } = shellFor(
      memoryStore('token'),
      async () => response(async () => deviceReply),
      {
        listRepositories: async () => [
          {
            remote: 'owner/new',
            owner: { login: 'owner', kind: 'user' },
            private: true,
            defaultBranch: 'main',
            canPush: true,
          },
        ],
        listBranches: async () => ['main'],
        acquireVault: () => failure.promise,
      },
    )
    await shell.showRepositories()
    await shell.chooseRepository('owner/new')
    shell.chooseBranch('main')
    const acquisition = shell.acquireVault()
    shell.cancelAcquisition()
    failure.reject(new AcquisitionCancelled())
    await acquisition
    expect(shell.getState()).toMatchObject({
      acquisitionLoading: false,
      acquisitionError: undefined,
    })
  })

  it('activates notes after restore and opening, and preserves the live browser on failed switches', async () => {
    const disposed: string[] = []
    const browser = (id: string) => ({
      folder: async () => ({ folders: [], notes: [] }),
      note: async (path: string) => ({ path, text: '' }),
      dispose: () => disposed.push(id),
    })
    let next = 0
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      notesFor: () => browser(String(++next)),
      openVault: async (selection: { remote: string; branch: string }) => selection,
    })
    await shell.restore()
    const restoredBrowser = shell.getState().browser
    expect(shell.getState().screen).toBe('notes')
    expect(restoredBrowser).toBeTruthy()
    await shell.openVault({ remote: 'owner/next', branch: 'main' })
    expect(disposed).toEqual(['1'])
    const activeBrowser = shell.getState().browser
    const openVault = vi.fn(async () => null)
    const { shell: chooser } = shellFor(
      memoryStore(),
      async () => response(async () => deviceReply),
      {
        restoreVault: async () => ({ remote: 'owner/old', branch: 'main' }),
        notesFor: () => browser('old'),
        openVault,
      },
    )
    await chooser.restore()
    chooser.showVaults()
    expect(await chooser.openVault({ remote: 'owner/missing', branch: 'main' })).toBeNull()
    expect(chooser.getState()).toMatchObject({ screen: 'vaults', vault: { remote: 'owner/old' } })
    expect(chooser.getState().browser).toBeTruthy()
    expect(activeBrowser).toBeTruthy()
  })

  it('preserves the prior browser across secondary navigation and disposes it on shell disposal', async () => {
    const dispose = vi.fn()
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      notesFor: () => ({
        folder: async () => ({ folders: [], notes: [] }),
        note: async (path: string) => ({ path, text: '' }),
        dispose,
      }),
    })
    await shell.restore()
    const browser = shell.getState().browser
    shell.showVaults()
    expect(shell.getState().screen).toBe('vaults')
    expect(shell.getState().browser).toBe(browser)
    shell.closeSecondary()
    expect(shell.getState().screen).toBe('notes')
    shell.showSettings()
    expect(shell.getState().screen).toBe('settings')
    shell.closeSecondary()
    expect(shell.getState().screen).toBe('notes')
    shell.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('ignores superseded opens and disposes the retained browser on disposal', async () => {
    const first = deferred<{ remote: string; branch: string }>()
    const dispose = vi.fn()
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      openVault: (selection: { remote: string; branch: string }) =>
        selection.remote === 'owner/slow' ? first.promise : Promise.resolve(selection),
      notesFor: () => ({
        folder: async () => ({ folders: [], notes: [] }),
        note: async (path: string) => ({ path, text: '' }),
        dispose,
      }),
    })
    const slow = shell.openVault({ remote: 'owner/slow', branch: 'main' })
    const fast = shell.openVault({ remote: 'owner/fast', branch: 'main' })
    await fast
    first.resolve({ remote: 'owner/slow', branch: 'main' })
    await slow
    expect(shell.getState()).toMatchObject({ screen: 'notes', vault: { remote: 'owner/fast' } })
    expect(dispose).not.toHaveBeenCalled()
    shell.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('keeps acquisition activation Notes-first and snapshots the selected branch', async () => {
    const selection = { remote: 'owner/new', branch: 'main' }
    let acquired: typeof selection | undefined
    const { shell } = shellFor(
      memoryStore('token'),
      async () => response(async () => deviceReply),
      {
        listRepositories: async () => [
          {
            remote: selection.remote,
            owner: { login: 'owner', kind: 'user' as const },
            private: true,
            defaultBranch: 'main',
            canPush: true,
          },
        ],
        listBranches: async () => ['main'],
        acquireVault: async (value: typeof selection) => {
          acquired = value
          return value
        },
        notesFor: () => ({
          folder: async () => ({ folders: [], notes: [] }),
          note: async (path: string) => ({ path, text: '' }),
        }),
      },
    )
    await shell.showRepositories()
    await shell.chooseRepository(selection.remote)
    shell.chooseBranch('main')
    const mutable = { ...selection }
    const acquiring = shell.acquireVault()
    mutable.branch = 'changed'
    await acquiring
    expect(acquired).toEqual(selection)
    expect(shell.getState()).toMatchObject({ screen: 'notes', vault: selection })
    expect(shell.getState().browser).toBeTruthy()
  })

  it('never opens an unsafe returned verification URL and retains the code on opener failure', async () => {
    const opened: string[] = []
    let browserCanOpen = false
    let calls = 0
    const { shell } = shellFor(
      memoryStore(),
      async () => {
        calls++
        return response(async () => ({
          ...deviceReply,
          verification_uri:
            calls === 1
              ? 'https://github.com.evil.example/login/device'
              : deviceReply.verification_uri,
        }))
      },
      {
        authOptions: {
          clientId: 'public-client',
          fetch: async () => {
            calls++
            return response(async () => ({
              ...deviceReply,
              verification_uri:
                calls === 1
                  ? 'https://github.com.evil.example/login/device'
                  : deviceReply.verification_uri,
            }))
          },
          wait: (
            _milliseconds: number,
            signal: { addEventListener(type: 'abort', listener: () => void): void },
          ) =>
            new Promise<void>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(new Error('cancelled')))
            }),
        },
        openUrl: async (url: string) => {
          opened.push(url)
          return false
        },
      },
    )
    const signingIn = shell.signIn()
    await vi.waitFor(() => expect(shell.getState().auth).toBe('waiting'))
    await shell.openVerification()
    expect(opened).toEqual([])
    expect(shell.getState().code).toBe('ABCD-EFGH')
    shell.cancel()
    await signingIn

    const retry = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      authOptions: {
        clientId: 'public-client',
        fetch: async () => response(async () => deviceReply),
        wait: (
          _milliseconds: number,
          signal: { addEventListener(type: 'abort', listener: () => void): void },
        ) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('cancelled')))
          }),
      },
      openUrl: async (url: string) => {
        opened.push(url)
        return browserCanOpen
      },
    })
    const retrying = retry.shell.signIn()
    await vi.waitFor(() => expect(retry.shell.getState().auth).toBe('waiting'))
    await retry.shell.openVerification()
    expect(retry.shell.getState()).toMatchObject({
      code: 'ABCD-EFGH',
      authError: expect.any(String),
    })
    browserCanOpen = true
    await retry.shell.openVerification()
    expect(retry.publish.mock.lastCall?.[0].authError).toBeUndefined()
    retry.shell.cancel()
    await retrying
  })
})
