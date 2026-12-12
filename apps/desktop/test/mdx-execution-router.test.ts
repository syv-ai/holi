import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openRepo } from '../src/main/git'
import { createSeenRevisions } from '../src/main/vault/subscriptions'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  MdxArtifactGraph,
  MdxExecutionIntent,
  MdxExecutionRef,
  MdxExecutionState,
} from '@holi/shared'
import type { BrowserWindow } from 'electron'
import { describe, expect, test, vi } from 'vitest'
import { inspectMdxCssResources } from '../src/main/mdx-css-resources'
import { createMdxExecutionHost } from '../src/main/mdx-execution'
import { pollFixture, within } from './fixtures/fixture-deadline'
import { executionRig, gate, REMOTE } from './fixtures/mdx-router'

const electron = vi.hoisted(() => ({
  app: { getAppPath: vi.fn() },
  session: { fromPartition: vi.fn() },
  WebContentsView: vi.fn(),
}))
vi.mock('electron', () => electron)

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
  test.each(['ready', 'failed before acknowledgement', 'failed during acknowledgement'] as const)(
    'display receipts require the exact native presentation to remain %s',
    async (scenario) => {
      const app = await executionRig()
      const run = promisify(execFile)
      const git = (...args: string[]) =>
        run('git', [
          '-C',
          app.root,
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ])
      await git('init', '-b', 'main')
      await git('config', 'user.name', 'Test')
      await git('config', 'user.email', 'test@example.invalid')
      await git('remote', 'add', 'origin', 'https://github.com/syv-ai/notes.git')
      await git('add', 'page.mdx')
      await git('commit', '-m', 'baseline')
      const repo = openRepo(app.root)
      Object.assign(app.selected()!, { repo })
      await app.caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
      const source = '# Displayed revision'
      await writeFile(join(app.root, 'page.mdx'), source)
      await git('add', 'page.mdx')
      await git('commit', '-m', 'displayed revision')
      const revision = await repo.head()
      const ref = await present(app, await publish(app, await app.acquire(), source))
      const display = await app.caller.subscriptions.readForDisplay({
        remote: REMOTE,
        path: 'page.mdx',
        mdxExecution: ref,
      })
      expect(display).toMatchObject({ text: source, receipt: expect.any(String), revision })
      if (scenario === 'failed before acknowledgement') {
        attachedView(app).crash()
        await waitForState(app, ref, 'error')
      }
      const entered = gate()
      const release = gate()
      const original = repo.isAncestor.bind(repo)
      if (scenario === 'failed during acknowledgement') {
        vi.spyOn(repo, 'isAncestor').mockImplementation(async (...args) => {
          const answer = await original(...args)
          entered.resolve()
          await release.promise
          return answer
        })
      }
      const acknowledgement = observe(
        app.caller.subscriptions.acknowledgeDisplay({
          remote: REMOTE,
          path: 'page.mdx',
          receipt: display.receipt!,
        }),
      )
      try {
        if (scenario === 'failed during acknowledgement') {
          await within(entered.promise, 3000, 'acknowledgement checks repository history')
          attachedView(app).crash()
          await waitForState(app, ref, 'error')
          release.resolve()
        }
        if (scenario === 'ready')
          await expect(acknowledgement.result).resolves.toMatchObject({ seen: revision })
        else await expect(acknowledgement.result).rejects.toThrow()
        const persisted = await createSeenRevisions(
          join(app.dir, 'user-data', 'subscription-seen.json'),
        ).get(REMOTE, 'page.mdx')
        expect(persisted?.seen ?? null).toBe(scenario === 'ready' ? revision : null)
      } finally {
        release.resolve()
      }
    },
  )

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

type GuestRequest = Pick<
  Electron.OnBeforeRequestListenerDetails,
  'url' | 'method' | 'resourceType' | 'webContentsId' | 'uploadData'
> & {
  frame: Pick<Electron.WebFrameMain, 'frameTreeNodeId'> | null
  headers?: Record<string, string>
}

