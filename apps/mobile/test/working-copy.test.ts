import { describe, expect, it } from 'vitest'
import { createCancellation } from '../app/device-auth'
import { createVaultStorage } from '../app/vault-storage'
import { createNodeFiles } from './native-files-node'
import {
  createManagedWorkingCopy,
  createWorkingCopy,
  type ManagedWorkingCopyNative,
  type NativeWorkingCopy,
} from '../app/working-copy'

function adapter(overrides: Partial<NativeWorkingCopy> = {}) {
  const calls: string[] = []
  const native: NativeWorkingCopy = {
    canonicalRoot: async (root) => root,
    identity: async () => ({ remotes: ['holi/vault'], branch: 'main', attached: true }),
    candidates: async () => [],
    authorize: async (_root, path) => {
      calls.push(`authorize:${path}`)
      return true
    },
    mergeStatus: async () => null,
    recoveryPending: async () => false,
    status: async (_root, paths) => {
      calls.push(`status:${paths.join(',')}`)
      return paths.map((path) => ({ path, staged: false, worktree: true, conflict: false }))
    },
    ...overrides,
  }
  return { native, calls }
}

const vault = { remote: 'holi/vault', root: '/vault', branch: 'main' }

describe('managed working copy transport', () => {
  function transport(overrides: Partial<ManagedWorkingCopyNative> = {}) {
    const base = adapter().native
    const calls: Array<{ method: string; credential?: string }> = []
    const native: ManagedWorkingCopyNative = {
      ...base,
      recover: async () => {},
      prepare: async () => ({ remote: vault.remote, branch: vault.branch, nativeId: 'checkout-1' }),
      binding: async () => ({ remote: vault.remote, branch: vault.branch, nativeId: 'checkout-1' }),
      reopen: async () => ({ remote: vault.remote, branch: vault.branch, nativeId: 'checkout-1' }),
      fetch: async (_root, _identity, credential) => {
        calls.push({ method: 'fetch', credential })
      },
      integrate: async () => {},
      acknowledgeMerge: async () => {
        throw new Error('No active merge')
      },
      completeMerge: async () => {
        throw new Error('No active merge')
      },
      inspectMerge: async () => null,
      readMergeSide: async () => ({ present: false, bytes: null, mode: null, oid: null }),
      captureMergeResult: async () => ({ mergeId: '', entries: {} }),
      abortMerge: async () => {},
      commit: async () => ({
        outcome: 'unchanged',
        branch: vault.branch,
        parentOID: 'a'.repeat(40),
        treeOID: 'b'.repeat(40),
      }),
      publish: async (_root, _identity, credential) => {
        calls.push({ method: 'publish', credential })
      },
      ...overrides,
    }
    return { native, calls }
  }

  it('inspects retained evidence and captures inventory without acknowledging it', async () => {
    const mergeId = '12345678-1234-1234-1234-123456789abc'
    const native = transport({
      mergeStatus: async () => ({
        id: mergeId,
        headOID: 'a'.repeat(40),
        incomingOID: 'b'.repeat(40),
        baseOID: 'c'.repeat(40),
      }),
      inspectMerge: async () => ({
        id: mergeId,
        remote: vault.remote,
        branch: vault.branch,
        nativeId: 'checkout-1',
        headOID: 'a'.repeat(40),
        incomingOID: 'b'.repeat(40),
        baseOID: 'c'.repeat(40),
        conflicts: [
          {
            base: null,
            ours: { path: 'image.bin', oid: 'd'.repeat(40), mode: 0o100644 },
            theirs: null,
          },
        ],
        oursEntries: { 'image.bin': { oid: 'd'.repeat(40), mode: 0o100644 } },
        theirsEntries: { 'theirs.md': { oid: 'e'.repeat(40), mode: 0o100644 } },
        cleanEntries: Object.fromEntries([
          ['clean.md', { oid: 'e'.repeat(40), mode: 0o100755 }],
          ['__proto__', { oid: 'f'.repeat(40), mode: 0o100644 }],
        ]),
        acknowledged: true,
        acknowledgmentId: '22345678-1234-1234-1234-123456789abc',
        acknowledgedEntries: Object.fromEntries([
          ['__proto__', { oid: '0'.repeat(40), mode: 0o100755 }],
        ]),
      }),
      readMergeSide: async (_root, _identity, _mergeId, path) =>
        path === 'missing.bin'
          ? { present: false, bytes: null, mode: null }
          : path === 'empty.bin'
            ? { present: true, path, bytes: '', mode: 0o100644, oid: '0'.repeat(40) }
            : { present: true, path, bytes: 'AAEC/w==', mode: 0o100644, oid: 'd'.repeat(40) },
      captureMergeResult: async () => ({
        mergeId,
        entries: { 'image.bin': { oid: 'f'.repeat(40), mode: 0o100755 } },
      }),
      acknowledgeMerge: async () => {
        throw new Error('must not acknowledge')
      },
    }).native
    const copy = createManagedWorkingCopy(native, vault)
    const inspection = await copy.inspectMerge()
    expect(inspection?.conflicts[0].base).toBeNull()
    expect(inspection?.cleanEntries['clean.md'].mode).toBe(0o100755)
    expect(inspection?.oursEntries).toEqual({
      'image.bin': { oid: 'd'.repeat(40), mode: 0o100644 },
    })
    expect(inspection?.theirsEntries).toEqual({
      'theirs.md': { oid: 'e'.repeat(40), mode: 0o100644 },
    })
    expect(Object.keys(inspection?.cleanEntries ?? {})).toEqual(['clean.md', '__proto__'])
    expect(Object.hasOwn(inspection?.cleanEntries ?? {}, '__proto__')).toBe(true)
    expect(Object.keys(inspection?.acknowledgedEntries ?? {})).toEqual(['__proto__'])
    expect(Object.hasOwn(inspection?.acknowledgedEntries ?? {}, '__proto__')).toBe(true)
    await expect(copy.readMergeSide(mergeId, 'image.bin', 'ours')).resolves.toMatchObject({
      present: true,
      bytes: new Uint8Array([0, 1, 2, 255]),
    })
    await expect(copy.readMergeSide(mergeId, 'empty.bin', 'base')).resolves.toEqual({
      present: true,
      bytes: new Uint8Array(),
      mode: 0o100644,
      oid: '0'.repeat(40),
    })
    await expect(copy.readMergeSide(mergeId, 'missing.bin', 'theirs')).resolves.toEqual({
      present: false,
      bytes: null,
      mode: null,
      oid: null,
    })
    await expect(copy.captureMergeResult(mergeId)).resolves.toEqual({
      'image.bin': { oid: 'f'.repeat(40), mode: 0o100755 },
    })
  })

  it('refuses stale identity bindings and malformed retained side payloads', async () => {
    const mergeId = '12345678-1234-1234-1234-123456789abc'
    const status = {
      id: mergeId,
      headOID: 'a'.repeat(40),
      incomingOID: 'b'.repeat(40),
      baseOID: 'c'.repeat(40),
    }
    const badBinding = transport({
      mergeStatus: async () => status,
      inspectMerge: async () => ({
        id: mergeId,
        remote: 'other/repo',
        branch: 'main',
        nativeId: 'checkout-1',
      }),
    }).native
    await expect(createManagedWorkingCopy(badBinding, vault).inspectMerge()).rejects.toThrow()
    const malformedSide = transport({
      mergeStatus: async () => status,
      readMergeSide: async () => ({
        present: true,
        bytes: 'not-base64',
        mode: 0o100644,
        oid: 'd'.repeat(40),
      }),
    }).native
    await expect(
      createManagedWorkingCopy(malformedSide, vault).readMergeSide(mergeId, 'file.md', 'ours'),
    ).rejects.toThrow()
    const mismatchedPath = transport({
      mergeStatus: async () => status,
      readMergeSide: async () => ({
        present: true,
        path: 'other.md',
        bytes: '',
        mode: 0o100644,
        oid: 'd'.repeat(40),
      }),
    }).native
    await expect(
      createManagedWorkingCopy(mismatchedPath, vault).readMergeSide(mergeId, 'file.md', 'ours'),
    ).rejects.toThrow()
    const staleMerge = transport({
      mergeStatus: async () => ({ ...status, id: '22345678-1234-1234-1234-123456789abc' }),
    }).native
    await expect(
      createManagedWorkingCopy(staleMerge, vault).readMergeSide(mergeId, 'file.md', 'ours'),
    ).rejects.toThrow('The requested merge is not active')
  })

  it.each(['fetch', 'fetchAndIntegrate', 'publish'] as const)(
    'starts no %s transport for a cancelled request',
    async (operation) => {
      const cancellation = createCancellation()
      cancellation.abort()
      const { native, calls } = transport()
      const copy = createManagedWorkingCopy(native, vault, 'token')
      const pending =
        operation === 'fetch'
          ? copy.fetch({ signal: cancellation.signal })
          : copy[operation](undefined, { signal: cancellation.signal })
      await expect(pending).rejects.toMatchObject({ cancelled: true })
      expect(calls).toEqual([])
    },
  )

  it.each(['fetch', 'fetchAndIntegrate', 'publish'] as const)(
    'starts no %s transport when cancelled behind the canonical-root hold',
    async (operation) => {
      let release!: () => void
      let enter!: () => void
      const entered = new Promise<void>((resolve) => {
        enter = resolve
      })
      const blocked = new Promise<void>((resolve) => {
        release = resolve
      })
      const { native, calls } = transport({
        recover: async () => {
          enter()
          await blocked
        },
      })
      const owner = createManagedWorkingCopy(native, vault, 'token').reopen()
      await entered
      const cancellation = createCancellation()
      const options = { signal: cancellation.signal }
      const copy = createManagedWorkingCopy(native, { ...vault, root: '/alias' }, 'token')
      native.canonicalRoot = async () => vault.root
      const request =
        operation === 'fetch' ? copy.fetch(options) : copy[operation](undefined, options)
      const rejected = expect(request).rejects.toMatchObject({ cancelled: true })
      options.signal = createCancellation().signal
      cancellation.abort()
      release()
      await owner
      await rejected
      expect(calls).toEqual([])
    },
  )

  it.each(['fetch', 'integrate'] as const)(
    'does not retry publication when cancelled during non-fast-forward %s recovery',
    async (phase) => {
      const cancellation = createCancellation()
      let published = 0
      let integrated = 0
      const { native } = transport({
        publish: async () => {
          published++
          return { code: 'non-fast-forward', message: 'Advanced' }
        },
        fetch: async () => {
          if (phase === 'fetch') cancellation.abort()
        },
        integrate: async () => {
          integrated++
          cancellation.abort()
        },
      })
      await expect(
        createManagedWorkingCopy(native, vault, 'token').publish(undefined, {
          signal: cancellation.signal,
        }),
      ).rejects.toMatchObject({ cancelled: true })
      expect(published).toBe(1)
      expect(integrated).toBe(phase === 'fetch' ? 0 : 1)
    },
  )

  it('lets a started integration finish despite cancellation', async () => {
    const cancellation = createCancellation()
    let finished = false
    const { native } = transport({
      integrate: async () => {
        cancellation.abort()
        finished = true
      },
    })
    await expect(
      createManagedWorkingCopy(native, vault, 'token').fetchAndIntegrate(undefined, {
        signal: cancellation.signal,
      }),
    ).resolves.toBeUndefined()
    expect(finished).toBe(true)
  })

  it.each(['publish', 'commitLocal'] as const)(
    'validates %s metadata before accessing the checkout',
    async (action) => {
      let accessed = false
      const { native } = transport({
        canonicalRoot: async (root) => {
          accessed = true
          return root
        },
      })
      await expect(
        createManagedWorkingCopy(native, vault, 'token')[action]({
          message: 'Publish',
          author: { name: 'Invalid\nAuthor', email: 'author@example.invalid' },
        }),
      ).rejects.toThrow()
      expect(accessed).toBe(false)
    },
  )

  it.each(['publish', 'commitLocal'] as const)(
    'holds storage behind %s across aliases and releases it after failure',
    async (action) => {
      const { mkdtemp, readFile, realpath, rm, symlink } = await import('node:fs/promises')
      const { join } = await import('node:path')
      const parent = await mkdtemp('/tmp/holi-publication-lock-')
      const root = join(parent, 'vault')
      const alias = join(parent, 'alias')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(root)
      await symlink(root, alias)
      let release!: () => void
      const blocked = new Promise<void>((resolve) => (release = resolve))
      let enter!: () => void
      const entered = new Promise<void>((resolve) => (enter = resolve))
      try {
        const storage = createVaultStorage(createNodeFiles(), { remote: vault.remote, root })
        const initial = await storage.create('note.md', new TextEncoder().encode('before'))
        const { native } = transport({
          canonicalRoot: async (path) => (path === '/independent-root' ? path : realpath(path)),
          publish: async () => ({ code: 'non-fast-forward', message: 'Remote advanced' }),
          commit: async () => {
            enter()
            await blocked
            throw Object.assign(new Error('Commit publication refused'), {
              refusal: { code: 'rejected' },
            })
          },
          fetch: async () => {
            enter()
            await blocked
            return { code: 'offline', message: 'Connection lost' }
          },
        })
        const publishing = expect(
          createManagedWorkingCopy(native, { ...vault, root: alias }, 'token')[action]({
            message: 'Local save',
            author: { name: 'Author', email: 'author@example.invalid' },
          }),
        ).rejects.toMatchObject({
          refusal: { code: action === 'publish' ? 'offline' : 'rejected' },
        })
        await entered
        const saving = storage.save('note.md', new TextEncoder().encode('after'), initial.revision)
        await expect(
          createWorkingCopy(native, { ...vault, root: '/independent-root' }).status(),
        ).resolves.toEqual({ changes: [], merge: null })
        expect(await readFile(join(root, 'note.md'), 'utf8')).toBe('before')
        release()
        await publishing
        await saving
        expect((await storage.read('note.md')).bytes).toEqual(new TextEncoder().encode('after'))
      } finally {
        release()
        await rm(parent, { recursive: true, force: true })
      }
    },
  )

  it.each(['before', 'during'] as const)(
    'refuses checkout replacement %s local commit recovery',
    async (when) => {
      let nativeId = 'checkout-1'
      let recoveries = 0
      let commits = 0
      const binding = async () => ({ remote: vault.remote, branch: vault.branch, nativeId })
      const { native } = transport({
        binding,
        reopen: binding,
        recover: async () => {
          recoveries++
          if (when === 'during') nativeId = 'replacement'
        },
        commit: async () => {
          commits++
          throw new Error('Must not commit a replacement')
        },
      })
      const copy = createManagedWorkingCopy(native, vault)
      await copy.abortMerge('00000000-0000-4000-8000-000000000001')
      if (when === 'before') nativeId = 'replacement'
      await expect(
        copy.commitLocal({
          message: 'Local save',
          author: { name: 'Author', email: 'author@example.invalid' },
        }),
      ).rejects.toThrow()
      expect(commits).toBe(0)
      expect(recoveries).toBe(when === 'before' ? 0 : 1)
    },
  )

  it('recovers one non-fast-forward publication under frozen metadata', async () => {
    const calls: string[] = []
    const metadata = {
      message: 'Publish recovery',
      author: { name: 'Author', email: 'author@example.invalid' },
    }
    let received: unknown
    const { native } = transport({
      publish: async () => {
        calls.push('publish')
        if (calls.filter((call) => call === 'publish').length === 1)
          return { code: 'non-fast-forward', message: 'Remote advanced' }
      },
      fetch: async () => {
        calls.push('fetch')
      },
      integrate: async (_root, _identity, request) => {
        calls.push('integrate')
        received = request
      },
    })
    const publishing = createManagedWorkingCopy(native, vault, 'token').publish(metadata)
    metadata.message = 'Changed'
    metadata.author.name = 'Changed'
    await publishing
    expect(received).toEqual({
      message: 'Publish recovery',
      author: { name: 'Author', email: 'author@example.invalid' },
    })
    expect(calls).toEqual(['publish', 'fetch', 'integrate', 'publish'])
  })

  it.each(['fetch', 'integrate'] as const)(
    'refuses a replacement checkout after non-fast-forward recovery reaches %s',
    async (replaceAt) => {
      let nativeId = 'checkout-1'
      const calls: string[] = []
      const { native } = transport({
        reopen: async () => ({ remote: vault.remote, branch: vault.branch, nativeId }),
        publish: async () => {
          calls.push('publish')
          return { code: 'non-fast-forward', message: 'Remote advanced' }
        },
        fetch: async () => {
          calls.push('fetch')
          if (replaceAt === 'fetch') nativeId = 'replacement-checkout'
        },
        integrate: async () => {
          calls.push('integrate')
          if (replaceAt === 'integrate') nativeId = 'replacement-checkout'
        },
      })
      const copy = createManagedWorkingCopy(native, vault, 'token')
      await copy.reopen()
      await expect(copy.publish()).rejects.toThrow('Working copy identity does not match vault')
      expect(calls).toEqual(
        replaceAt === 'fetch' ? ['publish', 'fetch'] : ['publish', 'fetch', 'integrate'],
      )
    },
  )

  it('retries a thrown non-fast-forward once and preserves the second refusal', async () => {
    const calls: string[] = []
    const { native } = transport({
      publish: async () => {
        calls.push('publish')
        throw Object.assign(new Error('Remote advanced'), {
          refusal: { code: 'non-fast-forward', message: 'Remote advanced' },
        })
      },
      fetch: async () => {
        calls.push('fetch')
      },
      integrate: async () => {
        calls.push('integrate')
      },
    })
    await expect(createManagedWorkingCopy(native, vault, 'token').publish()).rejects.toMatchObject({
      refusal: { code: 'non-fast-forward' },
    })
    expect(calls).toEqual(['publish', 'fetch', 'integrate', 'publish'])
  })

  it.each(['publish', 'commitLocal'] as const)(
    'does not %s when a retained merge is active',
    async (action) => {
      const calls: string[] = []
      const { native } = transport({
        mergeStatus: async () => ({
          id: '00000000-0000-4000-8000-000000000001',
          headOID: 'a'.repeat(40),
          incomingOID: 'b'.repeat(40),
          baseOID: 'c'.repeat(40),
        }),
        publish: async () => {
          calls.push('publish')
        },
        commit: async () => {
          calls.push('commit')
          throw new Error('Must not commit a retained merge')
        },
      })
      await expect(
        createManagedWorkingCopy(native, vault, 'token')[action]({
          message: 'Local save',
          author: { name: 'Author', email: 'author@example.invalid' },
        }),
      ).rejects.toMatchObject({
        refusal: { code: 'retained-merge' },
      })
      expect(calls).toEqual([])
    },
  )

  it('does not recover other refusals and stops after a retained merge', async () => {
    const refusedCalls: string[] = []
    const refused = transport({
      publish: async () => {
        refusedCalls.push('publish')
        return { code: 'auth', message: 'Denied' }
      },
    })
    await expect(
      createManagedWorkingCopy(refused.native, vault, 'token').publish(),
    ).rejects.toMatchObject({
      refusal: { code: 'auth' },
    })
    expect(refusedCalls).toEqual(['publish'])

    const calls: string[] = []
    const conflict = transport({
      publish: async () => {
        calls.push('publish')
        return { code: 'non-fast-forward', message: 'Remote advanced' }
      },
      fetch: async () => {
        calls.push('fetch')
      },
      integrate: async () => {
        calls.push('integrate')
        return { code: 'conflict', message: 'Conflict retained' }
      },
    })
    await expect(
      createManagedWorkingCopy(conflict.native, vault, 'token').publish(),
    ).rejects.toMatchObject({
      refusal: { code: 'conflict' },
    })
    expect(calls).toEqual(['publish', 'fetch', 'integrate'])
  })

  it('does not retry after successful integration retains a merge', async () => {
    const calls: string[] = []
    let statusCalls = 0
    const { native } = transport({
      publish: async () => {
        calls.push('publish')
        return { code: 'non-fast-forward', message: 'Remote advanced' }
      },
      fetch: async () => {
        calls.push('fetch')
      },
      integrate: async () => {
        calls.push('integrate')
      },
      mergeStatus: async () => {
        if (++statusCalls === 1) return null
        return {
          id: '00000000-0000-4000-8000-000000000001',
          headOID: 'a'.repeat(40),
          incomingOID: 'b'.repeat(40),
          baseOID: 'c'.repeat(40),
        }
      },
    })
    await expect(createManagedWorkingCopy(native, vault, 'token').publish()).rejects.toMatchObject({
      refusal: { code: 'retained-merge' },
    })
    expect(calls).toEqual(['publish', 'fetch', 'integrate'])
  })

  it('does not recover failed fetch or integration', async () => {
    const attempts: string[][] = []
    for (const failed of ['fetch', 'integrate'] as const) {
      const calls: string[] = []
      const { native } = transport({
        publish: async () => {
          calls.push('publish')
          return { code: 'non-fast-forward', message: 'Remote advanced' }
        },
        fetch: async () => {
          calls.push('fetch')
          if (failed === 'fetch') return { code: 'offline', message: 'Offline' }
        },
        integrate: async () => {
          calls.push('integrate')
          if (failed === 'integrate') return { code: 'conflict', message: 'Conflict' }
        },
      })
      await expect(
        createManagedWorkingCopy(native, vault, 'token').publish(),
      ).rejects.toBeInstanceOf(Error)
      attempts.push(calls)
    }
    expect(attempts).toEqual([
      ['publish', 'fetch'],
      ['publish', 'fetch', 'integrate'],
    ])
  })

  it('publishes directly when the first attempt succeeds', async () => {
    const calls: string[] = []
    const { native } = transport({
      publish: async () => {
        calls.push('publish')
      },
      fetch: async () => {
        calls.push('fetch')
      },
      integrate: async () => {
        calls.push('integrate')
      },
    })
    await createManagedWorkingCopy(native, vault, 'token').publish()
    expect(calls).toEqual(['publish'])
  })

  it('resolves credential providers only for network calls and reads refreshed values', async () => {
    const { native, calls } = transport()
    let reads = 0
    let token: string | undefined = 'first-token'
    const copy = createManagedWorkingCopy(native, vault, () => {
      reads++
      return token
    })
    await copy.reopen()
    await copy.integrateFetched()
    expect(reads).toBe(0)
    await copy.fetch()
    token = 'refreshed-token'
    await copy.fetch()
    expect(reads).toBe(2)
    expect(calls).toEqual([
      { method: 'fetch', credential: 'first-token' },
      { method: 'fetch', credential: 'refreshed-token' },
    ])
    token = undefined
    await expect(copy.fetch()).rejects.toThrow('GitHub credential is required')
    expect(reads).toBe(3)
    expect(calls).toHaveLength(2)
  })

  it('integrates an already fetched ref without requiring credentials', async () => {
    const calls: string[] = []
    const { native } = transport({
      integrate: async () => {
        calls.push('integrate')
      },
    })
    await createManagedWorkingCopy(native, vault).integrateFetched()
    expect(calls).toEqual(['integrate'])
  })

  it('acquires, reopens, and keeps credentials scoped to this vault operation', async () => {
    const { native, calls } = transport()
    const copy = createManagedWorkingCopy(native, vault, 'short-lived-token')
    await copy.acquire()
    await copy.reopen()
    await copy.fetch()
    await copy.publish()
    expect(calls).toEqual([
      { method: 'fetch', credential: 'short-lived-token' },
      { method: 'publish', credential: 'short-lived-token' },
    ])
  })

  it('binds offline abort to its acquired checkout and refuses a replacement', async () => {
    let nativeId = 'checkout-1'
    const aborted: string[] = []
    const { native } = transport({
      binding: async () => ({ remote: vault.remote, branch: vault.branch, nativeId }),
      abortMerge: async (_root, binding) => {
        aborted.push(binding.nativeId)
      },
    })
    const copy = createManagedWorkingCopy(native, vault, 'token')
    await copy.acquire()
    const mergeId = '00000000-0000-4000-8000-000000000000'
    await copy.abortMerge(mergeId)
    nativeId = 'replacement-checkout'
    await expect(copy.abortMerge(mergeId)).rejects.toBeInstanceOf(Error)
    expect(aborted).toEqual(['checkout-1'])
  })

  it('acknowledges an exact merge offline with a captured resolution inventory', async () => {
    const mergeId = '00000000-0000-4000-8000-000000000001'
    const acknowledgmentId = '00000000-0000-4000-8000-000000000002'
    const entries = { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 as const } }
    const receipt = { mergeId, acknowledgmentId, resultTreeOID: 'b'.repeat(40) }
    const { native, calls } = transport({
      canonicalRoot: async () => {
        entries['note.md'].oid = 'c'.repeat(40)
        return '/canonical'
      },
      acknowledgeMerge: async (root, binding, requested, resultEntries) => {
        expect({ root, nativeId: binding.nativeId, requested, resultEntries }).toEqual({
          root: '/canonical',
          nativeId: 'checkout-1',
          requested: mergeId,
          resultEntries: { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 } },
        })
        return receipt
      },
    })
    const copy = createManagedWorkingCopy(native, vault, 'token')
    await expect(copy.acknowledgeMerge(mergeId, entries)).resolves.toEqual(receipt)
    expect(calls).toEqual([])
  })

  it('serializes offline resolution and abort through two aliases of one checkout', async () => {
    const mergeId = '00000000-0000-4000-8000-000000000001'
    const acknowledgmentId = '00000000-0000-4000-8000-000000000002'
    let acknowledged = false
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { native } = transport({
      canonicalRoot: async () => '/canonical',
      acknowledgeMerge: async () => {
        entered()
        await gate
        acknowledged = true
        return { mergeId, acknowledgmentId, resultTreeOID: 'a'.repeat(40) }
      },
      abortMerge: async () => {
        if (!acknowledged) throw new Error('Merge resolution is still being published')
        acknowledged = false
      },
    })
    const alias = createManagedWorkingCopy(native, { ...vault, root: '/alias' }, 'offline')
    await alias.reopen()
    const copy = createManagedWorkingCopy(native, vault, 'offline')
    await copy.reopen()
    const pending = copy.acknowledgeMerge(mergeId, {})
    await started
    const settled = Promise.all([pending, alias.abortMerge(mergeId)])
    const observed = expect(settled).resolves.toEqual([
      { mergeId, acknowledgmentId, resultTreeOID: 'a'.repeat(40) },
      undefined,
    ])
    await new Promise<void>((resolve) => setImmediate(resolve))
    release()
    await observed
  })

  it('completes offline through the canonical checkout with frozen metadata', async () => {
    const mergeId = '00000000-0000-4000-8000-000000000001'
    const acknowledgmentId = '00000000-0000-4000-8000-000000000002'
    const parentOIDs: [string, string] = ['a'.repeat(40), 'b'.repeat(40)]
    const receipt = {
      outcome: 'completed' as const,
      branch: 'main',
      parentOIDs,
      treeOID: 'c'.repeat(40),
      commitOID: 'd'.repeat(40),
    }
    const metadata = {
      message: 'Chosen resolution',
      author: { name: 'Author', email: 'author@example.invalid' },
    }
    const { native, calls } = transport({
      canonicalRoot: async () => {
        metadata.message = 'Changed'
        return '/canonical'
      },
      mergeStatus: async () => ({
        id: mergeId,
        headOID: parentOIDs[0],
        incomingOID: parentOIDs[1],
        baseOID: 'e'.repeat(40),
      }),
      completeMerge: async (root, binding, merge, acknowledgment, request) => {
        if (
          root !== '/canonical' ||
          binding.nativeId !== 'checkout-1' ||
          merge !== mergeId ||
          acknowledgment !== acknowledgmentId ||
          request.message !== 'Chosen resolution'
        )
          throw new Error('Unbound completion')
        return receipt
      },
    })
    const copy = createManagedWorkingCopy(native, vault, 'offline')
    await expect(copy.completeMerge(mergeId, acknowledgmentId, metadata)).resolves.toEqual(receipt)
    expect(calls).toEqual([])
  })

  it.each(['fetchAndIntegrate', 'integrateFetched'] as const)(
    'captures explicit merge metadata before asynchronous %s work',
    async (operation) => {
      const metadata = {
        message: 'Integrate work',
        author: { name: 'Author', email: 'author@example.invalid' },
      }
      let received: unknown
      const { native } = transport({
        canonicalRoot: async (root) => {
          metadata.message = 'changed'
          metadata.author.name = 'Changed'
          return root
        },
        integrate: async (_root, _identity, request) => {
          received = request
        },
      })
      await createManagedWorkingCopy(native, vault, 'token')[operation](metadata)
      expect(received).toEqual({
        message: 'Integrate work',
        author: { name: 'Author', email: 'author@example.invalid' },
      })
    },
  )

  it.each(['fetchAndIntegrate', 'integrateFetched'] as const)(
    'refuses invalid merge metadata before %s',
    async (operation) => {
      const { native, calls } = transport()
      await expect(
        createManagedWorkingCopy(native, vault, 'token')[operation]({
          message: '',
          author: { name: 'Author', email: 'author@example.invalid' },
        }),
      ).rejects.toThrow()
      expect(calls).toEqual([])
    },
  )

  it.each(['fetchAndIntegrate', 'integrateFetched'] as const)(
    'surfaces a native integration refusal through %s',
    async (operation) => {
      const { native, calls } = transport({
        integrate: async () => ({
          code: 'non-fast-forward',
          message: 'The histories have diverged',
        }),
      })
      const copy = createManagedWorkingCopy(native, vault, 'token')
      await expect(copy[operation]()).rejects.toMatchObject({
        refusal: { code: 'non-fast-forward' },
      })
      expect(calls.map(({ method }) => method)).toEqual(
        operation === 'fetchAndIntegrate' ? ['fetch'] : [],
      )
    },
  )

  it('rejects a durable checkout rebound to another branch and propagates native refusal', async () => {
    const rebound = transport({
      reopen: async () => ({ remote: vault.remote, branch: 'other', nativeId: 'checkout-1' }),
    })
    await expect(createManagedWorkingCopy(rebound.native, vault, 'token').fetch()).rejects.toThrow()
    const refused = transport({
      fetch: async () => ({ code: 'auth', message: 'authentication refused' }),
    })
    await expect(
      createManagedWorkingCopy(refused.native, vault, 'token').fetch(),
    ).rejects.toMatchObject({
      refusal: { code: 'auth' },
    })
  })

  it('retains the original target and accepts Git branch spellings', async () => {
    for (const branch of ['review/mobile', 'release-v2', 'review]done', 'ændringer']) {
      const input = { ...vault, branch }
      const { native } = transport({
        prepare: async (root, remote, selected) => ({ remote, branch: selected, nativeId: root }),
      })
      const copy = createManagedWorkingCopy(native, input, 'token')
      input.remote = 'holi/other'
      input.root = '/other'
      input.branch = 'other'
      await expect(copy.acquire()).resolves.toMatchObject({
        remote: vault.remote,
        branch,
        nativeId: vault.root,
      })
    }
    for (const branch of [
      'feature bad',
      'feature\\bad',
      '.hidden',
      'a..b',
      'feature.lock',
      'x/.hidden',
      'x/',
      'x[1',
      'x\nother',
    ])
      expect(() =>
        createManagedWorkingCopy(transport().native, { ...vault, branch }, 'token'),
      ).toThrow(Error)
  })

  it('refuses transport from a replacement checkout bound to the same vault', async () => {
    let nativeId = 'first-checkout'
    const { native, calls } = transport({
      prepare: async () => ({ remote: vault.remote, branch: vault.branch, nativeId }),
      reopen: async () => ({ remote: vault.remote, branch: vault.branch, nativeId }),
    })
    const copy = createManagedWorkingCopy(native, vault, 'token')
    await copy.acquire()
    nativeId = 'replacement-checkout'
    await expect(copy.fetch()).rejects.toBeInstanceOf(Error)
    await expect(copy.publish()).rejects.toBeInstanceOf(Error)
    await expect(copy.integrateFetched()).rejects.toBeInstanceOf(Error)
    expect(calls).toEqual([])
  })

  it('retries failed canonicalization and storage recovery without sending premature traffic', async () => {
    let canonicalUnavailable = true,
      recoveryUnavailable = true
    const { native, calls } = transport({
      canonicalRoot: async (root) => {
        if (canonicalUnavailable) throw new Error('canonicalization unavailable')
        return root
      },
      recover: async () => {
        if (recoveryUnavailable) throw new Error('recovery unavailable')
      },
    })
    const copy = createManagedWorkingCopy(native, vault, 'token')
    await expect(copy.fetch()).rejects.toBeInstanceOf(Error)
    canonicalUnavailable = false
    await expect(copy.fetch()).rejects.toBeInstanceOf(Error)
    expect(calls).toEqual([])
    recoveryUnavailable = false
    await expect(copy.fetch()).resolves.toBeUndefined()
    expect(calls.map(({ method }) => method)).toEqual(['fetch'])
  })

  it('leaves lazy credentials untouched offline and refreshes them for every publish', async () => {
    const credentials = ['first-token', 'second-token']
    let reads = 0
    const { native, calls } = transport()
    const copy = createManagedWorkingCopy(native, vault, () => {
      reads++
      return credentials[reads - 1] ?? null
    })
    await copy.reopen()
    await copy.commitLocal({
      message: 'Local save',
      author: { name: 'Author', email: 'author@example.invalid' },
    })
    expect(reads).toBe(0)
    await copy.publish()
    await copy.publish()
    expect(reads).toBe(2)
    expect(calls).toEqual([
      { method: 'publish', credential: 'first-token' },
      { method: 'publish', credential: 'second-token' },
    ])
  })

  it('refuses publish on a replaced checkout after a local checkpoint', async () => {
    let nativeId = 'checkout-1'
    let publishes = 0
    const { native } = transport({
      binding: async () => ({ remote: vault.remote, branch: vault.branch, nativeId }),
      reopen: async () => ({ remote: vault.remote, branch: vault.branch, nativeId }),
      publish: async () => {
        publishes++
      },
    })
    const copy = createManagedWorkingCopy(native, vault, 'token')
    await copy.commitLocal({
      message: 'Local checkpoint',
      author: { name: 'Author', email: 'author@example.invalid' },
    })
    nativeId = 'replacement-checkout'
    await expect(copy.publish()).rejects.toThrow('Working copy identity does not match vault')
    expect(publishes).toBe(0)
  })

  it('allows offline construction without credentials and refuses network operations', async () => {
    const { native, calls } = transport()
    expect(() =>
      createManagedWorkingCopy(native, { ...vault, remote: 'not a remote' }, 'token'),
    ).toThrow()
    const copy = createManagedWorkingCopy(native, vault)
    await expect(copy.reopen()).resolves.toMatchObject({ remote: vault.remote })
    await expect(copy.fetch()).rejects.toThrow('GitHub credential is required')
    await expect(copy.publish()).rejects.toThrow('GitHub credential is required')
    await expect(copy.acquire()).rejects.toThrow('GitHub credential is required')
    await expect(copy.fetchAndIntegrate()).rejects.toThrow('GitHub credential is required')
    expect(calls).toEqual([])
  })
})

