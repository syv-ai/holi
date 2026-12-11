import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { createMdxDiagnostics } from '../src/main/mdx-diagnostics'
import type { MdxResources } from '../src/main/mdx-resources'
import { toEnvelope } from '../src/main/trpc-call'

const roots: string[] = []
const identity = {
  accountGeneration: 1,
  accountId: 'account',
  remote: 'owner/notes',
  openRevision: 1,
  active: {},
}
const gate = <T = void>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}
async function fixture(
  overrides: {
    root?: () => Promise<string>
    trusted?: () => Promise<boolean>
    context?: () => typeof identity | null
    authorize?: (candidate: typeof identity) => boolean
    retireResourceOwner?: (owner: object) => void
    inspect?: MdxResources['inspect']
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'holi-mdx-diagnostics-'))
  roots.push(root)
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, 'docs/page.mdx'), '# Page')
  let allowed = true
  let ownerCurrent: (() => Promise<boolean>) | undefined
  const diagnostics = createMdxDiagnostics({
    authorize: overrides.authorize ?? (() => allowed),
    context: overrides.context ?? (() => identity),
    root: overrides.root ?? (async () => root),
    trusted: overrides.trusted ?? (async () => true),
    createResourceOwner: (isCurrent) => {
      ownerCurrent = isCurrent
      return {}
    },
    retireResourceOwner: overrides.retireResourceOwner ?? (() => {}),
    inspect: overrides.inspect ?? (async () => ({ diagnostics: [], dependencies: [] })),
  })
  return { diagnostics, root, revoke: () => (allowed = false), ownerCurrent: () => ownerCurrent }
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('MDX diagnostics lease acquisition', () => {
  test('keeps compiler failure private while retaining it as the main-process cause', async () => {
    const marker = 'private compiler marker'
    const { diagnostics } = await fixture({
      inspect: async () => {
        throw new Error(marker)
      },
    })
    const { lease } = await diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    const request = diagnostics.compileModules({ lease, generation: 1, source: '# Page' })
    const failure = await request.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('MDX module compilation unavailable')
    expect((failure as Error).cause).toBeInstanceOf(Error)
    expect(((failure as Error).cause as Error).message).toBe(marker)
    expect(await toEnvelope(Promise.reject(failure))).toEqual({
      ok: false,
      message: 'MDX module compilation unavailable',
    })
    diagnostics.close()
  })
  test('resource owners recheck file identity without waiting for the watcher', async () => {
    const { diagnostics, root, ownerCurrent } = await fixture()
    const { lease } = await diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    await writeFile(join(root, 'docs/page.mdx'), '# Replaced')
    const isCurrent = ownerCurrent()
    expect(isCurrent).toBeDefined()
    await expect(isCurrent!()).resolves.toBe(false)
    diagnostics.release({ lease })
    diagnostics.close()
  })
  test('invalidate cancels an acquisition awaiting its root', async () => {
    const rootGate = gate<string>()
    const { diagnostics, root } = await fixture({ root: () => rootGate.promise })
    const acquisition = diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    diagnostics.invalidate()
    rootGate.resolve(root)
    await expect(acquisition).rejects.toThrow('MDX context changed')
    await expect(
      diagnostics.acquire({ remote: identity.remote, path: 'docs/page.mdx', context: 'token' }),
    ).resolves.toBeDefined()
    diagnostics.close()
  })

  test('close cancels an acquisition while trust is being checked', async () => {
    const trustGate = gate<boolean>()
    const { diagnostics } = await fixture({ trusted: () => trustGate.promise })
    const acquisition = diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    diagnostics.close()
    trustGate.resolve(true)
    await expect(acquisition).rejects.toThrow('MDX context changed')
  })

  test('invalid paths do not reserve pending capacity', async () => {
    const { diagnostics } = await fixture()
    await expect(
      diagnostics.acquire({ remote: identity.remote, path: '../escape.mdx', context: 'token' }),
    ).rejects.toThrow()
    const leases = await Promise.all(
      Array.from({ length: 4 }, () =>
        diagnostics.acquire({
          remote: identity.remote,
          path: 'docs/page.mdx',
          context: 'token',
        }),
      ),
    )
    expect(leases).toHaveLength(4)
    diagnostics.close()
  })

  test('pending acquisitions reserve capacity', async () => {
    const rootGate = gate<string>()
    const { diagnostics, root } = await fixture({ root: () => rootGate.promise })
    const requests = Array.from({ length: 5 }, () =>
      diagnostics.acquire({ remote: identity.remote, path: 'docs/page.mdx', context: 'token' }),
    )
    await expect(requests[4]).rejects.toThrow('lease limit')
    diagnostics.invalidate()
    rootGate.resolve(root)
    await Promise.all(requests.slice(0, 4).map((request) => expect(request).rejects.toThrow()))
    diagnostics.close()
  })

  test('path invalidation cancels only matching leases and pending acquisitions', async () => {
    const rootGate = gate<string>()
    const { diagnostics, root } = await fixture({ root: () => rootGate.promise })
    const pending = diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    diagnostics.invalidatePath(identity.remote, 'docs')
    rootGate.resolve(root)
    await expect(pending).rejects.toThrow('MDX context changed')
    const page = await diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    const other = await diagnostics
      .acquire({
        remote: identity.remote,
        path: 'unrelated.mdx',
        context: 'token',
      })
      .catch(async () => {
        await writeFile(join(root, 'unrelated.mdx'), '# other')
        return diagnostics.acquire({
          remote: identity.remote,
          path: 'unrelated.mdx',
          context: 'token',
        })
      })
    diagnostics.invalidatePath(identity.remote, 'docs/page.mdx')
    await expect(
      diagnostics.compile({ lease: page.lease, generation: 1, source: '# invalidated' }),
    ).rejects.toThrow()
    await expect(
      diagnostics.compile({ lease: other.lease, generation: 1, source: '# still live' }),
    ).resolves.toEqual([])
    diagnostics.close()
  })

  test('cancellation during the final path check cannot return diagnostics', async () => {
    const finalTrust = gate<boolean>()
    let trustedCalls = 0
    const { diagnostics } = await fixture({
      trusted: async () => {
        trustedCalls += 1
        if (trustedCalls === 11) return finalTrust.promise
        return true
      },
    })
    const lease = await diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    const compiling = diagnostics.compile({ lease: lease.lease, generation: 1, source: '# page' })
    while (trustedCalls < 11) await new Promise((resolve) => setTimeout(resolve, 0))
    diagnostics.cancel({ lease: lease.lease, generation: 2 })
    finalTrust.resolve(true)
    await expect(compiling).rejects.toBeDefined()
    diagnostics.close()
  })

  test('a rejected final trust check closes its unpublished watcher and frees capacity', async () => {
    let trustedCalls = 0
    const { diagnostics } = await fixture({
      trusted: async () => {
        trustedCalls += 1
        if (trustedCalls === 6) throw new Error('trust store unavailable')
        return true
      },
    })
    await expect(
      diagnostics.acquire({ remote: identity.remote, path: 'docs/page.mdx', context: 'token' }),
    ).rejects.toThrow('trust store unavailable')
    const leases = await Promise.all(
      Array.from({ length: 4 }, () =>
        diagnostics.acquire({ remote: identity.remote, path: 'docs/page.mdx', context: 'token' }),
      ),
    )
    expect(leases).toHaveLength(4)
    diagnostics.close()
  })

  test('an A-B-A account and vault transition cannot revive an old lease', async () => {
    let activeIdentity = identity
    const { diagnostics } = await fixture({
      context: () => activeIdentity,
      authorize: (candidate) => candidate === activeIdentity,
    })
    const lease = await diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    activeIdentity = {
      ...identity,
      accountGeneration: 2,
      accountId: 'other',
      remote: 'other/vault',
    }
    activeIdentity = { ...identity, accountGeneration: 3 }
    await expect(
      diagnostics.compile({ lease: lease.lease, generation: 1, source: '# stale' }),
    ).rejects.toThrow(/cancelled|unavailable/i)
    diagnostics.close()
  })

  test('replacement during the compile path check fails closed as a context change', async () => {
    const trustGate = gate<boolean>()
    let trustedCalls = 0
    let signalRetired!: () => void
    const retired = new Promise<void>((resolve) => (signalRetired = resolve))
    const { diagnostics, root } = await fixture({
      trusted: async () => {
        trustedCalls += 1
        if (trustedCalls === 7) return trustGate.promise
        return true
      },
      retireResourceOwner: signalRetired,
    })
    const lease = await diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    const compiling = diagnostics.compile({ lease: lease.lease, generation: 1, source: '# page' })
    while (trustedCalls < 7) await new Promise((resolve) => setImmediate(resolve))
    const replacement = join(root, 'docs/replacement.mdx')
    await writeFile(replacement, '# Page')
    await rename(replacement, join(root, 'docs/page.mdx'))
    await retired
    trustGate.resolve(true)
    await expect(compiling).rejects.toThrow('MDX context changed')
    diagnostics.close()
  })

  test('revoke during root resolution prevents lease publication', async () => {
    const rootGate = gate<string>()
    const { diagnostics, root, revoke } = await fixture({ root: () => rootGate.promise })
    const acquisition = diagnostics.acquire({
      remote: identity.remote,
      path: 'docs/page.mdx',
      context: 'token',
    })
    revoke()
    rootGate.resolve(root)
    await expect(acquisition).rejects.toThrow()
    diagnostics.close()
  })
})