class ElectronGuest extends EventEmitter {
  readonly id = 19
  readonly mainFrame = { frameTreeNodeId: 7 }
  readonly linked = gate<string>()
  readonly stylesheetResult = gate<'load' | 'error'>()
  offline = false
  visible = false
  private backgroundThrottling = true
  destroyed = false
  url = ''
  bootstrap = ''
  private filter:
    ((details: GuestRequest, respond: (result: { cancel: boolean }) => void) => void) | undefined
  private handler: ((request: Request) => Response) | undefined
  readonly debugger = Object.assign(new EventEmitter(), {
    attach() {},
    sendCommand: async (method: string, params: Record<string, unknown> = {}) => {
      switch (method) {
        case 'Page.enable':
        case 'Runtime.addBinding':
        case 'Page.setInterceptFileChooserDialog':
        case 'Emulation.setEmulatedMedia':
          return {}
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'guest-main', url: this.url } } }
        case 'Runtime.enable':
          this.context(10, '', true)
          return {}
        case 'Page.addScriptToEvaluateOnNewDocument':
          if (typeof params.worldName === 'string') this.context(11, params.worldName, false)
          return {}
        case 'Runtime.evaluate': {
          if (params.contextId !== 10 || params.awaitPromise !== true)
            throw new Error('Invalid launch context')
          try {
            await this.evaluateStylesheetImport()
            return { result: { value: true } }
          } catch (error) {
            return { exceptionDetails: { text: String(error) } }
          }
        }
        default:
          throw new Error(`Unexpected debugger command ${method}`)
      }
    },
  })
  readonly session = Object.assign(new EventEmitter(), {
    webRequest: {
      onBeforeRequest: (filter: NonNullable<ElectronGuest['filter']>) => {
        this.filter = filter
      },
    },
    protocol: {
      handle: (scheme: string, handler: NonNullable<ElectronGuest['handler']>) => {
        if (scheme !== 'https' || this.handler) throw new Error('Invalid protocol registration')
        this.handler = handler
      },
      unhandle: () => {
        this.handler = undefined
      },
    },
    enableNetworkEmulation: ({ offline }: { offline: boolean }) => {
      this.offline = offline
    },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {},
    async setProxy() {},
    async closeAllConnections() {},
    async clearData() {},
    async clearHostResolverCache() {},
  })

  async request(
    url: string,
    resourceType: GuestRequest['resourceType'],
    override: Partial<GuestRequest> = {},
  ) {
    const details = {
      url,
      resourceType,
      method: 'GET',
      webContentsId: this.id,
      frame: this.mainFrame,
      ...override,
    }
    const cancelled = await new Promise<boolean>((resolve) => {
      if (!this.filter) throw new Error('No session filter')
      this.filter(details, ({ cancel }) => resolve(cancel))
    })
    if (cancelled) return null
    if (!this.handler || new URL(details.url).protocol !== 'https:')
      throw new Error('Unintercepted request')
    return this.handler(
      new Request(details.url, { method: details.method, headers: details.headers }),
    )
  }

  async loadURL(url: string) {
    const response = await this.request(url, 'mainFrame')
    if (!response?.ok) throw new Error('Navigation failed')
    this.url = url
    this.bootstrap = await response.text()
    this.emit('did-navigate', {}, url)
  }

  isDestroyed() {
    return this.destroyed
  }
  close() {
    this.destroyed = true
    this.emit('destroyed')
  }
  setWindowOpenHandler() {}
  setWebRTCIPHandlingPolicy() {}
  getBackgroundThrottling() {
    return this.backgroundThrottling
  }
  setBackgroundThrottling(allowed: boolean) {
    this.backgroundThrottling = allowed
  }

  private context(id: number, name: string, isDefault: boolean) {
    this.debugger.emit('message', {}, 'Runtime.executionContextCreated', {
      context: {
        id,
        name,
        auxData: { frameId: 'guest-main', isDefault, type: isDefault ? 'default' : 'isolated' },
      },
    })
  }

  private async evaluateStylesheetImport() {
    const map = JSON.parse(
      this.bootstrap.match(/<script type="importmap">([\s\S]*?)<\/script>/)![1]!,
    )
    const entry = new URL('./module/page.mdx', this.url).href
    const shimUrl = map.scopes[entry][new URL('./theme.css', entry).href]
    const shim = await this.request(shimUrl, 'script')
    if (!shim?.ok) throw new Error('Stylesheet module unavailable')
    const listeners = new EventEmitter()
    const link = {
      href: '',
      rel: '',
      crossOrigin: '',
      addEventListener: listeners.on.bind(listeners),
    }
    const document = {
      createElement(tag: string) {
        if (tag !== 'link') throw new Error('Expected a stylesheet link')
        return link
      },
      head: {
        append: (value: typeof link) => {
          if (value !== link || value.rel !== 'stylesheet')
            throw new Error('Expected a stylesheet link')
          this.linked.resolve(link.href)
          void (async () => {
            const response = await this.request(link.href, 'stylesheet')
            const result = await this.stylesheetResult.promise
            if (this.destroyed) return
            listeners.emit(response?.ok ? result : 'error', { isTrusted: true })
          })()
        },
      },
    }
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
    await new AsyncFunction('document', await shim.text())(document)
  }
}

