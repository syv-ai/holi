import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MdxExecutionIntent, MdxExecutionRef, MdxExecutionState } from '@holi/shared'
import { describe, expect, test } from 'vitest'
import { pollFixture, within } from './fixtures/fixture-deadline'
import { executionRig, REMOTE } from './fixtures/mdx-router'

type Rig = Awaited<ReturnType<typeof executionRig>>
type Lease = Awaited<ReturnType<Rig['acquire']>>

const initial = { x: 10, y: 20, width: 320, height: 240 }
const moved = { x: -5, y: 40, width: 640, height: 480 }
const idle = { kind: 'idle' }
const loading = { kind: 'loading' }
const ready = { kind: 'ready' }
const ok = { ok: true }

async function publish(app: Rig, owner: Lease, source = '# First preview') {
  const result = await app.mdx.compileModules({ ...owner, generation: 1, source })
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  return { ...owner, ...result.artifact! }
}

type Published = Awaited<ReturnType<typeof publish>>

function intent(
  ref: MdxExecutionRef,
  change: Partial<MdxExecutionIntent> = {},
): MdxExecutionIntent {
  return { ...ref, revision: 1, bounds: initial, theme: 'light', ...change }
}

function waitForState(app: Rig, ref: MdxExecutionRef, expected: MdxExecutionState['kind']) {
  return pollFixture(
    async () => {
      const state = await app.mdx.executionState(ref)
      return state.kind === expected ? state : undefined
    },
    performance.now() + 3_000,
    `execution becomes ${expected}`,
    10,
  )
}

async function present(app: Rig, published: Published, epoch = 1) {
  const ref = { ...published, epoch }
  await expect(app.mdx.presentExecution(intent(ref))).resolves.toEqual(loading)
  await waitForState(app, ref, 'ready')
  return ref
}

function attachedView(app: Rig) {
  expect(app.native.attached.size).toBe(1)
  return [...app.native.attached][0]!
}

