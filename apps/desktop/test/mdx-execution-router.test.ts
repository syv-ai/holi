import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { within } from './fixtures/fixture-deadline'
import { executionRig, REMOTE } from './fixtures/mdx-router'

type Rig = Awaited<ReturnType<typeof executionRig>>
type Lease = Awaited<ReturnType<Rig['acquire']>>

const initial = { x: 10, y: 20, width: 320, height: 240 }
const moved = { x: -5, y: 40, width: 640, height: 480 }
const ok = { ok: true }

async function publish(app: Rig, owner: Lease, source = '# First preview') {
  const result = await app.mdx.compileModules({ ...owner, generation: 1, source })
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  return { ...owner, ...result.artifact! }
}

type Published = Awaited<ReturnType<typeof publish>>

async function present(app: Rig, published: Published) {
  const ticket = await app.mdx.createExecution({ ...published, bounds: initial })
  return { ...published, ...ticket }
}

function attachedView(app: Rig) {
  expect(app.native.attached.size).toBe(1)
  return [...app.native.attached][0]!
}

function observe<T>(result: Promise<T>) {
  let settled = false
  const mark = () => {
    settled = true
  }
  void result.then(mark, mark)
  return {
    result,
    async stillPending() {
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(settled).toBe(false)
    },
  }
}