const styledGraph: MdxArtifactGraph = {
  id: 'styled',
  generation: 1,
  entry: 'page.mdx',
  modules: [
    {
      path: 'page.mdx',
      code: 'import "./theme.css"; export default 1',
      imports: { './theme.css': { path: 'theme.css' } },
    },
  ],
  resources: [
    {
      path: 'theme.css',
      kind: 'stylesheet',
      source:
        '@font-face { font-family: Holi; src: url("font.woff2"); } .hero { background: url("image.png"); }',
      imports: { 'font.woff2': { path: 'font.woff2' }, 'image.png': { path: 'image.png' } },
    },
    { path: 'font.woff2', kind: 'binary', mime: 'font/woff2', base64: 'd09GMg==' },
    { path: 'image.png', kind: 'binary', mime: 'image/png', base64: 'AAEC' },
  ],
}

describe('MDX execution host stylesheet admission', () => {
  test.each(['load', 'error'] as const)(
    'waits for the stylesheet link to %s before deciding startup',
    async (outcome) => {
      const dir = await mkdtemp(join(tmpdir(), 'mdx-execution-host-'))
      const runtimeDir = join(dir, 'out', 'mdx-runtime')
      const guest = new ElectronGuest()
      const attached = new Set<unknown>()
      const owner = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        contentView: {
          addChildView: (view: unknown) => attached.add(view),
          removeChildView: (view: unknown) => attached.delete(view),
        },
      })
      const host = createMdxExecutionHost(() => owner as unknown as BrowserWindow)
      try {
        await mkdir(runtimeDir, { recursive: true })
        await writeFile(join(runtimeDir, 'runtime.js'), 'export const mount = () => true')
        electron.app.getAppPath.mockReturnValue(dir)
        electron.session.fromPartition.mockReturnValue(guest.session)
        electron.WebContentsView.mockImplementation(function () {
          return {
            webContents: guest,
            setBounds() {},
            setVisible(visible: boolean) {
              guest.visible = visible
            },
          }
        })
        const presentation = host.start({
          graph: styledGraph,
          reference: { id: styledGraph.id, generation: 1, epoch: 1, lease: 'lease' },
          focused() {},
          placement: () => ({ bounds: initial, theme: 'light' }),
        })
        const readiness = observe(presentation.ready)
        const css = await within(guest.linked.promise, 3000, 'stylesheet link begins loading')
        await readiness.stillPending()
        expect(attached.size).toBe(0)
        expect(guest.visible).toBe(false)
        expect(guest.offline).toBe(true)
        if (outcome === 'load') {
          const stylesheet = await guest.request(css, 'stylesheet')
          expect(stylesheet?.status).toBe(200)
          expect(stylesheet?.headers.get('content-type')).toBe('text/css; charset=utf-8')
          const inspected = inspectMdxCssResources(await stylesheet!.text())
          expect(inspected.diagnostics).toEqual([])
          const [font, image] = inspected.dependencies.map(({ specifier }) => specifier)
          const script = new URL('./module/page.mdx', guest.url).href
          for (const [url, type, mime, bytes] of [
            [font!, 'font', 'font/woff2', Buffer.from('wOF2')],
            [image!, 'image', 'image/png', Buffer.from([0, 1, 2])],
            [
              script,
              'script',
              'text/javascript; charset=utf-8',
              Buffer.from(styledGraph.modules[0]!.code),
            ],
          ] as const) {
            const response = await guest.request(url, type)
            expect(response?.headers.get('content-type')).toBe(mime)
            expect(response?.headers.get('access-control-allow-origin')).toBe('null')
            expect(Buffer.from(await response!.arrayBuffer())).toEqual(bytes)
          }
          for (const [url, type, overrides] of [
            [css, 'script'],
            [script, 'stylesheet'],
            [font!, 'image'],
            [image!, 'font'],
            [css, 'xhr'],
            [image!, 'media'],
            [css, 'stylesheet', { method: 'POST' }],
            [css, 'stylesheet', { method: 'HEAD' }],
            [css, 'stylesheet', { frame: null }],
            [css, 'stylesheet', { frame: { frameTreeNodeId: 8 } }],
            [css, 'stylesheet', { webContentsId: 20 }],
            [css + '?variant=1', 'stylesheet'],
            [
              css.replace(new URL(guest.url).pathname.split('/')[1]!, 'retired-publication'),
              'stylesheet',
            ],
            ['https://cdn.example/theme.css', 'stylesheet'],
            [guest.url, 'mainFrame'],
          ] as const)
            expect(await guest.request(url, type, overrides)).toBeNull()
        }
        guest.stylesheetResult.resolve(outcome)
        if (outcome === 'load') {
          await expect(readiness.result).resolves.toBeUndefined()
          expect(attached.size).toBe(1)
          expect(guest.visible).toBe(true)
          presentation.retire()
        } else {
          await expect(readiness.result).rejects.toThrow()
          expect(attached.size).toBe(0)
          expect(guest.visible).toBe(false)
        }
        await presentation.closed
        expect(guest.isDestroyed()).toBe(true)
        expect(attached.size).toBe(0)
        expect(await guest.request(css, 'stylesheet')).toBeNull()
      } finally {
        guest.stylesheetResult.resolve('error')
        await host.close()
        await rm(dir, { recursive: true, force: true })
      }
    },
  )

  test('serves exact media bytes and single byte ranges only to the current media request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mdx-execution-host-media-'))
    const runtimeDir = join(dir, 'out', 'mdx-runtime')
    const guest = new ElectronGuest()
    const attached = new Set<unknown>()
    const owner = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      contentView: {
        addChildView: (view: unknown) => attached.add(view),
        removeChildView: (view: unknown) => attached.delete(view),
      },
    })
    const host = createMdxExecutionHost(() => owner as unknown as BrowserWindow)
    const path = 'assets/clip.mp4'
    const graph = {
      ...styledGraph,
      id: 'media',
      modules: [
        {
          ...styledGraph.modules[0]!,
          code: 'import "./theme.css"; import clip from "./assets/clip.mp4"',
          imports: {
            './theme.css': { path: 'theme.css' },
            './assets/clip.mp4': { resource: path },
          },
        },
      ],
      resources: [
        ...styledGraph.resources!,
        { path, kind: 'binary', mime: 'video/mp4', base64: 'AAECAwQ=' },
      ],
    } as unknown as MdxArtifactGraph
    let presentation: MdxExecutionPresentation | undefined
    try {
      await mkdir(runtimeDir, { recursive: true })
      await writeFile(join(runtimeDir, 'runtime.js'), 'export const mount = () => true')
      electron.app.getAppPath.mockReturnValue(dir)
      electron.session.fromPartition.mockReturnValue(guest.session)
      electron.WebContentsView.mockImplementation(function () {
        return {
          webContents: guest,
          setBounds() {},
          setVisible(visible: boolean) {
            guest.visible = visible
          },
        }
      })
      guest.stylesheetResult.resolve('load')
      presentation = host.start({
        graph,
        reference: { id: graph.id, generation: 1, epoch: 1, lease: 'lease' },
        focused() {},
        placement: () => ({ bounds: initial, theme: 'light' }),
      })
      await presentation.ready
      const media = `${new URL(guest.url).origin}/publication-media/1/resource/media/3`
      const range = await guest.request(media, 'media', { headers: { range: 'bytes=1-2' } })
      expect(range?.status).toBe(206)
      expect(range?.headers.get('content-range')).toBe('bytes 1-2/5')
      expect(range?.headers.get('content-length')).toBe('2')
      expect(range?.headers.get('accept-ranges')).toBe('bytes')
      expect(Buffer.from(await range!.arrayBuffer())).toEqual(Buffer.from([1, 2]))
      const full = await guest.request(media, 'media')
      expect(full?.status).toBe(200)
      expect(full?.headers.get('content-length')).toBe('5')
      expect(Buffer.from(await full!.arrayBuffer())).toEqual(Buffer.from([0, 1, 2, 3, 4]))
      for (const header of ['bytes=1-2,3-4', 'items=1-2', 'bytes=9-10', 'bytes=-0']) {
        const rejected = await guest.request(media, 'media', { headers: { range: header } })
        expect(rejected?.status).toBe(416)
        expect(rejected?.headers.get('content-range')).toBe('bytes */5')
        expect(rejected?.headers.get('content-length')).toBe('0')
      }
      expect(await guest.request(media, 'image')).toBeNull()
      expect(await guest.request(media, 'media', { webContentsId: 20 })).toBeNull()
      expect(await guest.request(media, 'media', { frame: null })).toBeNull()
      expect(await guest.request(`${media}?forged=1`, 'media')).toBeNull()
      presentation.retire()
      await presentation.closed
      expect(await guest.request(media, 'media')).toBeNull()
    } finally {
      presentation?.retire()
      await host.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