function observe(result: Promise<unknown>) {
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

async function expectUnavailable(app: Rig, ref: MdxExecutionRef) {
  await expect(app.mdx.executionState(ref)).rejects.toThrow()
  await expect(app.mdx.presentExecution(intent(ref, { epoch: ref.epoch + 1 }))).rejects.toThrow()
}

describe('MDX execution router ownership', () => {
  test('attaches the published graph at the latest pending placement, moves it live and retires it', async () => {
    const app = await executionRig()
    await writeFile(join(app.root, 'label.js'), 'export const label = "Ready"\n')
    const published = await publish(
      app,
      await app.acquire(),
      "import { label } from './label.js'\n\n# {label}",
    )
    const graph = await app.mdx.acquireArtifact(published)
    expect(graph.modules.map(({ path }) => path).sort()).toEqual(['label.js', 'page.mdx'])
    const ref = { ...published, epoch: 1 }
    const startup = app.native.holdNextStartup()
    await expect(app.mdx.executionState(ref)).resolves.toEqual(idle)
    await expect(app.mdx.presentExecution(intent(ref))).resolves.toEqual(loading)
    await within(startup.started, 3_000, 'native guest begins startup')
    await expect(app.mdx.executionState(ref)).resolves.toEqual(loading)
    await expect(
      app.mdx.presentExecution(intent(ref, { revision: 3, bounds: moved, theme: 'dark' })),
    ).resolves.toEqual(loading)
    await app.mdx.presentExecution(intent(ref, { revision: 2, bounds: null }))
    expect(app.native.attached.size).toBe(0)
    startup.finish()

    await waitForState(app, ref, 'ready')
    const view = attachedView(app)
    expect(view.graph).toEqual(graph)
    expect(app.native.attachments).toEqual([{ bounds: moved, theme: 'dark' }])
    expect(view.placement).toEqual({ bounds: moved, theme: 'dark' })
    await expect(app.mdx.presentExecution(intent(ref, { revision: 4 }))).resolves.toEqual(ready)
    await app.mdx.presentExecution(intent(ref, { revision: 4, bounds: moved, theme: 'dark' }))
    expect(view.placement).toEqual({ bounds: initial, theme: 'light' })

    await expect(
      app.mdx.presentExecution(intent(ref, { revision: 5, bounds: null })),
    ).resolves.toEqual(idle)
    await expect(
      app.mdx.presentExecution(intent(ref, { revision: 6, bounds: moved })),
    ).resolves.toEqual(idle)
    expect(app.native.attached.size).toBe(0)
    await expect(app.mdx.acquireArtifact(published)).resolves.toEqual(graph)
  })

  const retirePending = {
    hide: (app: Rig, ref: MdxExecutionRef) =>
      app.mdx.presentExecution(intent(ref, { revision: 2, bounds: null })),
    'lease release': (app: Rig, ref: MdxExecutionRef) => app.mdx.releaseDiagnosticsLease(ref),
    cancel: (app: Rig, ref: MdxExecutionRef) => app.mdx.cancelCompile(ref),
  }

  test.each(Object.entries(retirePending))(
    '%s fences late attachment and awaits pending native drain',
    async (action, retire) => {
      const app = await executionRig()
      const ref = { ...(await publish(app, await app.acquire())), epoch: 1 }
      const startup = app.native.holdNextStartup()
      await expect(app.mdx.presentExecution(intent(ref))).resolves.toEqual(loading)
      const guest = await within(startup.started, 3_000, 'native guest begins startup')
      const finishDrain = guest.holdClose()
      const acknowledgement = observe(retire(app, ref))
      try {
        await within(guest.retiring, 3_000, 'pending native guest retires')
        if (action === 'hide') await expect(app.mdx.executionState(ref)).resolves.toEqual(idle)
        else await expectUnavailable(app, ref)
        startup.finish()
        await acknowledgement.stillPending()
        expect(app.native.attachments).toEqual([])
      } finally {
        startup.finish()
        finishDrain()
      }
      await expect(acknowledgement.result).resolves.toEqual(action === 'hide' ? idle : ok)
      expect(app.native.attachments).toEqual([])
    },
  )

  test('replaces a presentation only after drain and ignores stale epochs with either intent', async () => {
    const app = await executionRig()
    const published = await publish(app, await app.acquire())
    const first = await present(app, published)
    const old = attachedView(app)
    const other = await present(app, await publish(app, await app.acquire()))
    const otherView = [...app.native.attached].find(({ graph }) => graph.id === other.id)!
    const finish = old.holdClose()
    const replacement = { ...published, epoch: 3 }
    try {
      await expect(app.mdx.presentExecution(intent(replacement))).resolves.toEqual(loading)
      await within(old.retiring, 3_000, 'prior presentation retires')
      for (const epoch of [1, 2]) {
        await expect(
          app.mdx.presentExecution(
            intent({ ...published, epoch }, { revision: 100, bounds: null }),
          ),
        ).resolves.toEqual(idle)
        await expect(
          app.mdx.presentExecution(
            intent({ ...published, epoch }, { revision: 101, bounds: moved }),
          ),
        ).resolves.toEqual(idle)
      }
      await expect(app.mdx.executionState(first)).resolves.toEqual(idle)
      await expect(app.mdx.executionState(replacement)).resolves.toEqual(loading)
      expect(app.native.attached).toEqual(new Set([otherView]))
    } finally {
      finish()
    }
    await waitForState(app, replacement, 'ready')
    await app.mdx.presentExecution(intent(first, { revision: 102, bounds: null }))
    await expect(app.mdx.executionState(other)).resolves.toEqual(ready)
    expect(app.native.attached.size).toBe(2)
    expect(app.native.attached.has(old)).toBe(false)
    const hidden = { ...replacement, epoch: 4 }
    await expect(
      app.mdx.presentExecution(intent(hidden, { revision: 2, bounds: null })),
    ).resolves.toEqual(idle)
    await expect(app.mdx.presentExecution(intent(hidden, { revision: 3 }))).resolves.toEqual(idle)
    expect(app.native.attached).toEqual(new Set([otherView]))
  })

  test('rejects malformed or forged ownership, ordering, theme and bounds without changing live views', async () => {
    const app = await executionRig()
    const first = await present(app, await publish(app, await app.acquire()))
    const firstView = attachedView(app)
    const other = await present(app, await publish(app, await app.acquire(), '# Other preview'))
    const otherView = [...app.native.attached].find(({ graph }) => graph.id === other.id)!
    const raw = app.mdx as {
      presentExecution(input: unknown): Promise<unknown>
      executionState(input: unknown): Promise<unknown>
    }
    for (const change of [
      { lease: null },
      { lease: other.lease },
      { generation: 1.5 },
      { generation: 2 },
      { id: null },
      { id: other.id },
      { epoch: Number.MAX_SAFE_INTEGER + 1 },
      { epoch: 0 },
    ]) {
      await expect(raw.executionState({ ...first, ...change })).rejects.toThrow()
      await expect(
        raw.presentExecution({ ...intent(first, { revision: 2, bounds: null }), ...change }),
      ).rejects.toThrow()
    }
    for (const change of [
      { bounds: { ...moved, width: Infinity } },
      { bounds: { ...moved, height: 0 } },
      { bounds: { ...moved, x: 100_001 } },
      { theme: 'system' },
      { revision: 2.5 },
    ]) {
      await expect(
        raw.presentExecution({ ...intent(first, { revision: 2, bounds: moved }), ...change }),
      ).rejects.toThrow()
    }
    expect(app.native.attached).toEqual(new Set([firstView, otherView]))
    expect(firstView.placement?.bounds).toEqual(initial)
    expect(otherView.placement?.bounds).toEqual(initial)
  })

  test('supersedes prior publications even at the same generation, without resetting epoch ordering', async () => {
    const app = await executionRig()
    const owner = await app.acquire()
    const first = await present(app, await publish(app, owner))
    const second = await publish(app, owner, '# Replacement')
    expect(app.native.attached.size).toBe(0)
    await expectUnavailable(app, first)
    await expect(app.mdx.presentExecution(intent({ ...second, epoch: 1 }))).resolves.toEqual(idle)
    const running = await present(app, second, 2)
    const failure = await app.mdx.compileModules({
      ...owner,
      generation: 1,
      source: "import './missing.js'\n",
    })
    expect(failure.diagnostics.length).toBeGreaterThan(0)
    expect(failure.artifact).toBeUndefined()
    expect(app.native.attached.size).toBe(0)
    await expectUnavailable(app, running)
  })

  const invalidations = {
    'dependency save': (app) =>
      app.caller.files.write({
        remote: REMOTE,
        path: 'part.js',
        bytes: new TextEncoder().encode('export const value = 2'),
      }),
    'document rename': (app) =>
      app.caller.notes.rename({ remote: REMOTE, from: 'page.mdx', to: 'renamed.mdx' }),
    'document deletion': (app) => app.caller.notes.delete({ remote: REMOTE, path: 'page.mdx' }),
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
  } satisfies Record<string, (app: Rig) => unknown>

  test.each(Object.entries(invalidations))(
    'removes a live view after %s',
    async (_label, invalidate) => {
      const app = await executionRig()
      await writeFile(join(app.root, 'part.js'), 'export const value = 1')
      const ref = await present(
        app,
        await publish(app, await app.acquire(), "import './part.js'\n"),
      )
      await invalidate(app)
      expect(app.native.attached.size).toBe(0)
      await expectUnavailable(app, ref)
    },
  )

  test('removes a running view when a dependency changes outside the router', async () => {
    const app = await executionRig()
    const file = join(app.root, 'part.js')
    await writeFile(file, 'export const value = 1')
    const ref = await present(app, await publish(app, await app.acquire(), "import './part.js'\n"))
    const view = attachedView(app)
    await writeFile(file, 'export const value = 200')
    await within(view.closed, 3_000, 'presentation closes after a dependency changes')
    expect(app.native.attached.size).toBe(0)
    await expectUnavailable(app, ref)
  })

  test.each(['first render', 'native renderer exit'] as const)(
    '%s failure is observable and only a new epoch retries it',
    async (failure) => {
      const app = await executionRig()
      const published = await publish(app, await app.acquire())
      const ref = { ...published, epoch: 1 }
      if (failure === 'first render') {
        const startup = app.native.holdNextStartup()
        await expect(app.mdx.presentExecution(intent(ref))).resolves.toEqual(loading)
        await within(startup.started, 3_000, 'native guest begins startup')
        startup.finish(new Error('first render failed'))
      } else {
        await present(app, published)
        attachedView(app).crash()
      }
      const failed = { kind: 'error', reason: 'guest' }
      await expect(waitForState(app, ref, 'error')).resolves.toEqual(failed)
      await expect(
        app.mdx.presentExecution(intent(ref, { revision: 2, bounds: moved })),
      ).resolves.toEqual(failed)
      const attachments = app.native.attachments.length
      await expect(
        app.mdx.presentExecution(intent(ref, { revision: 3, bounds: null })),
      ).resolves.toEqual(failed)
      await expect(
        app.mdx.presentExecution(intent(ref, { revision: 4, bounds: moved })),
      ).resolves.toEqual(failed)
      await expect(app.mdx.executionState(ref)).resolves.toEqual(failed)
      expect(app.native.attachments).toHaveLength(attachments)
      expect(app.native.attached.size).toBe(0)
      const retried = await present(app, published, 2)
      expect(attachedView(app).graph.id).toBe(retried.id)
      expect(app.native.attachments).toHaveLength(attachments + 1)
    },
  )

  test('reports failed cleanup instead of acknowledging a live hide or reusing its partition', async () => {
    const app = await executionRig()
    const ref = await present(app, await publish(app, await app.acquire()))
    const view = attachedView(app)
    const finish = view.holdClose(new Error('native drain failed'))
    const hide = intent(ref, { revision: 2, bounds: null })
    const acknowledgement = observe(app.mdx.presentExecution(hide))
    try {
      await within(view.retiring, 3_000, 'live guest retires')
      expect(app.native.attached.size).toBe(0)
      await acknowledgement.stillPending()
    } finally {
      finish()
    }
    await expect(acknowledgement.result).rejects.toThrow()
    await expect(app.mdx.executionState(ref)).resolves.toEqual({ kind: 'error', reason: 'cleanup' })
    await expect(app.mdx.presentExecution(hide)).rejects.toThrow()
    await present(app, ref, 2)
    const another = { ...(await publish(app, await app.acquire())), epoch: 1 }
    await app.mdx.presentExecution(intent(another))
    await expect(waitForState(app, another, 'error')).resolves.toMatchObject({ kind: 'error' })
    expect(app.native.attached.size).toBe(1)
    await expect(app.mdx.releaseDiagnosticsLease(ref)).rejects.toThrow()
    await expect(app.native.close()).rejects.toThrow()
  })

  test('late and repeated release report a failed native drain after document rename', async () => {
    const app = await executionRig()
    const withoutExecution = await app.acquire()
    const ref = await present(app, await publish(app, await app.acquire()))
    const view = attachedView(app)
    const finish = view.holdClose(new Error('native drain failed'))
    const closing = observe(app.mdx.presentExecution(intent(ref, { revision: 2, bounds: null })))
    try {
      await within(view.retiring, 3_000, 'document guest retires')
      await invalidations['document rename'](app)
      await expectUnavailable(app, ref)
      expect(app.native.attached.size).toBe(0)
      await closing.stillPending()
    } finally {
      finish()
    }
    await expect(within(closing.result, 3_000, 'hide fails after rename')).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    })
    await expect(app.mdx.releaseDiagnosticsLease(ref)).rejects.toThrow()
    await expect(app.mdx.releaseDiagnosticsLease(ref)).rejects.toThrow()
    await expect(app.mdx.releaseDiagnosticsLease(withoutExecution)).resolves.toEqual(ok)
    await expect(app.native.close()).rejects.toThrow()
  })
})
