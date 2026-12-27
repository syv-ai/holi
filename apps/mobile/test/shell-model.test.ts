import { describe, expect, it, vi } from 'vitest'
import { createGitHubCredentials, type CredentialStore } from '../app/github-credentials'
import { createMobileShell, type ShellDependencies } from '../app/shell-model'
import type { DeviceAuthHttp } from '../app/device-auth'
import { AcquisitionCancelled } from '../app/working-copy'
import { createNotesBrowser } from '../app/notes-browser'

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

function shellFor(
  store: CredentialStore,
  fetch: DeviceAuthHttp,
  overrides: Partial<ShellDependencies> = {},
) {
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
      notesFor: () =>
        createNotesBrowser({
          entries: async () => [],
          read: async () => {
            throw new Error('No notes')
          },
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

  it('retains the active browser on failed vault switches and retires it after a committed switch', async () => {
    let fail = false
    const disposed: string[] = []
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      openVault: (selection) =>
        fail ? Promise.reject(new Error('offline')) : Promise.resolve(selection),
      notesFor: (selection) => {
        const browser = createNotesBrowser({
          entries: async () => [],
          read: async () => {
            throw new Error('missing')
          },
        })
        const dispose = browser.dispose
        browser.dispose = () => {
          disposed.push(selection.remote)
          dispose()
        }
        return browser
      },
    })
    await shell.restore()
    const active = shell.getState().browser
    fail = true
    expect(await shell.openVault({ remote: 'owner/failed', branch: 'main' })).toBeNull()
    expect(shell.getState().browser).toBe(active)
    expect(disposed).toEqual([])
    fail = false
    expect(await shell.openVault({ remote: 'owner/next', branch: 'main' })).toEqual({
      remote: 'owner/next',
      branch: 'main',
    })
    expect(disposed).toEqual(['owner/repo'])
    shell.dispose()
    expect(disposed).toEqual(['owner/repo', 'owner/next'])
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
    await shell.restore()
    const prior = shell.getState().browser!
    await shell.showRepositories()
    await shell.chooseRepository('owner/readonly')
    expect(shell.getState().screen).toBe('repositories')
    await shell.chooseRepository('owner/private')
    expect(shell.getState().branch).toBeUndefined()
    await shell.acquireVault()
    expect(activated).toBeUndefined()
    shell.chooseBranch('main')
    await shell.acquireVault()
    expect(shell.getState()).toMatchObject({
      screen: 'notes',
      vault: { remote: 'owner/private', branch: 'main' },
      vaultError: undefined,
    })
    await expect(shell.getState().browser?.folder(null)).resolves.toEqual({
      folders: [],
      notes: [],
    })
    await expect(prior.folder(null)).rejects.toThrow()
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

  it.each(['committed', 'missing', 'failed'] as const)(
    'keeps the previous browser under the chooser until a %s offline open settles',
    async (outcome) => {
      const target = { remote: 'owner/next', branch: 'main' }
      const pending = deferred<typeof target | null>()
      const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
        openVault: () => pending.promise,
      })
      await shell.restore()
      const prior = shell.getState().browser!
      shell.showVaults()
      const opening = shell.openVault(target)
      shell.closePicker()
      shell.closeSecondary()
      expect(shell.getState()).toMatchObject({
        screen: 'vaults',
        vault: { remote: 'owner/repo' },
        vaultLoading: true,
      })
      expect(shell.getState().browser).toBe(prior)
      await expect(prior.folder(null)).resolves.toEqual({ folders: [], notes: [] })
      if (outcome === 'failed') pending.reject(new Error('Checkout unavailable'))
      else pending.resolve(outcome === 'committed' ? target : null)
      if (outcome === 'committed') {
        expect(await opening).toEqual(target)
        expect(shell.getState()).toMatchObject({
          screen: 'notes',
          vault: target,
          vaultLoading: false,
          vaultError: undefined,
        })
        await expect(prior.folder(null)).rejects.toThrow()
        const active = shell.getState().browser!
        await expect(active.folder(null)).resolves.toEqual({ folders: [], notes: [] })
        shell.dispose()
        await expect(active.folder(null)).rejects.toThrow()
      } else {
        expect(await opening).toBeNull()
        expect(shell.getState()).toMatchObject({
          screen: 'vaults',
          vault: { remote: 'owner/repo' },
          vaultLoading: false,
          vaultError: expect.any(String),
        })
        shell.closePicker()
        expect(shell.getState().screen).toBe('notes')
        expect(shell.getState().browser).toBe(prior)
        await expect(prior.folder(null)).resolves.toEqual({ folders: [], notes: [] })
      }
    },
  )

  it('preserves the prior browser across secondary navigation', async () => {
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply))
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
    expect(shell.getState().browser).toBe(browser)
  })

  it('does not replace a pending offline open with another activation', async () => {
    const target = { remote: 'owner/slow', branch: 'main' }
    const pending = deferred<typeof target>()
    const openVault = vi.fn((selection: typeof target) =>
      selection.remote === target.remote ? pending.promise : Promise.resolve(selection),
    )
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      openVault,
    })
    const slow = shell.openVault(target)
    expect(await shell.openVault({ remote: 'owner/fast', branch: 'main' })).toBeNull()
    expect(openVault).toHaveBeenCalledOnce()
    pending.resolve(target)
    expect(await slow).toEqual(target)
    expect(shell.getState()).toMatchObject({ screen: 'notes', vault: target })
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
        listBranches: async () => ['main', 'other'],
        acquireVault: async (value: typeof selection) => {
          acquired = value
          return value
        },
      },
    )
    await shell.showRepositories()
    await shell.chooseRepository(selection.remote)
    shell.chooseBranch('main')
    const acquiring = shell.acquireVault()
    shell.chooseBranch('other')
    expect(shell.getState().branch).toBe('main')
    await acquiring
    expect(acquired).toEqual(selection)
    expect(shell.getState()).toMatchObject({
      screen: 'notes',
      vault: selection,
      vaultError: undefined,
    })
    await expect(shell.getState().browser?.folder(null)).resolves.toEqual({
      folders: [],
      notes: [],
    })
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

  it('retains sync ownership until cancellation settles', async () => {
    const completion = deferred<never>()
    const openVault = vi.fn(async (selection: { remote: string; branch: string }) => selection)
    const coordinator = {
      hasPendingDrafts: () => false,
      workingCopyStatus: async () => ({ changes: [], merge: null }),
      sync: (_metadata: unknown, options: { signal: AbortSignal }) => {
        options.signal.addEventListener('abort', () => {})
        return completion.promise
      },
    }
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      openVault,
      syncFor: () =>
        coordinator as unknown as ReturnType<typeof import('../app/note-drafts').createNoteDrafts>,
    })
    await shell.restore()
    expect(shell.getState().syncStatus).toBe('unknown')
    const syncing = shell.syncVault()
    expect(shell.getState().syncRunning).toBe(true)
    shell.cancelSync()
    expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
    expect(openVault).not.toHaveBeenCalled()
    completion.reject(new AcquisitionCancelled())
    await syncing
    expect(shell.getState()).toMatchObject({ syncRunning: false, syncStatus: 'cancelled' })
    shell.dispose()
  })

  it('observes pending local work and syncs only after an explicit settings action', async () => {
    let pending = true
    let syncCalls = 0
    const coordinator = {
      hasPendingDrafts: () => pending,
      workingCopyStatus: async () => ({ changes: [], merge: null }),
      sync: async () => {
        syncCalls++
        pending = false
        return { pending: false }
      },
    }
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      syncFor: () =>
        coordinator as unknown as ReturnType<typeof import('../app/note-drafts').createNoteDrafts>,
    })
    await shell.restore()
    await vi.waitFor(() => expect(shell.getState().syncStatus).toBe('pending'))
    expect(syncCalls).toBe(0)
    shell.showSettings()
    await vi.waitFor(() => expect(shell.getState().syncStatus).toBe('pending'))
    await shell.syncVault()
    expect(syncCalls).toBe(1)
    expect(shell.getState().syncStatus).toBe('complete')
    shell.dispose()
  })

  function conflictShell() {
    const inspection = {
      id: 'merge-1',
      remote: 'owner/repo',
      branch: 'main',
      nativeId: 'native-1',
      headOID: 'a'.repeat(40),
      incomingOID: 'b'.repeat(40),
      baseOID: 'c'.repeat(40),
      conflicts: [
        {
          base: { path: 'prior/note.md', oid: 'd'.repeat(40), mode: 0o100644 },
          ours: { path: 'note.md', oid: 'e'.repeat(40), mode: 0o100644 },
          theirs: null,
        },
      ],
      oursEntries: {},
      theirsEntries: {},
      cleanEntries: {},
      acknowledged: false,
      acknowledgmentId: null,
      acknowledgedEntries: null,
    }
    const inspectMerge = vi.fn(async () => inspection)
    const readMergeSide =
      vi.fn<() => Promise<import('../app/working-copy').RetainedMergeSideRead>>()
    const coordinator = {
      hasPendingDrafts: () => false,
      workingCopyStatus: async (): Promise<{ changes: []; merge: { id: string } | null }> => ({
        changes: [],
        merge: null,
      }),
      inspectMerge,
      readMergeSide,
      abortMerge: vi.fn(async () => {}),
      sync: vi.fn(async () => ({ pending: false })),
    }
    const restoreVault = vi.fn<ShellDependencies['restoreVault']>(async () => ({
      remote: 'owner/repo',
      branch: 'main',
    }))
    const model = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      restoreVault,
      syncFor: () =>
        coordinator as unknown as ReturnType<typeof import('../app/note-drafts').createNoteDrafts>,
    })
    return { ...model, inspection, inspectMerge, readMergeSide, coordinator, restoreVault }
  }

  it('discards late result content after reinspection of the same merge', async () => {
    const { shell, coordinator } = conflictShell()
    let finish!: (value: { kind: 'text'; text: string }) => void
    const delayed = new Promise<{ kind: 'text'; text: string }>((resolve) => {
      finish = resolve
    })
    Object.assign(coordinator, { readMergeResult: () => delayed })
    await shell.restore()
    const before = (await shell.inspectRetainedMerge())!
    const read = shell.readRetainedMergeResult(before, 'note.md')
    const current = (await shell.inspectRetainedMerge())!
    finish({ kind: 'text', text: 'result' })
    expect(await read).toBeNull()
    expect(await shell.readRetainedMergeResult(current, 'note.md')).toEqual({
      kind: 'text',
      text: 'result',
    })
  })

  const absent = { present: false, bytes: null, mode: null, oid: null } as const
  const content = (...bytes: number[]) =>
    ({ present: true, bytes: new Uint8Array(bytes), mode: 0o100644, oid: 'e'.repeat(40) }) as const

  const metadata = {
    message: 'Resolve conflict',
    author: { name: 'Ada', email: 'ada@example.test' },
  }
  async function completionShell(
    reviewMerge = async () => {
      const review = { mergeId: 'merge-1', entries: {}, omissions: [] }
      return Object.freeze(review)
    },
  ) {
    const { shell, coordinator, restoreVault, publish } = conflictShell()
    const acknowledgeReviewedMerge = vi.fn(async () => ({
      acknowledgmentId: 'ack-1',
      mergeId: 'merge-1',
      resultTreeOID: 'f'.repeat(40),
    }))
    const completeMerge = vi.fn(async () => ({
      outcome: 'completed',
      branch: 'main',
      commitOID: '1'.repeat(40),
      treeOID: 'f'.repeat(40),
      parentOIDs: ['a'.repeat(40), 'b'.repeat(40)],
    }))
    Object.assign(coordinator, { reviewMerge, acknowledgeReviewedMerge, completeMerge })
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    const review = (await shell.reviewRetainedMerge(inspection))!
    return {
      shell,
      coordinator,
      completeMerge,
      inspection,
      review,
      restoreVault,
      publish,
      acknowledgeReviewedMerge,
    }
  }

  it.each(['inspection ID', 'inspection branch', 'both branches'] as const)(
    'skips review if the busy notification changes the %s',
    async (field) => {
      const { shell, coordinator, publish } = conflictShell()
      const reviewMerge = vi.fn(async () => ({ mergeId: 'merge-1', entries: {}, omissions: [] }))
      Object.assign(coordinator, { reviewMerge })
      const vault = (await shell.openVault({ remote: 'owner/repo', branch: 'main' }))!
      const inspection = (await shell.inspectRetainedMerge())!
      publish.mockImplementationOnce(() => {
        if (field === 'inspection ID') inspection.id = 'other-merge'
        else inspection.branch = 'other'
        if (field === 'both branches') vault.branch = 'other'
      })
      expect(await shell.reviewRetainedMerge(inspection)).toBeNull()
      expect(reviewMerge).not.toHaveBeenCalled()
      expect(shell.getState().recoveryRunning).toBe(false)
      shell.dispose()
    },
  )

  it.each(['receipt', 'failure'] as const)(
    'discards a late acknowledgment %s if the inspection changes on idle',
    async (outcome) => {
      const { shell, inspection, review, publish, acknowledgeReviewedMerge } =
        await completionShell()
      const result = deferred<Awaited<ReturnType<typeof acknowledgeReviewedMerge>>>()
      acknowledgeReviewedMerge.mockReturnValueOnce(result.promise)
      const pending = shell.acknowledgeRetainedMerge(review)
      expect(shell.getState().recoveryRunning).toBe(true)
      publish.mockImplementationOnce(() => {
        inspection.id = 'other-merge'
      })
      if (outcome === 'failure') result.reject(new Error('stale acknowledgment'))
      else
        result.resolve({
          acknowledgmentId: 'late',
          mergeId: review.mergeId,
          resultTreeOID: 'f'.repeat(40),
        })
      await expect(pending).resolves.toBe(false)
      inspection.id = review.mergeId
      expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
      shell.dispose()
    },
  )
  it('does not acknowledge a review whose ID changes in the busy notification', async () => {
    const { shell, review, publish, acknowledgeReviewedMerge } = await completionShell(
      async () => ({
        mergeId: 'merge-1',
        entries: {},
        omissions: [],
      }),
    )
    publish.mockImplementationOnce((state) => {
      if (state.recoveryRunning) review.mergeId = 'other-merge'
    })
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(false)
    expect(acknowledgeReviewedMerge).not.toHaveBeenCalled()
    shell.dispose()
  })

  it.each([true, false])(
    'refuses acknowledgment when dismissed on recoveryRunning=%s',
    async (running) => {
      const { shell, inspection, review, publish, acknowledgeReviewedMerge } =
        await completionShell()
      publish.mockImplementation((state) => {
        if (state.retainedMerge && state.recoveryRunning === running)
          shell.dismissRetainedMerge(inspection)
      })
      expect(await shell.acknowledgeRetainedMerge(review)).toBe(false)
      expect(acknowledgeReviewedMerge).toHaveBeenCalledTimes(running ? 0 : 1)
      expect(shell.getState().recoveryRunning).toBe(false)
      expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
      shell.dispose()
    },
  )

  it.each([true, false])(
    'discards acknowledgment detached on recoveryRunning=%s',
    async (running) => {
      const { shell, review, publish, acknowledgeReviewedMerge } = await completionShell()
      const cancellation = new AbortController()
      publish.mockImplementation((state) => {
        if (state.recoveryRunning === running) cancellation.abort()
      })
      expect(await shell.acknowledgeRetainedMerge(review, cancellation.signal)).toBe(false)
      expect(acknowledgeReviewedMerge).toHaveBeenCalledTimes(running ? 0 : 1)
      expect(await shell.acknowledgeRetainedMerge(review)).toBe(false)
      expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
      shell.dispose()
    },
  )

  it('discards an acknowledgment receipt and failure after detachment', async () => {
    for (const outcome of ['receipt', 'failure'] as const) {
      const { shell, inspection, review, acknowledgeReviewedMerge } = await completionShell()
      const cancellation = new AbortController()
      const pendingResult = deferred<{
        acknowledgmentId: string
        mergeId: string
        resultTreeOID: string
      }>()
      const failure = new Error('acknowledgment failed')
      acknowledgeReviewedMerge.mockReturnValueOnce(pendingResult.promise)
      const pending = shell.acknowledgeRetainedMerge(review, cancellation.signal)
      cancellation.abort()
      expect(shell.getState().recoveryRunning).toBe(true)
      expect(await shell.abortRetainedMerge(inspection)).toBe(false)
      if (outcome === 'receipt')
        pendingResult.resolve({
          acknowledgmentId: 'late-ack',
          mergeId: 'merge-1',
          resultTreeOID: 'f'.repeat(40),
        })
      else pendingResult.reject(failure)
      await expect(pending).resolves.toBe(false)
      expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
      expect(shell.getState().recoveryRunning).toBe(false)
      expect(await shell.acknowledgeRetainedMerge(review)).toBe(false)
      expect(await shell.reviewRetainedMerge(inspection)).not.toBeNull()
      shell.dispose()
    }
  })

  it('discards acknowledgment detached during idle notification without replacing a new review', async () => {
    const { shell, inspection, review, publish } = await completionShell()
    const cancellation = new AbortController()
    let replacement: ReturnType<typeof shell.reviewRetainedMerge> | undefined
    publish.mockImplementation((state) => {
      if (!state.recoveryRunning && !replacement) {
        replacement = shell.reviewRetainedMerge(inspection)
        cancellation.abort()
      }
    })
    expect(await shell.acknowledgeRetainedMerge(review, cancellation.signal)).toBe(false)
    const fresh = await replacement
    expect(fresh).not.toBeNull()
    expect(await shell.acknowledgeRetainedMerge(fresh!)).toBe(true)
    shell.dispose()
  })

  it('does not expose a provisional receipt to completion during idle notification', async () => {
    const { shell, review, publish, completeMerge } = await completionShell()
    let completion: Promise<boolean> | undefined
    publish.mockImplementation((state) => {
      if (!state.recoveryRunning && !completion)
        completion = shell.completeRetainedMerge(review, metadata)
    })
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
    expect(await completion).toBe(false)
    expect(completeMerge).not.toHaveBeenCalled()
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(true)
    shell.dispose()
  })

  it('requires fresh consent when the idle notification starts a new review', async () => {
    const { shell, inspection, review, publish } = await completionShell()
    let replacement: ReturnType<typeof shell.reviewRetainedMerge> | undefined
    publish.mockImplementation((state) => {
      if (!state.recoveryRunning && !replacement)
        replacement = shell.reviewRetainedMerge(inspection)
    })
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(false)
    const fresh = await replacement
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
    expect(await shell.acknowledgeRetainedMerge(fresh!)).toBe(true)
    expect(await shell.completeRetainedMerge(fresh!, metadata)).toBe(true)
    shell.dispose()
  })

  it.each(['failed', 'empty'])('retires reads and consent when restore is %s', async (outcome) => {
    const { shell, coordinator, completeMerge, inspection, review, restoreVault } =
      await completionShell()
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
    const side = deferred<typeof absent>()
    coordinator.readMergeSide.mockReturnValueOnce(side.promise)
    const read = shell.readRetainedMergeSide(inspection, 'note.md', 'theirs')
    if (outcome === 'failed') restoreVault.mockRejectedValueOnce(new Error())
    else restoreVault.mockResolvedValueOnce(null)
    await shell.restore()
    side.resolve(absent)
    expect(await read).toBeNull()
    expect(shell.getState().retainedMergeSide).toBeUndefined()
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    expect(completeMerge).not.toHaveBeenCalled()
    expect(coordinator.abortMerge).not.toHaveBeenCalled()
  })

  it('requires fresh inspection after restoration and refuses inspection while loading', async () => {
    const { shell, restoreVault, inspectMerge, inspection } = conflictShell()
    await shell.restore()
    await shell.inspectRetainedMerge()
    const pending = deferred<{ remote: string; branch: string }>()
    restoreVault.mockReturnValueOnce(pending.promise)
    const restoring = shell.restore()
    expect(shell.getState().retainedMerge).toBeUndefined()
    expect(await shell.inspectRetainedMerge()).toBeNull()
    expect(inspectMerge).toHaveBeenCalledTimes(1)
    pending.resolve({ remote: inspection.remote, branch: inspection.branch })
    await restoring
    expect(await shell.inspectRetainedMerge()).toEqual(inspection)
  })

  it('refuses abort when both the opened vault and inspection change branches together', async () => {
    const { shell, coordinator, publish } = conflictShell()
    const vault = (await shell.openVault({ remote: 'owner/repo', branch: 'main' }))!
    const inspection = (await shell.inspectRetainedMerge())!
    publish.mockImplementationOnce((state) => {
      if (!state.recoveryRunning) return
      vault.branch = 'other'
      inspection.branch = 'other'
    })
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    expect(coordinator.abortMerge).not.toHaveBeenCalled()
    expect(shell.getState().recoveryRunning).toBe(false)
    shell.dispose()
  })

  it.each([
    ['abort', 'inspection ID'],
    ['completion', 'inspection ID'],
    ['completion', 'review ID'],
    ['abort', 'branch'],
  ] as const)(
    'refuses %s when the %s changes during the busy notification',
    async (target, field) => {
      const { shell, coordinator, inspection, review, publish, completeMerge } =
        await completionShell(async () => ({ mergeId: 'merge-1', entries: {}, omissions: [] }))
      expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
      publish.mockImplementationOnce((state) => {
        if (!state.recoveryRunning) return
        if (field === 'review ID') review.mergeId = 'different-merge'
        else if (field === 'branch') inspection.branch = 'different-branch'
        else inspection.id = 'different-merge'
      })
      const result =
        target === 'abort'
          ? await shell.abortRetainedMerge(inspection)
          : await shell.completeRetainedMerge(review, metadata)
      expect(result).toBe(false)
      expect(coordinator.abortMerge).not.toHaveBeenCalled()
      expect(completeMerge).not.toHaveBeenCalled()
      expect(shell.getState().recoveryRunning).toBe(false)
      const fresh = (await shell.inspectRetainedMerge())!
      expect(fresh.id).toBe('merge-1')
      const freshReview = (await shell.reviewRetainedMerge(fresh))!
      expect(await shell.acknowledgeRetainedMerge(freshReview)).toBe(true)
      expect(await shell.completeRetainedMerge(freshReview, metadata)).toBe(true)
      shell.dispose()
    },
  )

  it.each(['abort', 'completion'] as const)(
    'consumes consent without dispatch when %s is cancelled while becoming busy',
    async (operation) => {
      const { shell, coordinator, inspection, review, publish, completeMerge } =
        await completionShell()
      expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
      const settle = (signal: AbortSignal) =>
        operation === 'abort'
          ? shell.abortRetainedMerge(inspection, signal)
          : shell.completeRetainedMerge(review, metadata, signal)
      const view = new AbortController()
      publish.mockImplementation((state) => {
        if (state.recoveryRunning) view.abort()
      })
      expect(await settle(view.signal)).toBe(false)
      expect(shell.getState().recoveryRunning).toBe(false)
      expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
      expect(coordinator.abortMerge).not.toHaveBeenCalled()
      expect(completeMerge).not.toHaveBeenCalled()
      expect(await shell.reviewRetainedMerge(inspection)).not.toBeNull()
      shell.dispose()
    },
  )

  it('preserves acknowledged consent when either settlement is pre-cancelled', async () => {
    const { shell, review, inspection } = await completionShell()
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
    const view = new AbortController()
    view.abort()
    expect(await shell.abortRetainedMerge(inspection, view.signal)).toBe(false)
    expect(await shell.completeRetainedMerge(review, metadata, view.signal)).toBe(false)
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(true)
    shell.dispose()
  })

  it('keeps the editor until an abort attempt is admitted', async () => {
    const { shell, inspection, open, publish } = await resolutionShell()
    const editor = (await open())!
    const view = new AbortController()
    view.abort()
    expect(await shell.abortRetainedMerge(inspection, view.signal)).toBe(false)
    editor.change('still attached')
    const next = new AbortController()
    publish.mockImplementation((state) => {
      if (state.recoveryRunning) next.abort()
    })
    expect(await shell.abortRetainedMerge(inspection, next.signal)).toBe(false)
    expect(() => editor.getState()).toThrow('Resolution editor is detached')
    shell.dispose()
  })

  it('reports a dispatched abort refusal even after confirmation detaches', async () => {
    const { shell, coordinator, inspection } = await completionShell()
    const gate = deferred<void>()
    coordinator.abortMerge.mockReturnValueOnce(gate.promise)
    const view = new AbortController()
    const pending = shell.abortRetainedMerge(inspection, view.signal)
    view.abort()
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    const refusal = new Error('newer work')
    gate.reject(refusal)
    await expect(pending).rejects.toBe(refusal)
    expect(shell.getState().recoveryRunning).toBe(false)
    expect(await shell.reviewRetainedMerge(inspection)).not.toBeNull()
    shell.dispose()
  })

  it('does not dispatch settlement after the busy notification dismisses its inspection', async () => {
    const { shell, coordinator, publish } = conflictShell()
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    publish.mockImplementation((state) => {
      if (state.recoveryRunning) shell.dismissRetainedMerge(inspection)
    })
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    expect(coordinator.abortMerge).not.toHaveBeenCalled()
  })

  it('skips acknowledged completion if the busy notification dismisses the inspection', async () => {
    const { shell, inspection, review, publish, completeMerge } = await completionShell()
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
    publish.mockImplementation((state) => {
      if (state.recoveryRunning) shell.dismissRetainedMerge(inspection)
    })
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
    expect(completeMerge).not.toHaveBeenCalled()
    expect(shell.getState().recoveryRunning).toBe(false)
    shell.dispose()
  })

  it('holds recovery through completion and clears the conflict only locally', async () => {
    const { shell, coordinator, completeMerge, inspection, review } = await completionShell()
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
    expect(await shell.completeRetainedMerge({ ...review }, metadata)).toBe(false)
    expect(completeMerge).not.toHaveBeenCalled()
    const hold = deferred<void>()
    const finish = completeMerge.getMockImplementation()!
    completeMerge.mockImplementationOnce(async () => {
      await hold.promise
      return finish()
    })
    const view = new AbortController()
    const pending = shell.completeRetainedMerge(review, metadata, view.signal)
    view.abort()
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
    await shell.syncVault()
    hold.resolve()
    expect(await pending).toBe(true)
    expect(shell.getState().recoveryRunning).toBe(false)
    expect(completeMerge).toHaveBeenCalledWith('merge-1', 'ack-1', metadata)
    expect(coordinator.sync).not.toHaveBeenCalled()
    expect(shell.getState()).toMatchObject({ retainedMerge: undefined, syncStatus: 'unknown' })
  })
  it.each(['review', 'refresh', 'sync', 'switch', 'abort', 'dispose', 'settings back', 'dismiss'])(
    'retires completion authority on %s',
    async (action) => {
      const { shell, coordinator, completeMerge, inspection, review } = await completionShell()
      expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
      if (action === 'dismiss') shell.dismissRetainedMerge(inspection)
      if (action === 'settings back') {
        shell.showSettings()
        shell.closeSecondary()
      }
      if (action === 'review') await shell.reviewRetainedMerge(inspection)
      if (action === 'sync') await shell.syncVault()
      if (action === 'switch') {
        await shell.openVault({ remote: 'other/repo', branch: 'main' })
        await shell.openVault({ remote: 'owner/repo', branch: 'main' })
      }
      if (['refresh', 'sync', 'switch'].includes(action))
        expect(await shell.inspectRetainedMerge()).not.toBeNull()
      if (action === 'abort') {
        coordinator.abortMerge.mockRejectedValueOnce(new Error('abort refused'))
        await expect(shell.abortRetainedMerge(inspection)).rejects.toThrow()
      }
      if (action === 'dispose') shell.dispose()
      expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
      expect(completeMerge).not.toHaveBeenCalled()
    },
  )
  it('keeps conflict evidence after completion refusal and permits fresh consent', async () => {
    const { shell, completeMerge, inspection, review } = await completionShell()
    completeMerge.mockRejectedValueOnce(new Error('completion refused'))
    await shell.acknowledgeRetainedMerge(review)
    await expect(shell.completeRetainedMerge(review, metadata)).rejects.toThrow()
    expect(shell.getState().retainedMerge?.id).toBe('merge-1')
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
    const freshReview = (await shell.reviewRetainedMerge(inspection))!
    await shell.acknowledgeRetainedMerge(freshReview)
    expect(await shell.completeRetainedMerge(freshReview, metadata)).toBe(true)
  })

  it('dismisses only the current returned inspection and retires its merge evidence', async () => {
    const { shell, coordinator } = conflictShell()
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    shell.showSettings()
    expect(shell.dismissRetainedMerge({ ...inspection })).toBe(false)
    expect(shell.dismissRetainedMerge(inspection)).toBe(true)
    expect(shell.getState()).toMatchObject({
      screen: 'settings',
      retainedMerge: undefined,
      pendingMergeSide: undefined,
      retainedMergeSide: undefined,
      retainedMergeLoading: false,
      retainedMergeError: undefined,
    })
    expect(await shell.reviewRetainedMerge(inspection)).toBeNull()
    expect(coordinator.abortMerge).not.toHaveBeenCalled()
    shell.dispose()
  })

  it('grants no authority if the view detaches as the inspection is published', async () => {
    const { shell, publish } = conflictShell()
    await shell.restore()
    const cancellation = new AbortController()
    publish.mockImplementation((state) => {
      if (state.retainedMerge) cancellation.abort()
    })
    expect(await shell.inspectRetainedMerge(cancellation.signal)).toBeNull()
    expect(shell.getState().retainedMerge).toBeUndefined()
    shell.dispose()
  })

  it('cancels a pending inspection without disturbing a replacement request', async () => {
    const { shell, coordinator, inspection } = conflictShell()
    const first = deferred<typeof inspection>()
    const second = deferred<typeof inspection>()
    coordinator.inspectMerge.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await shell.restore()
    const cancellation = new AbortController()
    const pending = shell.inspectRetainedMerge(cancellation.signal)
    cancellation.abort()
    expect(shell.getState().retainedMergeLoading).toBe(false)
    const replacement = shell.inspectRetainedMerge()
    second.resolve(inspection)
    const current = await replacement
    expect(current).toEqual(inspection)
    first.reject(new Error('inspection failed after detachment'))
    expect(await pending).toBeNull()
    expect(shell.getState()).toMatchObject({
      retainedMerge: { id: inspection.id },
      retainedMergeError: undefined,
    })
    expect(shell.dismissRetainedMerge(current!)).toBe(true)
    shell.dispose()
  })

  it('does not disturb a pending inspection for a pre-cancelled request', async () => {
    const { shell, coordinator, inspection } = conflictShell()
    const pendingInspection = deferred<typeof inspection>()
    coordinator.inspectMerge.mockReturnValueOnce(pendingInspection.promise)
    await shell.restore()
    const pending = shell.inspectRetainedMerge()
    const cancellation = new AbortController()
    cancellation.abort()
    expect(await shell.inspectRetainedMerge(cancellation.signal)).toBeNull()
    expect(shell.getState().retainedMergeLoading).toBe(true)
    pendingInspection.resolve(inspection)
    expect(await pending).toEqual(inspection)
    shell.dispose()
  })

  it.each([true, false])(
    'withholds review when dismissed on recoveryRunning=%s',
    async (running) => {
      const { shell, coordinator, publish } = conflictShell()
      const reviewMerge = vi.fn(async () => ({ mergeId: 'merge-1', entries: {}, omissions: [] }))
      Object.assign(coordinator, { reviewMerge })
      await shell.restore()
      const inspection = (await shell.inspectRetainedMerge())!
      publish.mockImplementation((state) => {
        if (state.retainedMerge && state.recoveryRunning === running)
          shell.dismissRetainedMerge(inspection)
      })
      expect(await shell.reviewRetainedMerge(inspection)).toBeNull()
      expect(reviewMerge).toHaveBeenCalledTimes(running ? 0 : 1)
      expect(shell.getState().recoveryRunning).toBe(false)
      shell.dispose()
    },
  )

  it('only hands out the replacement review started by the idle notification', async () => {
    const { shell, coordinator, publish } = conflictShell()
    const fresh = { mergeId: 'merge-1', entries: {}, omissions: ['note.md'] }
    const reviewMerge = vi
      .fn()
      .mockResolvedValueOnce({ ...fresh, omissions: [] })
      .mockResolvedValueOnce(fresh)
    const acknowledgeReviewedMerge = async () => ({
      mergeId: 'merge-1',
      acknowledgmentId: 'ack-1',
      resultTreeOID: 'f'.repeat(40),
    })
    Object.assign(coordinator, { reviewMerge, acknowledgeReviewedMerge })
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    let replacement: ReturnType<typeof shell.reviewRetainedMerge> | undefined
    publish.mockImplementation((state) => {
      if (!state.recoveryRunning && !replacement)
        replacement = shell.reviewRetainedMerge(inspection)
    })
    expect(await shell.reviewRetainedMerge(inspection)).toBeNull()
    expect(await replacement).toBe(fresh)
    expect(await shell.acknowledgeRetainedMerge(fresh)).toBe(true)
    shell.dispose()
  })

  it('does not restore a review when abort starts during the idle notification', async () => {
    const { shell, coordinator, inspection, publish } = await completionShell()
    const gate = deferred<never>()
    Object.assign(coordinator, { abortMerge: () => gate.promise })
    let abort: Promise<boolean> | undefined
    publish.mockImplementation((state) => {
      if (!state.recoveryRunning && !abort) abort = shell.abortRetainedMerge(inspection)
    })
    const result = await shell.reviewRetainedMerge(inspection)
    gate.reject(new Error('abort refused'))
    await expect(abort).rejects.toThrow('abort refused')
    expect(result).toBeNull()
    shell.dispose()
  })

  it('preserves current review and acknowledgment for a pre-aborted review', async () => {
    const { shell, inspection, review, acknowledgeReviewedMerge } = await completionShell()
    const cancellation = new AbortController()
    cancellation.abort()
    expect(await shell.reviewRetainedMerge(inspection, cancellation.signal)).toBeNull()
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
    expect(acknowledgeReviewedMerge).toHaveBeenCalledTimes(1)
    expect(await shell.reviewRetainedMerge(inspection, cancellation.signal)).toBeNull()
    expect(await shell.completeRetainedMerge(review, metadata)).toBe(true)
    shell.dispose()
  })

  it('skips dispatch when the review screen detaches during the busy notification', async () => {
    const { shell, coordinator, publish } = conflictShell()
    const reviewMerge = vi.fn(async () => ({ mergeId: 'merge-1', entries: {}, omissions: [] }))
    Object.assign(coordinator, { reviewMerge })
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    const cancellation = new AbortController()
    publish.mockImplementation((state) => {
      if (state.recoveryRunning) cancellation.abort()
    })
    expect(await shell.reviewRetainedMerge(inspection, cancellation.signal)).toBeNull()
    expect(reviewMerge).not.toHaveBeenCalled()
    expect(shell.getState().recoveryRunning).toBe(false)
    shell.dispose()
  })

  it('suppresses a detached review failure and idle-notification detachment', async () => {
    const { shell, coordinator, publish } = conflictShell()
    const failure = deferred<never>()
    Object.assign(coordinator, { reviewMerge: () => failure.promise })
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    const cancellation = new AbortController()
    publish.mockImplementation((state) => {
      if (!state.recoveryRunning) cancellation.abort()
    })
    const pending = shell.reviewRetainedMerge(inspection, cancellation.signal)
    const error = new Error('review failed')
    failure.reject(error)
    await expect(pending).resolves.toBeNull()
    await expect(shell.reviewRetainedMerge(inspection)).rejects.toBe(error)
    expect(shell.getState().recoveryRunning).toBe(false)
    shell.dispose()
  })

  it('cancels a detached retained review without releasing recovery early', async () => {
    const { shell, coordinator } = conflictShell()
    const review = deferred<{
      mergeId: string
      entries: Record<string, never>
      omissions: string[]
    }>()
    Object.assign(coordinator, { reviewMerge: () => review.promise })
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    const cancellation = new AbortController()
    const pending = shell.reviewRetainedMerge(inspection, cancellation.signal)
    cancellation.abort()
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(
      await shell.acknowledgeRetainedMerge({ mergeId: 'merge-1', entries: {}, omissions: [] }),
    ).toBe(false)
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    const result = { mergeId: 'merge-1', entries: {}, omissions: [] }
    review.resolve(result)
    expect(await pending).toBeNull()
    expect(await shell.acknowledgeRetainedMerge(result)).toBe(false)
    expect(await shell.reviewRetainedMerge(inspection)).toBe(result)
    expect(shell.getState().recoveryRunning).toBe(false)
    shell.dispose()
  })

  it('keeps admitted review owned while dismissal blocks its late result', async () => {
    const { shell, coordinator, publish } = conflictShell()
    const review = deferred<{
      mergeId: string
      entries: Record<string, never>
      omissions: string[]
    }>()
    Object.assign(coordinator, { reviewMerge: () => review.promise })
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    const pending = shell.reviewRetainedMerge(inspection)
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(shell.dismissRetainedMerge(inspection)).toBe(true)
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
    review.resolve({ mergeId: 'merge-1', entries: {}, omissions: [] })
    expect(await pending).toBeNull()
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ recoveryRunning: false }))
    shell.dispose()
  })

  it('does not let a late side read restore a dismissed inspection', async () => {
    const { shell, coordinator } = conflictShell()
    await shell.restore()
    const inspection = (await shell.inspectRetainedMerge())!
    const side = deferred<typeof absent>()
    coordinator.readMergeSide.mockReturnValueOnce(side.promise)
    const reading = shell.readRetainedMergeSide(inspection, 'prior/note.md', 'base')
    expect(shell.dismissRetainedMerge(inspection)).toBe(true)
    side.resolve(content(1, 2))
    expect(await reading).toBeNull()
    expect(shell.getState().retainedMergeSide).toBeUndefined()
    const replacement = await shell.inspectRetainedMerge()
    expect(shell.dismissRetainedMerge(inspection)).toBe(false)
    expect(shell.dismissRetainedMerge(replacement!)).toBe(true)
    shell.dispose()
  })

  it('preserves a review when acknowledgment is pre-cancelled', async () => {
    const { shell, review, acknowledgeReviewedMerge } = await completionShell()
    const cancellation = new AbortController()
    cancellation.abort()
    expect(await shell.acknowledgeRetainedMerge(review, cancellation.signal)).toBe(false)
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
    expect(acknowledgeReviewedMerge).toHaveBeenCalledOnce()
    shell.dispose()
  })

  it('returns the exact coordinator review and requires its current object for acknowledgment', async () => {
    const { shell, coordinator } = conflictShell()
    const review = Object.freeze({ mergeId: 'merge-1', entries: {}, omissions: ['note.md'] })
    const reviewMerge = vi.fn(async () => review)
    const acknowledgeReviewedMerge = vi.fn(async () => ({
      acknowledgmentId: 'ack-1',
      mergeId: 'merge-1',
      resultTreeOID: 'f'.repeat(40),
    }))
    Object.assign(coordinator, { reviewMerge, acknowledgeReviewedMerge })
    await shell.restore()
    const inspection = await shell.inspectRetainedMerge()
    const returned = await shell.reviewRetainedMerge(inspection!)
    expect(returned).toBe(review)
    expect(returned?.omissions).toEqual(['note.md'])
    expect(await shell.acknowledgeRetainedMerge({ ...review })).toBe(false)
    expect(acknowledgeReviewedMerge).not.toHaveBeenCalled()
    expect(await shell.acknowledgeRetainedMerge(review!)).toBe(true)
    expect(await shell.acknowledgeRetainedMerge(review!)).toBe(false)
    expect(acknowledgeReviewedMerge).toHaveBeenCalledOnce()
    expect(acknowledgeReviewedMerge).toHaveBeenCalledWith(review)
  })

  it('drains recovery before allowing another action and requires fresh review after refusal', async () => {
    const { shell, coordinator, publish } = conflictShell()
    const capture = deferred<void>()
    const consent = deferred<void>()
    const reviewMerge = async () => {
      await capture.promise
      return { mergeId: 'merge-1', entries: {}, omissions: [] }
    }
    const acknowledgeReviewedMerge = vi
      .fn()
      .mockReturnValueOnce(consent.promise)
      .mockResolvedValue({
        acknowledgmentId: 'ack-2',
        mergeId: 'merge-1',
        resultTreeOID: 'f'.repeat(40),
      })
    Object.assign(coordinator, { reviewMerge, acknowledgeReviewedMerge })
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    expect(await shell.reviewRetainedMerge({ ...inspected })).toBeNull()
    inspected.id = 'another-merge'
    expect(await shell.reviewRetainedMerge(inspected)).toBeNull()
    inspected.id = 'merge-1'
    const reviewing = shell.reviewRetainedMerge(inspected)
    const checkBusy = async () => {
      expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ recoveryRunning: true }))
      expect(await shell.abortRetainedMerge(inspected)).toBe(false)
      expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
      await shell.syncVault()
      expect(coordinator.sync).not.toHaveBeenCalled()
    }
    await checkBusy()
    capture.resolve()
    const review = (await reviewing)!
    const acknowledging = shell.acknowledgeRetainedMerge(review)
    await checkBusy()
    consent.reject(new Error('result changed'))
    await expect(acknowledging).rejects.toThrow()
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ recoveryRunning: false }))
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(false)
    const retry = await shell.reviewRetainedMerge(inspected)
    expect(await shell.acknowledgeRetainedMerge(retry!)).toBe(true)
  })

  it('retires retained consent after a new review, sync, A-B-A switch, and disposal', async () => {
    const { shell, coordinator } = conflictShell()
    const reviewMerge = vi.fn(async () => ({ mergeId: 'merge-1', entries: {}, omissions: [] }))
    const acknowledgeReviewedMerge = vi.fn(async () => ({
      acknowledgmentId: 'ack-1',
      mergeId: 'merge-1',
      resultTreeOID: 'f'.repeat(40),
    }))
    Object.assign(coordinator, { reviewMerge, acknowledgeReviewedMerge })
    await shell.restore()
    let inspection = await shell.inspectRetainedMerge()
    const refreshed = await shell.reviewRetainedMerge(inspection!)
    await shell.reviewRetainedMerge(inspection!)
    expect(await shell.acknowledgeRetainedMerge(refreshed!)).toBe(false)

    inspection = await shell.inspectRetainedMerge()
    const beforeSync = await shell.reviewRetainedMerge(inspection!)
    await shell.syncVault()
    expect(await shell.acknowledgeRetainedMerge(beforeSync!)).toBe(false)

    inspection = await shell.inspectRetainedMerge()
    const beforeSwitch = await shell.reviewRetainedMerge(inspection!)
    await shell.openVault({ remote: 'other/repo', branch: 'main' })
    await shell.openVault({ remote: 'owner/repo', branch: 'main' })
    expect(await shell.acknowledgeRetainedMerge(beforeSwitch!)).toBe(false)

    inspection = await shell.inspectRetainedMerge()
    const beforeDispose = await shell.reviewRetainedMerge(inspection!)
    shell.dispose()
    expect(await shell.acknowledgeRetainedMerge(beforeDispose!)).toBe(false)
    expect(acknowledgeReviewedMerge).not.toHaveBeenCalled()
  })

  async function resolutionShell() {
    const { shell, coordinator, publish } = conflictShell()
    const state = {
      currentLFBody: 'ours',
      savedSource: 'ours',
      dirty: false,
      saving: false,
      durability: 'saved-file' as const,
      editable: true,
    }
    const change = vi.fn((source: string) => {
      state.currentLFBody = source
      state.dirty = true
    })
    const flush = vi.fn(async () => {
      state.dirty = false
    })
    const resolution = { getState: () => ({ ...state }), change, flush }
    const openResolution = vi.fn(async () => resolution)
    Object.assign(coordinator, { openResolution })
    const originalInspection = await coordinator.inspectMerge()
    coordinator.inspectMerge.mockImplementation(async () => ({
      ...originalInspection!,
      conflicts: [
        {
          base: { path: 'note.md', oid: 'd'.repeat(40), mode: 0o100644 },
          ours: { path: 'note.md', oid: 'e'.repeat(40), mode: 0o100644 },
          theirs: { path: 'note.md', oid: 'f'.repeat(40), mode: 0o100644 },
        },
      ],
    }))
    await shell.restore()
    const inspection = await shell.inspectRetainedMerge()
    const open = (signal?: AbortSignal) =>
      shell.openRetainedMergeResolution(inspection!, 'note.md', signal)
    return {
      shell,
      coordinator,
      inspection: inspection!,
      open,
      flush,
      resolution,
      openResolution,
      publish,
    }
  }

  it('opens a revocable full-source resolution editor only for the current conflict inspection', async () => {
    const { shell, inspection, open, openResolution } = await resolutionShell()
    const editor = await open()
    expect(editor?.getState().currentLFBody).toBe('ours')
    editor?.change('resolved')
    expect(editor?.getState().dirty).toBe(true)
    await editor?.save()
    expect(editor?.getState()).toMatchObject({ currentLFBody: 'resolved', dirty: false })
    expect(openResolution).toHaveBeenCalledWith('merge-1', 'note.md')
    editor?.detach()
    expect(() => editor?.change('detached')).toThrow()
    expect(await shell.openRetainedMergeResolution(inspection!, 'elsewhere.md')).toBeNull()
    shell.dispose()
  })

  it('retires resolution editor authority when its inspection is dismissed', async () => {
    const { shell, inspection, open } = await resolutionShell()
    const editor = (await open())!
    expect(shell.dismissRetainedMerge(inspection)).toBe(true)
    expect(() => editor.getState()).toThrow()
    const replacement = await shell.inspectRetainedMerge()
    expect(replacement).not.toBeNull()
    expect(shell.dismissRetainedMerge(replacement!)).toBe(true)
    shell.dispose()
  })

  it('retires editor access before vault restoration can switch the active selection', async () => {
    const { shell, open } = await resolutionShell()
    const editor = (await open())!
    const restoring = shell.restore()
    expect(shell.getState().vaultLoading).toBe(true)
    const save = editor.save()
    await expect(save).rejects.toThrow()
    await restoring
    expect(() => editor.change('late')).toThrow()
    shell.dispose()
  })

  it('holds a cancelled editor open through drainage and refuses stale access', async () => {
    const { shell, open, openResolution, resolution } = await resolutionShell()
    const gate = deferred<typeof resolution>()
    openResolution.mockReturnValueOnce(gate.promise)
    const view = new AbortController()
    const opening = open(view.signal)
    view.abort()
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
    gate.resolve(resolution)
    expect(await opening).toBeNull()
    const first = (await open())!
    const next = (await open())!
    expect(() => first.change('late')).toThrow()
    first.detach()
    next.change('new')
    await shell.inspectRetainedMerge()
    await expect(next.save()).rejects.toThrow()
    expect(await open()).toBeNull()
    shell.dispose()
  })

  it('does not dispatch resolution opening after the busy notification revokes it', async () => {
    const { shell, open, openResolution, publish } = await resolutionShell()
    const view = new AbortController()
    publish.mockImplementation((state) => {
      if (state.recoveryRunning) view.abort()
    })
    expect(await open(view.signal)).toBeNull()
    expect(openResolution).not.toHaveBeenCalled()
    shell.dispose()
  })

  it.each(['cancelled', 'dismissed'] as const)(
    'returns null for a rejected resolution open after it is %s',
    async (interruption) => {
      const { shell, open, openResolution, inspection } = await resolutionShell()
      const gate = deferred<Awaited<ReturnType<typeof openResolution>>>()
      const failure = new Error('native resolution failure')
      openResolution.mockReturnValueOnce(gate.promise)
      const view = new AbortController()
      const opening = open(view.signal)
      if (interruption === 'cancelled') view.abort()
      if (interruption === 'dismissed') shell.dismissRetainedMerge(inspection)
      expect(shell.getState().recoveryRunning).toBe(true)
      gate.reject(failure)
      expect(await opening).toBeNull()
      expect(shell.getState().recoveryRunning).toBe(false)
      if (interruption === 'cancelled') expect(await open()).not.toBeNull()
      shell.dispose()
    },
  )

  it('preserves the exact live resolution-open failure', async () => {
    const { shell, open, openResolution } = await resolutionShell()
    const failure = new Error('native resolution failure')
    openResolution.mockRejectedValueOnce(failure)
    await expect(open()).rejects.toBe(failure)
    expect(shell.getState().recoveryRunning).toBe(false)
    shell.dispose()
  })

  it('discards an open failure when the idle notification opens a replacement editor', async () => {
    const { shell, open, openResolution, publish } = await resolutionShell()
    const failure = new Error('native resolution failure')
    openResolution.mockRejectedValueOnce(failure)
    let replacement: ReturnType<typeof open> | undefined
    const original = publish.getMockImplementation()
    publish.mockImplementation((state) => {
      original?.(state)
      if (!state.recoveryRunning && !replacement) replacement = open()
    })
    expect(await open()).toBeNull()
    const editor = await replacement
    editor!.change('replacement draft')
    expect(editor!.getState().currentLFBody).toBe('replacement draft')
    shell.dispose()
  })

  it('does not hand out an editor detached during the idle notification', async () => {
    const { shell, open, publish } = await resolutionShell()
    const view = new AbortController()
    const original = publish.getMockImplementation()
    publish.mockImplementation((state) => {
      original?.(state)
      if (!state.recoveryRunning && !view.signal.aborted) view.abort()
    })
    expect(await open(view.signal)).toBeNull()
    shell.dispose()
  })

  it('rejects a save detached by the busy notification without flushing', async () => {
    const { shell, open, flush, publish } = await resolutionShell()
    const editor = (await open())!
    const original = publish.getMockImplementation()
    publish.mockImplementation((state) => {
      original?.(state)
      if (state.recoveryRunning) editor.detach()
    })
    await expect(editor.save()).rejects.toThrow('Resolution editor is detached')
    expect(flush).not.toHaveBeenCalled()
    expect(shell.getState().recoveryRunning).toBe(false)
    shell.dispose()
  })

  it('retains the save lease after detachment and permits recovery after refusal', async () => {
    const { shell, open, flush, inspection } = await resolutionShell()
    const editor = (await open())!
    editor.change('both')
    const gate = deferred<void>()
    flush.mockReturnValueOnce(gate.promise)
    const saving = editor.save()
    await expect(editor.save()).rejects.toThrow()
    editor.detach()
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
    gate.reject(new Error('revision changed'))
    await expect(saving).rejects.toThrow('revision changed')
    expect(shell.getState().recoveryRunning).toBe(false)
    const retry = (await open())!
    expect(retry.getState().currentLFBody).toBe('both')
    await retry.save()
    await shell.openVault({ remote: 'other/repo', branch: 'main' })
    await shell.openVault({ remote: 'owner/repo', branch: 'main' })
    expect(() => retry.change('late')).toThrow()
    expect(await open()).toBeNull()
    shell.dispose()
  })

  it('requires fresh review after editing a reviewed or acknowledged result', async () => {
    const { shell, coordinator, inspection, open } = await resolutionShell()
    Object.assign(coordinator, {
      reviewMerge: async () => ({ mergeId: inspection.id, entries: {}, omissions: [] }),
      acknowledgeReviewedMerge: async () => ({ mergeId: inspection.id, acknowledgmentId: 'ack' }),
      completeMerge: async () => ({}),
    })
    const editor = (await open())!
    const reviewed = (await shell.reviewRetainedMerge(inspection))!
    editor.change('one')
    expect(await shell.acknowledgeRetainedMerge(reviewed)).toBe(false)
    const accepted = (await shell.reviewRetainedMerge(inspection))!
    expect(await shell.acknowledgeRetainedMerge(accepted)).toBe(true)
    editor.change('two')
    await editor.save()
    expect(await shell.completeRetainedMerge(accepted, metadata)).toBe(false)
    await shell.abortRetainedMerge(inspection)
    expect(() => editor.change('late')).toThrow()
    shell.dispose()
  })

  it.each(['vaults', 'repositories', 'same vault'] as const)(
    'retires recovery consent when navigating to %s',
    async (destination) => {
      const { shell, review, completeMerge } = await completionShell()
      expect(await shell.acknowledgeRetainedMerge(review)).toBe(true)
      if (destination === 'vaults') shell.showVaults()
      if (destination === 'repositories') await shell.showRepositories()
      if (destination === 'same vault')
        await shell.openVault({ remote: 'owner/repo', branch: 'main' })
      expect(await shell.completeRetainedMerge(review, metadata)).toBe(false)
      expect(completeMerge).not.toHaveBeenCalled()
      expect(shell.getState().retainedMerge).toBeUndefined()
      const fresh = await shell.inspectRetainedMerge()
      expect(fresh).not.toBeNull()
      shell.dispose()
    },
  )

  it.each(['vaults', 'repositories', 'same vault'] as const)(
    'retires editor access and pending reads when navigating to %s',
    async (destination) => {
      const { shell, coordinator, inspection, open } = await resolutionShell()
      const editor = (await open())!
      const side = deferred<typeof absent>()
      coordinator.readMergeSide.mockReturnValueOnce(side.promise)
      const reading = shell.readRetainedMergeSide(inspection, 'note.md', 'ours')
      if (destination === 'vaults') shell.showVaults()
      if (destination === 'repositories') await shell.showRepositories()
      if (destination === 'same vault')
        await shell.openVault({ remote: 'owner/repo', branch: 'main' })
      expect(() => editor.change('stale')).toThrow('Resolution editor is detached')
      side.resolve(absent)
      expect(await reading).toBeNull()
      expect(shell.getState().retainedMergeSide).toBeUndefined()
      expect(await shell.inspectRetainedMerge()).not.toBeNull()
      shell.dispose()
    },
  )

  it('revokes the editor and confirmed actions on Back from Settings', async () => {
    const { shell, coordinator, inspection, open } = await resolutionShell()
    shell.showSettings()
    const editor = (await open())!
    shell.closeSecondary()
    expect(() => editor.change('late')).toThrow()
    expect(await shell.abortRetainedMerge(inspection)).toBe(false)
    expect(coordinator.abortMerge).not.toHaveBeenCalled()
  })

  it('discards late evidence on Settings Back but holds the review until drainage', async () => {
    const { shell, coordinator, inspection, review } = await completionShell()
    shell.showSettings()
    const side = deferred<typeof absent>()
    const capture = deferred<typeof review>()
    coordinator.readMergeSide.mockReturnValueOnce(side.promise)
    Object.assign(coordinator, { reviewMerge: () => capture.promise })
    const read = shell.readRetainedMergeSide(inspection, 'note.md', 'theirs')
    expect(shell.getState().recoveryRunning).toBe(false)
    const reviewing = shell.reviewRetainedMerge(inspection)
    shell.closePicker()
    expect(shell.getState().recoveryRunning).toBe(true)
    expect(shell.getState().screen).toBe('notes')
    expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
    side.resolve(absent)
    capture.resolve(review)
    expect(await read).toBeNull()
    expect(await reviewing).toBeNull()
    expect(shell.getState()).toMatchObject({
      retainedMerge: undefined,
      retainedMergeSide: undefined,
      pendingMergeSide: undefined,
    })
    expect(await shell.acknowledgeRetainedMerge(review)).toBe(false)
    shell.showSettings()
    expect(await shell.inspectRetainedMerge()).not.toBeNull()
  })

  it('clears the conflict locally and ignores late side reads after abort', async () => {
    const { shell, coordinator, readMergeSide } = conflictShell()
    coordinator.workingCopyStatus = async () => ({ changes: [], merge: { id: 'merge-1' } })
    await shell.restore()
    const inspected = await shell.inspectRetainedMerge()
    expect(shell.getState().syncStatus).toBe('conflict')
    const pending = deferred<typeof absent>()
    readMergeSide.mockReturnValueOnce(pending.promise)
    const side = shell.readRetainedMergeSide(inspected!, 'note.md', 'theirs')
    await shell.abortRetainedMerge(inspected!)
    pending.resolve(absent)
    expect(await side).toBeNull()
    expect(coordinator.abortMerge).toHaveBeenCalledWith('merge-1')
    expect(shell.getState()).toMatchObject({ retainedMerge: undefined, syncStatus: 'unknown' })
  })

  it('retains recoverable evidence when a confirmed abort is refused', async () => {
    const { shell, coordinator } = conflictShell()
    await shell.restore()
    const inspected = await shell.inspectRetainedMerge()
    const side = shell.readRetainedMergeSide(inspected!, 'note.md', 'ours')
    expect(shell.getState().pendingMergeSide).toEqual({ path: 'note.md', side: 'ours' })
    vi.mocked(coordinator.abortMerge).mockRejectedValueOnce(new Error('safe refusal'))
    const aborting = shell.abortRetainedMerge(inspected!)
    const running = shell.getState().recoveryRunning
    await expect(aborting).rejects.toThrow()
    expect(await side).toBeNull()
    expect(shell.getState().pendingMergeSide).toBeUndefined()
    expect(running).toBe(true)
    expect(shell.getState().recoveryRunning).toBe(false)
    expect(shell.getState().retainedMerge?.id).toBe('merge-1')
  })

  it('rejects stale abort confirmations after refresh, A-B-A activation, and disposal', async () => {
    const { shell, coordinator } = conflictShell()
    await shell.restore()
    const refreshed = await shell.inspectRetainedMerge()
    await shell.inspectRetainedMerge()
    await shell.abortRetainedMerge(refreshed!)
    expect(coordinator.abortMerge).not.toHaveBeenCalled()

    const switched = await shell.inspectRetainedMerge()
    await shell.openVault({ remote: 'other/repo', branch: 'main' })
    await shell.openVault({ remote: 'owner/repo', branch: 'main' })
    await shell.abortRetainedMerge(switched!)
    expect(coordinator.abortMerge).not.toHaveBeenCalled()

    const disposedConfirmation = await shell.inspectRetainedMerge()
    shell.dispose()
    await shell.abortRetainedMerge(disposedConfirmation!)
    expect(coordinator.abortMerge).not.toHaveBeenCalled()
  })

  it('drains an abort before allowing duplicate aborts or selection changes', async () => {
    const { shell, coordinator } = conflictShell()
    await shell.restore()
    const inspected = await shell.inspectRetainedMerge()
    const completion = deferred<void>()
    vi.mocked(coordinator.abortMerge).mockReturnValueOnce(completion.promise)
    const first = shell.abortRetainedMerge(inspected!)
    const duplicate = shell.abortRetainedMerge(inspected!)
    await shell.syncVault()
    expect(coordinator.sync).not.toHaveBeenCalled()
    expect(await shell.openVault({ remote: 'other/repo', branch: 'main' })).toBeNull()
    expect(coordinator.abortMerge).toHaveBeenCalledOnce()
    completion.resolve()
    await Promise.all([first, duplicate])
  })

  it('settles inspection across settings observation and rejects a different branch', async () => {
    const { shell, inspection, inspectMerge } = conflictShell()
    await shell.restore()
    const pending = shell.inspectRetainedMerge()
    shell.showSettings()
    expect(await pending).toEqual(inspection)
    inspectMerge.mockResolvedValueOnce({ ...inspection, branch: 'other' })
    expect(await shell.inspectRetainedMerge()).toBeNull()
    expect(shell.getState()).toMatchObject({
      retainedMergeLoading: false,
      retainedMerge: undefined,
      retainedMergeError: expect.any(String),
    })
  })

  it('isolates conflict paths and binary evidence from consumers', async () => {
    const { shell, publish, readMergeSide } = conflictShell()
    await shell.restore()
    const result = await shell.inspectRetainedMerge()
    result!.id = 'changed'
    publish.mock.lastCall?.[0].retainedMerge.conflicts.splice(0)
    expect(shell.getState().retainedMerge?.id).toBe('merge-1')
    expect(await shell.readRetainedMergeSide(result!, 'note.md', 'ours')).toBeNull()
    const inspected = (await shell.inspectRetainedMerge())!
    readMergeSide.mockResolvedValueOnce(content(0, 255))
    const side = await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    side!.bytes!.fill(1)
    shell.getState().retainedMergeSide!.value.bytes!.fill(2)
    expect(shell.getState().retainedMergeSide?.value).toEqual(content(0, 255))
  })

  it('rejects replaced and copied inspections without disturbing current side evidence', async () => {
    const { shell, readMergeSide } = conflictShell()
    await shell.restore()
    const previous = (await shell.inspectRetainedMerge())!
    const current = (await shell.inspectRetainedMerge())!
    const pending = deferred<typeof absent>()
    readMergeSide.mockReturnValueOnce(pending.promise)
    const read = shell.readRetainedMergeSide(current, 'note.md', 'theirs')
    expect(await shell.readRetainedMergeSide(previous, 'note.md', 'ours')).toBeNull()
    pending.resolve(absent)
    expect(await read).toEqual(absent)
    expect(await shell.readRetainedMergeSide({ ...current }, 'note.md', 'ours')).toBeNull()
    expect(readMergeSide).toHaveBeenCalledTimes(1)
    expect(shell.getState().retainedMergeSide?.value).toEqual(absent)
  })

  it('skips the side read if the pending notification dismisses the inspection', async () => {
    const { shell, readMergeSide, publish } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    readMergeSide.mockResolvedValue(content())
    publish.mockImplementation((state) => {
      if (state.pendingMergeSide) shell.dismissRetainedMerge(inspected)
    })
    expect(await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')).toBeNull()
    expect(readMergeSide).not.toHaveBeenCalled()
  })

  it('withholds side bytes if the result notification starts a newer read', async () => {
    const { shell, readMergeSide, publish } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    readMergeSide.mockResolvedValueOnce(content()).mockResolvedValueOnce(absent)
    let replacement: ReturnType<typeof shell.readRetainedMergeSide> | undefined
    publish.mockImplementation((state) => {
      if (state.retainedMergeSide?.side === 'ours') {
        replacement = shell.readRetainedMergeSide(inspected, 'note.md', 'theirs')
      }
    })
    expect(await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')).toBeNull()
    expect(await replacement).toEqual(absent)
    expect(shell.getState().retainedMergeSide).toMatchObject({ side: 'theirs', value: absent })
  })

  it('cancels a side read without clearing its inspection or a replacement read', async () => {
    const { shell, coordinator, inspection, readMergeSide } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    const pending = deferred<ReturnType<typeof content>>()
    readMergeSide.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(absent)
    const view = new AbortController()
    const first = shell.readRetainedMergeSide(inspected, 'note.md', 'ours', view.signal)
    expect(shell.getState().pendingMergeSide).toEqual({ path: 'note.md', side: 'ours' })
    view.abort()
    expect(shell.getState()).toMatchObject({
      pendingMergeSide: undefined,
      retainedMerge: { id: inspection.id },
    })
    const replacement = shell.readRetainedMergeSide(inspected, 'note.md', 'theirs')
    expect(await replacement).toEqual(absent)
    pending.resolve(content())
    expect(await first).toBeNull()
    expect(shell.getState().retainedMergeSide).toMatchObject({ side: 'theirs', value: absent })
    expect(coordinator.readMergeSide).toHaveBeenCalledTimes(2)

    const failed = deferred<typeof absent>()
    readMergeSide.mockReturnValueOnce(failed.promise)
    const failingView = new AbortController()
    const failure = shell.readRetainedMergeSide(inspected, 'note.md', 'ours', failingView.signal)
    failingView.abort()
    failed.reject(new Error('detached read failed'))
    expect(await failure).toBeNull()
    expect(shell.getState()).toMatchObject({
      retainedMerge: { id: inspection.id },
      retainedMergeError: undefined,
      pendingMergeSide: undefined,
    })
    shell.dispose()
  })

  it('refuses pre-aborted side reads without superseding active work and skips dispatch on detach', async () => {
    const { shell, readMergeSide, publish } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    const gate = deferred<typeof absent>()
    readMergeSide.mockReturnValueOnce(gate.promise)
    const active = shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    const stopped = new AbortController()
    stopped.abort()
    expect(
      await shell.readRetainedMergeSide(inspected, 'note.md', 'theirs', stopped.signal),
    ).toBeNull()
    expect(shell.getState().pendingMergeSide).toEqual({ path: 'note.md', side: 'ours' })
    expect(readMergeSide).toHaveBeenCalledOnce()
    gate.resolve(absent)
    expect(await active).toEqual(absent)

    const detached = new AbortController()
    publish.mockImplementation((state) => {
      if (state.pendingMergeSide) detached.abort()
    })
    expect(
      await shell.readRetainedMergeSide(inspected, 'note.md', 'ours', detached.signal),
    ).toBeNull()
    expect(readMergeSide).toHaveBeenCalledOnce()
    shell.dispose()
  })

  it('ignores detachment of a superseded side but retires a result detached during publication', async () => {
    const { shell, readMergeSide, publish } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    const old = new AbortController()
    const current = new AbortController()
    const gate = deferred<typeof absent>()
    readMergeSide.mockReturnValueOnce(gate.promise).mockResolvedValueOnce(content())
    const first = shell.readRetainedMergeSide(inspected, 'note.md', 'ours', old.signal)
    publish.mockImplementation((state) => {
      if (state.retainedMergeSide) current.abort()
    })
    const latest = shell.readRetainedMergeSide(inspected, 'note.md', 'theirs', current.signal)
    old.abort()
    expect(shell.getState().pendingMergeSide?.side).toBe('theirs')
    expect(await latest).toBeNull()
    expect(shell.getState().retainedMergeSide).toBeUndefined()
    gate.resolve(absent)
    expect(await first).toBeNull()
    shell.dispose()
  })

  it('shows only the latest side, clearing bytes on failure and errors on retry', async () => {
    const { shell, readMergeSide, publish } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    const incoming = deferred<typeof absent>()
    readMergeSide
      .mockResolvedValueOnce(content())
      .mockReturnValueOnce(incoming.promise)
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(content())
    const pending = shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    const latest = shell.readRetainedMergeSide(inspected, 'note.md', 'theirs')
    const target = { path: 'note.md', side: 'theirs' }
    expect(publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ pendingMergeSide: target, recoveryRunning: false }),
    )
    shell.getState().pendingMergeSide!.path = 'changed'
    expect(await pending).toBeNull()
    expect(await shell.readRetainedMergeSide({ ...inspected }, 'note.md', 'ours')).toBeNull()
    expect(shell.getState().pendingMergeSide).toEqual(target)
    incoming.resolve(absent)
    expect(await latest).toEqual(absent)
    expect(shell.getState().pendingMergeSide).toBeUndefined()
    await shell.readRetainedMergeSide(inspected, 'prior/note.md', 'base')
    expect(shell.getState()).toMatchObject({
      retainedMergeSide: undefined,
      pendingMergeSide: undefined,
      retainedMergeError: expect.any(String),
    })
    await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    expect(shell.getState()).toMatchObject({
      retainedMergeSide: { value: content() },
      retainedMergeError: undefined,
    })
  })

  it('preserves multibyte characters across long retained sides', async () => {
    const { shell, readMergeSide } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    const text = 'a' + '🌊'.repeat(10000)
    readMergeSide.mockResolvedValueOnce({ ...content(), bytes: new TextEncoder().encode(text) })
    await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    expect(shell.getState().retainedMergeSide?.content).toEqual({ kind: 'text', text })
    shell.dispose()
  })

  it('publishes strict retained-side content classification with exact text and evidence', async () => {
    const { shell, readMergeSide } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    const bomText = '\uFEFFcafé\r\nsecond'
    const textBytes = new TextEncoder().encode(bomText)
    const invalidBytes = new Uint8Array([0xc3, 0x28])
    const nulBytes = new Uint8Array([0x61, 0x00, 0x62])
    readMergeSide
      .mockResolvedValueOnce(absent)
      .mockResolvedValueOnce(content())
      .mockResolvedValueOnce({ ...content(), bytes: textBytes })
      .mockResolvedValueOnce({ ...content(), bytes: invalidBytes })
      .mockResolvedValueOnce({ ...content(), bytes: nulBytes })

    await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    expect(shell.getState().retainedMergeSide).toMatchObject({ content: { kind: 'missing' } })
    await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    expect(shell.getState().retainedMergeSide).toMatchObject({
      value: { present: true, bytes: new Uint8Array() },
      content: { kind: 'text', text: '' },
    })
    await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    expect(shell.getState().retainedMergeSide).toMatchObject({
      value: { bytes: textBytes },
      content: { kind: 'text', text: bomText },
    })
    const snapshot = shell.getState().retainedMergeSide!.content
    if (snapshot.kind === 'text') snapshot.text = 'changed'
    expect(shell.getState().retainedMergeSide?.content).toEqual({ kind: 'text', text: bomText })
    await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    expect(shell.getState().retainedMergeSide).toMatchObject({
      value: { bytes: invalidBytes },
      content: { kind: 'binary' },
    })
    await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')
    expect(shell.getState().retainedMergeSide).toMatchObject({
      value: { bytes: nulBytes },
      content: { kind: 'binary' },
    })
    shell.dispose()
  })

  it('discards late inspection failures and side reads after A-B-A activation', async () => {
    const { shell, inspection, inspectMerge, readMergeSide } = conflictShell()
    await shell.restore()
    const back = async () => {
      await shell.openVault({ remote: 'other/repo', branch: 'main' })
      await shell.openVault({ remote: 'owner/repo', branch: 'main' })
    }
    const pending = deferred<typeof inspection>()
    inspectMerge.mockReturnValueOnce(pending.promise)
    const first = shell.inspectRetainedMerge()
    await back()
    pending.reject(new Error())
    expect(await first).toBeNull()
    expect(shell.getState().retainedMergeError).toBeUndefined()
    const inspected = (await shell.inspectRetainedMerge())!
    expect(inspected).toEqual(inspection)
    const side = deferred<typeof absent>()
    readMergeSide.mockReturnValueOnce(side.promise)
    const read = shell.readRetainedMergeSide(inspected, 'note.md', 'theirs')
    await back()
    await shell.inspectRetainedMerge()
    expect(await shell.readRetainedMergeSide(inspected, 'note.md', 'ours')).toBeNull()
    expect(readMergeSide).toHaveBeenCalledTimes(1)
    side.resolve(absent)
    expect(await read).toBeNull()
    expect(shell.getState().retainedMergeSide).toBeUndefined()
  })

  it('retires reads on replacement inspection, sync and disposal', async () => {
    const { shell, inspection, inspectMerge, readMergeSide } = conflictShell()
    await shell.restore()
    const inspected = (await shell.inspectRetainedMerge())!
    readMergeSide.mockResolvedValueOnce(absent)
    const read = shell.readRetainedMergeSide(inspected, 'note.md', 'theirs')
    inspectMerge.mockResolvedValueOnce({ ...inspection, id: 'replacement' })
    await shell.inspectRetainedMerge()
    expect(await read).toBeNull()
    expect(shell.getState().retainedMerge?.id).toBe('replacement')
    const pending = shell.inspectRetainedMerge()
    await shell.syncVault()
    expect(await pending).toBeNull()
    const detached = shell.inspectRetainedMerge()
    shell.dispose()
    expect(await detached).toBeNull()
  })

  it('lets Back leave settings during sync and respects a confirmed push after late cancellation', async () => {
    const completion = deferred<{ pending: boolean }>()
    const coordinator = {
      hasPendingDrafts: () => false,
      workingCopyStatus: async () => ({ changes: [], merge: null }),
      sync: () => completion.promise,
    }
    const { shell } = shellFor(memoryStore(), async () => response(async () => deviceReply), {
      syncFor: () =>
        coordinator as unknown as ReturnType<typeof import('../app/note-drafts').createNoteDrafts>,
    })
    await shell.restore()
    shell.showSettings()
    const running = shell.syncVault()
    shell.closeSecondary()
    expect(shell.getState()).toMatchObject({ screen: 'notes', syncRunning: true })
    shell.showSettings()
    shell.cancelSync()
    completion.resolve({ pending: false })
    await running
    expect(shell.getState()).toMatchObject({ syncRunning: false, syncStatus: 'complete' })
    shell.dispose()
  })
})