describe('working copy status', () => {
  it('filters local, secret, ignored and invalid candidates before authorization and status', async () => {
    const { native, calls } = adapter({
      candidates: async () => [
        ...['private.local.md', '.env', '.git/config', '../escape.md', 'notes.md'].map((path) => ({
          path,
          staged: false,
          worktree: true,
          conflict: false,
        })),
      ],
    })
    const result = await createWorkingCopy(native, vault).status()
    expect(result.changes.map(({ path }) => path)).toEqual(['notes.md'])
    expect(calls).toEqual(['authorize:notes.md', 'status:notes.md'])
  })

  it('refuses pending recovery and mismatched or detached identities before inspecting candidates', async () => {
    for (const override of [
      { recoveryPending: async () => true },
      { identity: async () => ({ remotes: ['holi/other'], branch: 'main', attached: true }) },
      { identity: async () => ({ remotes: ['holi/vault'], branch: 'other', attached: true }) },
      { identity: async () => ({ remotes: ['holi/vault'], branch: 'main', attached: false }) },
    ]) {
      let inspected = false
      const { native } = adapter({
        ...override,
        candidates: async () => {
          inspected = true
          return []
        },
      })
      await expect(createWorkingCopy(native, vault).status()).rejects.toThrow()
      expect(inspected).toBe(false)
    }
  })

  it('serializes the same canonical root, recovers its queue after failure, and leaves other roots independent', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered = 0
    const { native } = adapter({
      canonicalRoot: async (root) => root.replace('/alias', ''),
      candidates: async (root) => {
        entered++
        if (root === '/vault' && entered === 1) {
          await gate
          throw new Error('temporary failure')
        }
        return []
      },
    })
    const first = createWorkingCopy(native, vault).status()
    const second = createWorkingCopy(native, { ...vault, root: '/vault/alias' }).status()
    const other = createWorkingCopy(native, { ...vault, root: '/other' }).status()
    await other
    expect(entered).toBe(2)
    release()
    await expect(first).rejects.toThrow('temporary failure')
    await expect(second).resolves.toEqual({ changes: [], merge: null })
  })

  it('shares the storage lock across canonical root aliases and releases it after storage failure', async () => {
    const { mkdtemp, rm, mkdir, realpath } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const root = await mkdtemp('/tmp/holi-working-copy-lock-')
    const aliasParent = await mkdtemp('/tmp/holi-working-copy-alias-')
    const alias = join(aliasParent, 'alias')
    await mkdir(alias)
    await rm(alias, { recursive: true })
    const { symlink } = await import('node:fs/promises')
    await symlink(root, alias)
    try {
      let release!: () => void
      let entered!: () => void
      const blocked = new Promise<void>((resolve) => (release = resolve))
      const publishing = new Promise<void>((resolve) => (entered = resolve))
      let failPublish = true
      const files = createNodeFiles()
      const nativeFiles = {
        ...files,
        async publish(...args: Parameters<typeof files.publish>) {
          entered()
          await blocked
          if (failPublish) throw new Error('injected save failure')
          return files.publish(...args)
        },
      }
      const storage = createVaultStorage(nativeFiles, { remote: 'holi/vault', root })
      const { native } = adapter({
        canonicalRoot: async (path) => (path === alias || path === root ? realpath(root) : path),
      })
      const initial = await storage.create('note.md', new TextEncoder().encode('before'))
      const saving = storage.save('note.md', new TextEncoder().encode('after'), initial.revision)
      await publishing
      const status = createWorkingCopy(native, { ...vault, root: alias }).status()
      await expect(
        createWorkingCopy(native, { ...vault, root: '/independent-root' }).status(),
      ).resolves.toEqual({ changes: [], merge: null })
      let statusFinished = false
      const waitingStatus = status.finally(() => (statusFinished = true))
      await Promise.resolve()
      expect(statusFinished).toBe(false)
      release()
      await expect(saving).rejects.toThrow('injected save failure')
      failPublish = false
      await expect(waitingStatus).resolves.toEqual({ changes: [], merge: null })
      expect((await storage.read('note.md')).bytes).toEqual(new TextEncoder().encode('before'))
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(aliasParent, { recursive: true, force: true })
    }
  })

  it('rejects an invalid vault identity at construction', () => {
    const { native } = adapter()
    expect(() => createWorkingCopy(native, { ...vault, remote: 'not-a-remote' })).toThrow()
  })
})

it('keeps the acquisition signal with the native preparation until it settles', async () => {
  let finish: (() => void) | undefined
  let receivedSignal: AbortSignal | undefined
  const native: ManagedWorkingCopyNative = {
    ...adapter().native,
    recover: async () => {},
    prepare: (_root, _remote, _branch, _token, signal) => {
      receivedSignal = signal as AbortSignal
      return new Promise((resolve) => {
        finish = () =>
          resolve({ remote: vault.remote, branch: vault.branch, nativeId: 'checkout-1' })
      })
    },
  }
  const controller = new AbortController()
  const acquire = createManagedWorkingCopy(native, vault, 'token').acquire({
    signal: controller.signal,
  })
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 0))
  controller.abort()
  expect(receivedSignal?.aborted).toBe(true)
  finish?.()
  await expect(acquire).resolves.toMatchObject({ remote: vault.remote })
})