describe('MDX execution router ownership', () => {
  test('presents the published module graph, moves it, and releases only the presentation', async () => {
    const app = await executionRig()
    await writeFile(join(app.root, 'label.js'), 'export const label = "Ready"\n')
    const published = await publish(
      app,
      await app.acquire(),
      "import { label } from './label.js'\n\n# {label}",
    )
    const graph = await app.mdx.acquireArtifact(published)
    expect(graph).toMatchObject({ entry: 'page.mdx', id: published.id, generation: 1 })
    expect(graph.modules.map(({ path }) => path).sort()).toEqual(['label.js', 'page.mdx'])
    const execution = await present(app, published)
    const view = attachedView(app)
    expect(view.graph).toEqual(graph)
    expect(view.bounds).toEqual(initial)
    await expect(app.mdx.placeExecution({ ...execution, bounds: moved })).resolves.toEqual(ok)
    expect(view.bounds).toEqual(moved)

    await expect(app.mdx.releaseExecution(execution)).resolves.toEqual(ok)
    expect(app.native.attached.size).toBe(0)
    await expect(app.mdx.placeExecution({ ...execution, bounds: initial })).rejects.toThrow()
    await expect(app.mdx.releaseExecution(execution)).resolves.toEqual(ok)
    await expect(app.mdx.acquireArtifact(published)).resolves.toEqual(graph)
  })

  test('rejects malformed or forged ownership and bounds without changing either live view', async () => {
    const app = await executionRig()
    const published = await publish(app, await app.acquire())
    const execution = await present(app, published)
    const firstView = attachedView(app)
    const otherOwner = await app.acquire()
    const other = await present(app, await publish(app, otherOwner, '# Other preview'))
    const otherView = [...app.native.attached].find(({ graph }) => graph.id === other.id)!
    const raw = app.mdx as {
      createExecution(input: unknown): Promise<unknown>
      placeExecution(input: unknown): Promise<unknown>
      releaseExecution(input: unknown): Promise<unknown>
    }
    const ownership = [
      ['malformed lease', { lease: null }],
      ['foreign lease', otherOwner],
      ['malformed generation', { generation: 1.5 }],
      ['wrong generation', { generation: 2 }],
      ['malformed artifact ID', { id: null }],
      ['foreign artifact ID', { id: other.id }],
    ] as const
    for (const [label, change] of ownership) {
      await expect(
        raw.createExecution({ ...published, bounds: moved, ...change }),
        label,
      ).rejects.toThrow()
      await expect(
        raw.placeExecution({ ...execution, bounds: moved, ...change }),
        label,
      ).rejects.toThrow()
    }
    for (const bounds of [
      { ...moved, width: Infinity },
      { ...moved, height: 0 },
      { ...moved, x: 100_001 },
    ]) {
      await expect(raw.createExecution({ ...published, bounds })).rejects.toThrow()
      await expect(raw.placeExecution({ ...execution, bounds })).rejects.toThrow()
    }
    for (const token of [null, other.execution]) {
      await expect(
        raw.placeExecution({ ...execution, execution: token, bounds: moved }),
      ).rejects.toThrow()
    }
    await expect(raw.releaseExecution({ ...execution, execution: null })).rejects.toThrow()
    for (const forged of [
      { ...execution, ...otherOwner },
      { ...execution, generation: 2 },
      { ...execution, id: other.id },
      { ...execution, execution: other.execution },
    ]) {
      await expect(raw.releaseExecution(forged)).resolves.toEqual(ok)
    }
    expect(app.native.attached).toEqual(new Set([firstView, otherView]))
    expect(firstView.bounds).toEqual(initial)
    expect(otherView.bounds).toEqual(initial)
    await expect(app.mdx.placeExecution({ ...execution, bounds: moved })).resolves.toEqual(ok)
    await expect(app.mdx.placeExecution({ ...other, bounds: moved })).resolves.toEqual(ok)
    expect(firstView.bounds).toEqual(moved)
    expect(otherView.bounds).toEqual(moved)
  })

  test('retires the prior view on same-generation publication, including a failed replacement', async () => {
    const app = await executionRig()
    const owner = await app.acquire()
    const first = await present(app, await publish(app, owner))
    const second = await publish(app, owner, '# Replacement')
    expect(second.id).not.toBe(first.id)
    expect(app.native.attached.size).toBe(0)
    await expect(app.mdx.placeExecution({ ...first, bounds: moved })).rejects.toThrow()
    await expect(app.mdx.createExecution({ ...first, bounds: initial })).rejects.toThrow()

    const running = await present(app, second)
    const failure = await app.mdx.compileModules({
      ...owner,
      generation: 1,
      source: "import './missing.js'\n",
    })
    expect(failure.diagnostics.length).toBeGreaterThan(0)
    expect(failure.artifact).toBeUndefined()
    expect(app.native.attached.size).toBe(0)
    await expect(app.mdx.placeExecution({ ...running, bounds: moved })).rejects.toThrow()
    await expect(app.mdx.createExecution({ ...second, bounds: initial })).rejects.toThrow()
  })

  const invalidations = {
    cancel: (app, execution) => app.mdx.cancelCompile(execution),
    'lease release': (app, execution) => app.mdx.releaseDiagnosticsLease(execution),
    'dependency save': (app) =>
      app.caller.files.write({
        remote: REMOTE,
        path: 'part.js',
        bytes: new TextEncoder().encode('export const value = 2'),
      }),
    'trust revocation': async (app) => {
      const { context } = await app.mdx.status({ remote: REMOTE })
      await expect(app.mdx.revoke({ remote: REMOTE, context: context! })).resolves.toEqual({
        trusted: false,
      })
    },
    'document context replacement': (app) => app.retireDocument(),
    'account sign-out': (app) => app.caller.auth.signOut(),
    'vault switch': async (app) => {
      const remote = 'syv-ai/other'
      await app.registry.add({ remote, path: app.root, name: 'other', lastOpenedAt: '2026-01-01' })
      await app.caller.vaults.open({ remote })
    },
    'diagnostics close': (app) => app.closeDiagnostics(),
  } satisfies Record<string, (app: Rig, execution: Published) => unknown>

  test.each(Object.entries(invalidations))(
    'removes a live view after %s',
    async (_label, invalidate) => {
      const app = await executionRig()
      await writeFile(join(app.root, 'part.js'), 'export const value = 1')
      const execution = await present(
        app,
        await publish(app, await app.acquire(), "import './part.js'\n"),
      )
      attachedView(app)
      await invalidate(app, execution)
      expect(app.native.attached.size).toBe(0)
      await expect(app.mdx.placeExecution({ ...execution, bounds: moved })).rejects.toThrow()
      await expect(app.mdx.createExecution({ ...execution, bounds: initial })).rejects.toThrow()
    },
  )

  test('removes a running view when a dependency changes outside the router', async () => {
    const app = await executionRig()
    const file = join(app.root, 'part.js')
    await writeFile(file, 'export const value = 1')
    const execution = await present(
      app,
      await publish(app, await app.acquire(), "import './part.js'\n"),
    )
    const view = attachedView(app)
    await writeFile(file, 'export const value = 200')
    await within(view.closed, 3_000, 'presentation closes after a dependency changes')
    expect(app.native.attached.size).toBe(0)
    await expect(app.mdx.placeExecution({ ...execution, bounds: moved })).rejects.toThrow()
    await expect(app.mdx.createExecution({ ...execution, bounds: initial })).rejects.toThrow()
  })

  const retire = {
    'execution release': (app: Rig, ticket: Awaited<ReturnType<typeof present>>) =>
      app.mdx.releaseExecution(ticket),
    'lease release': (app: Rig, ticket: Published) => app.mdx.releaseDiagnosticsLease(ticket),
    cancel: (app: Rig, ticket: Published) => app.mdx.cancelCompile(ticket),
  }

  test.each(Object.entries(retire))(
    '%s does not acknowledge until native drain',
    async (_, act) => {
      const app = await executionRig()
      const ticket = await present(app, await publish(app, await app.acquire()))
      const view = attachedView(app)
      const finish = view.holdClose()
      const acknowledgement = observe(act(app, ticket))
      try {
        await within(view.retiring, 3_000, 'native retirement begins')
        await expect(app.mdx.placeExecution({ ...ticket, bounds: moved })).rejects.toThrow()
        await acknowledgement.stillPending()
      } finally {
        finish()
      }
      await expect(acknowledgement.result).resolves.toEqual(ok)
    },
  )

  test('reports native cleanup failure instead of acknowledging a release', async () => {
    const app = await executionRig()
    const ticket = await present(app, await publish(app, await app.acquire()))
    const view = attachedView(app)
    const finish = view.holdClose(new Error('native drain failed'))
    const acknowledgement = observe(app.mdx.releaseExecution(ticket))
    try {
      await within(view.retiring, 3_000, 'native retirement begins')
      await acknowledgement.stillPending()
    } finally {
      finish()
    }
    await expect(acknowledgement.result).rejects.toThrow('native drain failed')
  })

  test('cancellation and stale creation both wait for a late native result to drain', async () => {
    const app = await executionRig()
    const first = await publish(app, await app.acquire())
    const held = app.native.holdNextCreateResult()
    const pending = observe(present(app, first))
    const late = await within(held.attached, 3_000, 'host attaches the first presentation')
    const finish = late.holdClose()
    const cancellation = observe(app.mdx.cancelCompile(first))
    try {
      await within(late.retiring, 3_000, 'late native result begins retirement')
      await cancellation.stillPending()
      held.deliver()
      await pending.stillPending()
      await cancellation.stillPending()
    } finally {
      held.deliver()
      finish()
    }
    await expect(pending.result).rejects.toThrow(/unavailable|current/i)
    await expect(cancellation.result).resolves.toEqual(ok)
    expect(app.native.attached.size).toBe(0)
    await expect(present(app, first)).rejects.toThrow()
  })

  test('replacement waits for its prior presentation to drain when both partitions are occupied', async () => {
    const app = await executionRig()
    const published = await publish(app, await app.acquire())
    const first = await present(app, published)
    const old = attachedView(app)
    const other = await present(app, await publish(app, await app.acquire()))
    const finish = old.holdClose()
    const replacement = observe(present(app, published))
    const staleRelease = observe(app.mdx.releaseExecution(first))
    try {
      await within(old.retiring, 3_000, 'prior presentation begins retirement')
      await replacement.stillPending()
      await staleRelease.stillPending()
    } finally {
      finish()
    }
    const current = await replacement.result
    expect(current.execution).not.toBe(first.execution)
    await expect(staleRelease.result).resolves.toEqual(ok)
    await expect(app.mdx.releaseExecution(first)).resolves.toEqual(ok)
    await expect(app.mdx.placeExecution({ ...first, bounds: moved })).rejects.toThrow()
    await expect(app.mdx.placeExecution({ ...current, bounds: moved })).resolves.toEqual(ok)
    await expect(app.mdx.placeExecution({ ...other, bounds: moved })).resolves.toEqual(ok)
    expect(app.native.attached.size).toBe(2)
  })

  test('recreates a presentation from the same publication after the guest closes', async () => {
    const app = await executionRig()
    const published = await publish(app, await app.acquire())
    const first = await present(app, published)
    const old = attachedView(app)
    await old.closeGuest()
    expect(app.native.attached.size).toBe(0)
    await expect(app.mdx.placeExecution({ ...first, bounds: moved })).rejects.toThrow()
    const replacement = await present(app, published)
    expect(replacement.execution).not.toBe(first.execution)
    const current = attachedView(app)
    expect(current).not.toBe(old)
    expect(current.graph).toEqual(old.graph)
    await expect(app.mdx.placeExecution({ ...replacement, bounds: moved })).resolves.toEqual(ok)
    expect(current.bounds).toEqual(moved)
  })
})
