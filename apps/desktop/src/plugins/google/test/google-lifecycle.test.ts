import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGINS_FILE, PLUGINS_LOCAL_FILE, SETTINGS_LOCAL_FILE } from '@holi/shared'
import { createCapabilityHost } from '../../../main/capabilities/dispatch'
import { createCapabilityRegistry } from '../../../main/capabilities/registry'
import { install } from '../../../main/plugin-host/installed'
import { noCoreServices } from '../../../main/capabilities/services'
import { createPluginHost, type OpenVault } from '../../../main/plugin-host/host'
import type { VaultEvent } from '@holi/shared'
import type { AppCtx, MainPlugin, PluginCtx } from '../../../main/plugin-api'
import { writePluginSettings } from '../../../main/vault/settings'
import { createGoogleAccounts, type GoogleAccountsManager } from '../main/accounts'
import { createClientStore } from '../main/credentials'
import { createGoogleAccountsManager } from '../main/electron'
import { googleMain, SCHEDULED_SEND_TICK_MS } from '../main/index'
import { getGoogleOwner } from '../main/owner'
import { GOOGLE_SCOPES } from '../main/session'
import { GoogleTokenStore } from '../main/token-store'
import { createVaultAccounts } from '../main/vault-accounts'
import { createMailLabelClassifierState } from '../main/mail-label-classifier-state'
import { createMailLabels } from '../main/mail-labels'
import { createMailMarkerStore } from '../main/markers'
import { openGoogleCache } from '../main/cache'
import type { LoopbackServer } from '../main/loopback-flow'
import { testCredentials } from '../../../../test/helpers/credentials'
import { createGoogleStandInFetch } from '../../../../scripts/demo/google'
import { ADA_GOOGLE } from '../../../../scripts/demo/google-fixtures'

vi.mock('../main/electron', () => ({
  createGoogleAccountsManager: vi.fn(),
  onGooglePowerResume: vi.fn(() => () => {}),
  chooseLocalEventFile: vi.fn(async () => null),
  chooseLocalMailFiles: vi.fn(async () => null),
}))

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(`encrypted:${text}`),
  decryptString: (bytes: Buffer) => bytes.toString().replace(/^encrypted:/, ''),
}
const A = 'test/a'
const B = 'test/b'
const STOP_SETTLE_MS = 250
const WINDOW = { from: '2026-11-13T00:00:00Z', to: '2026-11-14T00:00:00Z' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

let dir: string
let stop: (() => Promise<void>) | undefined
let manager: GoogleAccountsManager
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
let listen: ReturnType<typeof vi.fn<() => Promise<LoopbackServer>>>
let consentState: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-google-lifecycle-'))
  fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    const token = new Headers(init?.headers).get('Authorization') ?? ''
    const identity = token.endsWith('three') ? 'three' : token.endsWith('two') ? 'two' : 'one'
    if (url.includes('/token')) {
      const sub = new URLSearchParams(String(init?.body)).get('refresh_token')?.endsWith('two')
        ? 'two'
        : 'one'
      return Response.json({ access_token: `access-${sub}`, expires_in: 3600 })
    }
    if (url.includes('/revoke')) return Response.json({})
    if (url.includes('/calendarList'))
      return Response.json({ items: [{ id: 'primary', summary: identity, accessRole: 'owner' }] })
    if (url.includes('/calendars/'))
      return Response.json({
        items: [
          {
            id: identity,
            summary: identity,
            start: { dateTime: '2026-11-13T09:00:00Z' },
            end: { dateTime: '2026-11-13T10:00:00Z' },
          },
        ],
      })
    if (url.includes('/gmail/v1/users/me/drafts')) return Response.json({ id: `draft-${identity}` })
    if (url.includes('/gmail/v1/users/me/settings/sendAs'))
      return Response.json({
        sendAs: [{ sendAsEmail: `${identity}@example.test`, isPrimary: true }],
      })
    if (url.includes('/connections')) return Response.json({ connections: [] })
    throw new Error(`unexpected synthetic Google request: ${url}`)
  })
  vi.stubGlobal('fetch', fetcher)
  consentState = ''
  listen = vi.fn(async () => ({
    port: 1,
    waitForRedirect: () => new Promise(() => {}),
    close: vi.fn(),
  }))
  const store = new GoogleTokenStore(join(dir, 'auth.enc'), storage)
  await store.write(
    Object.fromEntries(
      ['one', 'two'].map((sub) => [
        sub,
        {
          sub,
          email: `${sub}@example.test`,
          refreshToken: sub === 'one' ? 'access-one-refresh' : 'refresh-two',
          accessToken: `access-${sub}`,
          expiresAt: 0,
          scopes: [...GOOGLE_SCOPES],
        },
      ]),
    ),
  )
  const vaults = createVaultAccounts(join(dir, 'links.json'))
  await vaults.link(A, 'one')
  await vaults.link(B, 'two')
  manager = await createGoogleAccounts({
    store,
    vaults,
    clients: createClientStore(join(dir, 'client.enc'), storage),
    listen,
    openBrowser: async (url) => {
      consentState = new URL(url).searchParams.get('state') ?? ''
    },
    fetch: fetcher,
  })
  vi.mocked(createGoogleAccountsManager).mockReset().mockResolvedValue(manager)
})

afterEach(async () => {
  await stop?.()
  stop = undefined
  for (const remote of [A, B])
    for (const account of manager.list(remote)) await manager.removeAccount(remote, account.sub)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  install([])
  await rm(dir, { recursive: true, force: true })
})

async function rig(activation?: AbortSignal, background = false) {
  const roots: Record<string, string> = { [A]: join(dir, 'a'), [B]: join(dir, 'b') }
  await Promise.all(Object.values(roots).map((root) => mkdir(root)))
  const contexts = new Map<string, PluginCtx>()
  const activity = vi.fn()
  const google: MainPlugin = {
    ...googleMain,
    async activate(ctx) {
      contexts.set(ctx.remote, ctx)
      return googleMain.activate!(
        activation === undefined
          ? ctx
          : { ...ctx, activationSignal: AbortSignal.any([ctx.activationSignal, activation]) },
      )
    },
  }
  install([{ info: { id: 'agent', label: 'Agent', default: true, builtIn: true } }, google])
  const registry = createCapabilityRegistry()
  const host = createPluginHost({
    plugins: [google],
    background: background
      ? {
          registered: async () => Object.entries(roots).map(([remote, root]) => ({ remote, root })),
          scan: async () => {
            throw new Error('unexpected scan')
          },
          open() {},
          viewerLogin: () => null,
          notify() {},
        }
      : undefined,
    registry,
    userData: dir,
    credentials: testCredentials,
    coreSeeds: [],
    active: () => null,
    rootFor: async (remote) => roots[remote] ?? null,
    events: { send: () => {}, listen: () => () => {}, liveRemote: () => null },
    openAppDoor: () => {
      throw new Error('no app door in this fixture')
    },
    route: () => () => {},
    binDir: () => '/unused',
    unaskedBinDir: async () => '/unused',
    githubToken: () => null,
    frameOrigin: () => () => {},
    notify: () => false,
    focused: () => false,
    activity,
  })
  const capabilities = createCapabilityHost({
    registry,
    rootFor: async (remote) => roots[remote] ?? null,
    get: (_remote) => null,
    core: noCoreServices,
    pluginEnabled: async (plugin, root) => (await host.serving(root)).has(plugin),
    claims: (root) => host.scanClaimsFor(root),
  })
  const vault = (remote: string): OpenVault => ({
    remote,
    root: roots[remote]!,
    pause: () => {},
    resume: () => {},
    syncUnderHold: async () => null,
    drainSync: async () => {},
    commitNow: async () => null,
    repo: { head: async () => 'fixture' },
  })
  const enter = (remote: string) => host.reconcile(vault(remote), 'open')
  stop = () => host.stopAll()
  const call = async (remote: string, name: string, params: unknown = {}) =>
    (await capabilities.dispatch({ remote, name: `google.${name}`, params, door: 'ui' })).value
  return { host, enter, call, contexts, roots, activity }
}

describe('production Google attachments in two explicit vault lifetimes', () => {
  it('does not connect or discover Google resources on default activation', async () => {
    manager = await createGoogleAccounts({
      store: new GoogleTokenStore(join(dir, 'fresh.enc'), storage),
      vaults: createVaultAccounts(join(dir, 'fresh.json')),
      clients: createClientStore(join(dir, 'fresh-client.enc'), storage),
      listen,
      fetch: fetcher,
      openBrowser: async () => {
        throw new Error('unexpected consent')
      },
    })
    vi.mocked(createGoogleAccountsManager).mockResolvedValue(manager)
    const r = await rig()

    await r.enter(A)

    expect(await r.call(A, 'status')).toMatchObject({ account: null })
    expect(listen).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('preserves a connection-keyed cold cache across first activation', async () => {
    const r = await rig()
    const sub = manager.list(A)[0]!.sub
    const cache = openGoogleCache(join(dir, `google-cache-${sub}.db`))
    cache.ensureShape()
    cache.writeAgenda(
      `${new Date(WINDOW.from).toISOString()}|${new Date(WINDOW.to).toISOString()}|`,
      [
        {
          id: 'cached-before-activation',
          title: 'Cached event',
          start: WINDOW.from,
          end: WINDOW.to,
          allDay: false,
          htmlLink: '',
          calendarId: 'primary',
          calendarName: 'Calendar',
          mine: true,
          color: null,
          myResponse: null,
          kind: 'default',
          busy: true,
          description: null,
          attendeeCount: 0,
          organizer: null,
          organizerEmail: null,
          conferenceUrl: null,
          recurring: false,
        },
      ],
    )
    cache.close()

    await r.enter(A)

    expect(await r.call(A, 'agendaCached', WINDOW)).toEqual([
      expect.objectContaining({ id: 'cached-before-activation', title: 'Cached event' }),
    ])
  })

  it('uses the Google stand-in through the host for real provider operations', async () => {
    const r = await rig()
    const standIn = createGoogleStandInFetch([
      { ...ADA_GOOGLE, sub: 'one', accessToken: 'access-one' },
    ])
    fetcher.mockImplementation((input, init) => {
      const target = new URL(String(input))
      target.pathname = '/' + target.hostname + target.pathname
      return standIn(new Request(target, init))
    })
    await r.enter(A)
    const context = r.contexts.get(A)!
    const connection = manager.list(A)[0]!.sub
    await vi.waitFor(async () => expect(await context.contactProviders()).toHaveLength(1))
    const contacts = await context.executeProvider('contacts', 'google', connection, 'contacts', {
      addressBookId: 'contacts',
    })
    expect(contacts).toMatchObject({
      ok: true,
      value: {
        items: expect.arrayContaining([
          expect.objectContaining({ name: ADA_GOOGLE.contacts[0]!.name }),
        ]),
      },
    })
    const page = await context.executeProvider('mail', 'google', connection, 'threads', {
      limit: 1,
    })
    if (!page.ok || !page.value.nextCursor) throw new Error(JSON.stringify(page))
    const next = await context.executeProvider('mail', 'google', connection, 'threads', {
      limit: 1,
      cursor: page.value.nextCursor,
    })
    expect(next).toMatchObject({
      ok: true,
      value: { items: [{ id: expect.not.stringMatching('^' + page.value.items[0]!.id + '$') }] },
    })
    const saved = await context.executeProvider('mail', 'google', connection, 'createDraft', {
      draft: {
        to: [{ address: 'recipient@example.test' }],
        cc: [],
        bcc: [],
        subject: 'Integration',
        bodyText: 'Example',
        attachments: [],
      },
    })
    if (!saved.ok) throw new Error(saved.error.message)
    expect(
      await context.executeProvider('mail', 'google', connection, 'send', {
        draftId: saved.value.id,
      }),
    ).toMatchObject({ ok: true })
    const created = await context.executeProvider('calendar', 'google', connection, 'createEvent', {
      calendarId: 'primary',
      event: {
        title: 'Before',
        time: { kind: 'all-day', startDate: '2026-11-13', endDate: '2026-11-14' },
        attendees: [],
      },
    })
    if (!created.ok) throw new Error(created.error.message)
    expect(
      await context.executeProvider('calendar', 'google', connection, 'updateEvent', {
        calendarId: 'primary',
        eventId: created.value.id,
        event: { title: 'After' },
      }),
    ).toMatchObject({ ok: true, value: { title: 'After' } })
  })
  it('retains the expired connection bindings when Google restarts', async () => {
    const r = await rig()
    const connection = manager.list(A)[0]!.sub
    const grant = deferred<void>()
    const standIn = createGoogleStandInFetch([])
    fetcher.mockImplementation(async (input, init) => {
      const target = new URL(String(input))
      target.pathname = '/' + target.hostname + target.pathname
      if (target.pathname.endsWith('/token')) await grant.promise
      return standIn(target, init)
    })
    const opening = r.enter(A)
    await vi.waitFor(async () =>
      expect(await r.contexts.get(A)?.providerBindings()).toHaveLength(3),
    )
    const ctx = r.contexts.get(A)!
    const bindings = await ctx.providerBindings()
    const pending = ctx.executeProvider('contacts', 'google', connection, 'contacts', {
      addressBookId: 'contacts',
    })
    grant.resolve()
    await opening
    expect((await pending).ok).toBe(false)
    await vi.waitFor(async () =>
      expect(await ctx.providerAccounts()).toContainEqual({
        account: connection,
        connected: false,
      }),
    )
    await r.host.stopAll()
    await r.enter(A)
    expect(await r.contexts.get(A)!.providerBindings()).toEqual(bindings)
  })
  it('waits for a dispatched provider send when stopping Google', async () => {
    const r = await rig()
    await r.enter(A)
    const ctx = r.contexts.get(A)!
    await vi.waitFor(async () => expect(await ctx.mailProviders()).toHaveLength(1))
    const started = deferred<void>()
    const release = deferred<void>()
    const original = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/drafts/send')) {
        started.resolve()
        await release.promise
        return Response.json({ id: 'msg' })
      }
      return original(input, init)
    })
    const send = ctx.executeProvider('mail', 'google', manager.list(A)[0]!.sub, 'send', {
      draftId: 'd1',
    })
    await started.promise
    const stopped = vi.fn()
    const closing = r.host.stopAll().then(stopped)
    await new Promise((resolve) => setTimeout(resolve, STOP_SETTLE_MS))
    release.resolve()
    expect(stopped).not.toHaveBeenCalled()
    await Promise.all([closing, send])
  })
  it('does not start Google clients or refresh tokens when Google is disabled', async () => {
    const r = await rig(undefined, true)
    for (const root of Object.values(r.roots)) {
      const file = join(root, PLUGINS_LOCAL_FILE)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, 'plugins:\n  google: false\n')
    }
    await r.host.syncBackground()
    await r.enter(A)
    expect(createGoogleAccountsManager).not.toHaveBeenCalled()
    expect(r.contexts.has(A)).toBe(false)
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/token'))).toBe(false)
  })
  it('restores pending mail and calendar interests only in the default-enabled vault', async () => {
    const r = await rig(undefined, true)
    const shared = join(r.roots[B]!, PLUGINS_FILE)
    const local = join(r.roots[B]!, PLUGINS_LOCAL_FILE)
    await mkdir(dirname(local), { recursive: true })
    const enable = 'plugins:\n  google: true\n'
    const disable = 'plugins:\n  google: false\n'
    await writeFile(shared, enable)
    await writeFile(local, disable)
    const connectionId = manager.list(A)[0]!.sub
    const pending = {
      id: 'future',
      connectionId,
      draftId: 'future',
      fingerprint: 'pending',
      timeZone: 'UTC',
      subject: 'Later',
      createdAt: Date.now(),
      sendAt: Date.now() + 3600000,
      origin: 'ui',
      state: 'scheduled',
      to: ['ada@example.test'],
      cc: [],
      bcc: [],
    }
    const interrupted = {
      ...pending,
      id: 'interrupted',
      draftId: 'interrupted',
      state: 'sending',
      sendAt: Date.now() - 1000,
      claimedAt: Date.now() - 1000,
    }
    const disabled = { ...interrupted, connectionId: manager.list(B)[0]!.sub }
    await writeFile(
      join(dir, 'google-scheduled-sends.json'),
      JSON.stringify({ version: 1, vaults: { [A]: [pending, interrupted], [B]: [disabled] } }),
    )
    await r.host.syncBackground()
    await r.enter(B)
    await r.enter(A)
    const agenda = await r.call(A, 'agenda', WINDOW)
    const { scheduledSends } = await getGoogleOwner(dir, testCredentials)
    const restored = await scheduledSends.list(A)
    expect(restored).toEqual(
      expect.arrayContaining([
        pending,
        expect.objectContaining({ id: 'interrupted', state: 'held', hold: 'unconfirmed' }),
      ]),
    )
    await r.host.stopAll()
    await r.enter(A)
    expect(await r.call(A, 'agendaCached', WINDOW)).toEqual(agenda)
    const events = r.contexts.get(A)!.events
    const upcoming: VaultEvent[] = []
    events.on((event) => {
      if (event.type === 'upcoming') upcoming.push(event)
    })
    events.emit({ type: 'interest', interest: { task: false, calendar: [connectionId], mail: [] } })
    await vi.waitFor(() =>
      expect(upcoming).toContainEqual(
        expect.objectContaining({
          account: connectionId,
          moments: [expect.objectContaining({ id: 'one' })],
        }),
      ),
    )
    expect(await scheduledSends.list(A)).toEqual(restored)
    expect(await scheduledSends.list(B)).toEqual([disabled])
    expect(r.contexts.has(B)).toBe(false)
    expect(
      fetcher.mock.calls.some(
        ([url, init]) =>
          String(url).includes('/drafts/send') || String(init?.body).includes('refresh-two'),
      ),
    ).toBe(false)
    expect(await readFile(shared, 'utf8')).toBe(enable)
    expect(await readFile(local, 'utf8')).toBe(disable)
    expect(existsSync(join(r.roots[A]!, PLUGINS_LOCAL_FILE))).toBe(false)
  })
  it('registers contacts through the host and maps People results', async () => {
    const r = await rig()
    await r.enter(A)
    const context = r.contexts.get(A)!
    const services = await vi.waitFor(async () => {
      const registered = await context.contactProviders()
      expect(registered).toHaveLength(1)
      return registered
    })
    const connectionId = manager.list(A)[0]!.sub
    expect(services).toEqual([
      expect.objectContaining({ kind: 'contacts', provider: 'google', account: connectionId }),
    ])
    expect(await context.mailProviders()).toContainEqual(
      expect.objectContaining({ kind: 'mail', provider: 'google', account: connectionId }),
    )
    expect(await context.calendarProviders()).toContainEqual(
      expect.objectContaining({ kind: 'calendar', provider: 'google', account: connectionId }),
    )
    const refreshesBeforeOperation = fetcher.mock.calls.filter(([url]) =>
      String(url).includes('/token'),
    ).length

    const result = await context.executeProvider('contacts', 'google', connectionId, 'contacts', {
      addressBookId: 'contacts',
    })
    expect(result).toEqual({ ok: true, value: { items: [], nextCursor: null } })
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/token'))).toHaveLength(
      refreshesBeforeOperation,
    )
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('people.googleapis.com'))).toBe(
      true,
    )
  })
  it('keeps Calendar available when a newer schedule refuses to load', async () => {
    const r = await rig()
    await writeFile(join(dir, 'google-scheduled-sends.json'), '{"version":2}')
    await r.enter(A)
    expect(r.host.failures(A)).toEqual({})
    expect(await r.call(A, 'agenda', WINDOW)).toEqual([expect.objectContaining({ title: 'one' })])
    await expect(r.call(A, 'scheduled')).rejects.toMatchObject({ code: 'UNAVAILABLE' })
  })

  it('keeps connection caches separate and B usable after A stops and restarts', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    expect(r.host.failures(A)).toEqual({})
    expect(r.host.failures(B)).toEqual({})
    const [agenda, other] = await Promise.all([
      r.call(A, 'agenda', WINDOW),
      r.call(B, 'agenda', WINDOW),
    ])
    expect(agenda).toEqual([expect.objectContaining({ title: 'one' })])
    expect(other).toEqual([expect.objectContaining({ title: 'two' })])
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/token'))).toHaveLength(2)
    expect(await r.call(B, 'agendaCached', WINDOW)).toEqual(other)
    const cacheA = join(dir, `google-cache-${manager.list(A)[0]!.sub}.db`)
    expect(existsSync(cacheA)).toBe(true)
    expect(existsSync(join(dir, `google-cache-${manager.list(B)[0]!.sub}.db`))).toBe(true)
    await r.call(A, 'useAccount', { sub: manager.list(A)[0]!.sub })
    expect(await r.call(B, 'agendaCached', WINDOW)).toEqual(other)
    await r.host.stop(A)
    await r.host.stop(A)
    expect(await r.call(B, 'agendaCached', WINDOW)).toEqual(other)
    await r.enter(A)
    expect(await r.call(A, 'agendaCached', WINDOW)).toEqual(agenda)
  })

  it('labels no mail on a broken settings file, and starts once it reads', async () => {
    const r = await rig()
    const labels = createMailLabels(dir)
    const { sub } = manager.list(A)[0]!
    const { revision } = await labels.preferences(sub)
    await labels.setPreferences(
      sub,
      { automatic: true, boardSync: false, enabled: ['reply-needed'] },
      revision,
    )
    const file = join(r.roots[A]!, SETTINGS_LOCAL_FILE)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'agentProvider: codex\n- half a line: [\n')
    const google = fetcher.getMockImplementation()!
    let historyId = '10'
    const cursor = async () => (await createMailLabelClassifierState(dir).read(sub)).historyId
    fetcher.mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/profile')) return google(input, init)
      return Response.json({ historyId })
    })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await r.enter(A)
    await vi.waitFor(() =>
      expect(r.activity).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' })),
    )
    expect(await cursor()).toBeUndefined()
    historyId = '20'
    await writeFile(file, 'agentProvider: codex\n')
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(async () => expect(await cursor()).toBe('20'))
  })

  it('checks scheduled sends at activation and each interval until the vault stops', async () => {
    const r = await rig()
    const owner = await getGoogleOwner(dir, testCredentials)
    const runDue = vi.spyOn(owner.scheduledSends, 'runDue')
    const checks = () => runDue.mock.calls.filter(([remote]) => remote === A).length
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await r.enter(A)
    expect(checks()).toBe(1)
    await vi.advanceTimersByTimeAsync(SCHEDULED_SEND_TICK_MS - 1)
    expect(checks()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(checks()).toBe(2)
    await r.host.stop(A)
    await vi.advanceTimersByTimeAsync(SCHEDULED_SEND_TICK_MS)
    expect(checks()).toBe(2)
  })

  it('logs a scheduled send check that fails and checks again at the next interval', async () => {
    const r = await rig()
    const owner = await getGoogleOwner(dir, testCredentials)
    const failure = new Error('the scheduled sends cannot be read')
    const runDue = vi.spyOn(owner.scheduledSends, 'runDue').mockRejectedValueOnce(failure)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      await r.enter(A)
      expect(runDue).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls.flat().some((said) => String(said).includes(failure.message))).toBe(
        true,
      )
      await vi.advanceTimersByTimeAsync(SCHEDULED_SEND_TICK_MS)
      expect(runDue).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })

  it('stops checking scheduled sends when its activation is aborted before it is disposed', async () => {
    const activation = new AbortController()
    const r = await rig(activation.signal)
    const owner = await getGoogleOwner(dir, testCredentials)
    const runDue = vi.spyOn(owner.scheduledSends, 'runDue')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await r.enter(A)
    expect(runDue).toHaveBeenCalledTimes(1)
    activation.abort()
    await vi.advanceTimersByTimeAsync(SCHEDULED_SEND_TICK_MS)
    expect(runDue).toHaveBeenCalledTimes(1)
  })

  it('tells a running scheduled send check to stop and waits for it before a vault has stopped', async () => {
    const r = await rig()
    const owner = await getGoogleOwner(dir, testCredentials)
    const sweep = deferred<void>()
    const runDue = vi.spyOn(owner.scheduledSends, 'runDue').mockReturnValue(sweep.promise)
    await r.enter(A)
    let stopped = false
    const stopping = r.host.stop(A).then(() => {
      stopped = true
    })
    try {
      await Promise.race([stopping, new Promise((resolve) => setTimeout(resolve, STOP_SETTLE_MS))])
      expect(stopped).toBe(false)
      expect(runDue.mock.calls[0]?.[1]?.aborted).toBe(true)
    } finally {
      sweep.resolve()
    }
    await stopping
    expect(stopped).toBe(true)
  })

  it('checks the next pending send again on each quit, even with another vault open', async () => {
    const r = await rig()
    const answer = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      const id = new URL(String(input)).pathname.split('/drafts/')[1]
      if (!id) return answer(input, init)
      return Response.json({
        id,
        message: {
          id: 'm-' + id,
          payload: { headers: [{ name: 'To', value: 'ada@syv.ai' }] },
        },
      })
    })
    await r.enter(A)
    await r.enter(B)
    expect(await r.host.quitQuestions()).toEqual([])
    const { scheduledSends } = await getGoogleOwner(dir, testCredentials)
    const schedule = (draftId: string, sendAt: number) =>
      scheduledSends.schedule(A, {
        connectionId: manager.list(A)[0]!.sub,
        draftId,
        origin: 'ui',
        sendAt,
      })
    const later = await schedule('r1', Date.now() + 7_200_000)
    const first = await schedule('r2', Date.now() + 3_600_000)
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    const questions = await r.host.quitQuestions()
    expect(questions).toHaveLength(1)
    expect(questions[0]?.message).toContain('2')
    expect(questions[0]?.detail).toContain(date.format(first.sendAt))
    expect(JSON.stringify(questions)).not.toContain('ada@syv.ai')
    await scheduledSends.cancel(A, first.id, 'agent')
    expect((await r.host.quitQuestions())[0]?.detail).toContain(date.format(later.sendAt))
    await scheduledSends.cancel(A, later.id, 'person')
    expect(await r.host.quitQuestions()).toEqual([])
  })

  it('stops a vault while the draft of a scheduled send is being read', async () => {
    const r = await rig()
    const answered = fetcher.getMockImplementation()!
    let draftSignal: AbortSignal | null | undefined
    let due = false
    const reading = deferred<void>()
    fetcher.mockImplementation(async (input, init) => {
      if (!String(input).includes('/drafts/r1')) return answered(input, init)
      if (!due)
        return Response.json({
          id: 'r1',
          message: {
            id: 'm-1',
            payload: { headers: [{ name: 'To', value: 'ada@syv.ai' }] },
          },
        })
      draftSignal = init?.signal
      reading.resolve()
      return new Promise<Response>(() => {})
    })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    await r.enter(A)
    const { scheduledSends } = await getGoogleOwner(dir, testCredentials)
    const entry = await scheduledSends.schedule(A, {
      connectionId: manager.list(A)[0]!.sub,
      draftId: 'r1',
      origin: 'ui',
      sendAt: Date.now() + SCHEDULED_SEND_TICK_MS / 2,
    })
    due = true
    await vi.advanceTimersByTimeAsync(SCHEDULED_SEND_TICK_MS)
    await reading.promise

    await r.host.stop(A)
    expect(draftSignal?.aborted).toBe(true)
    expect(await scheduledSends.list(A)).toEqual([entry])
  })

  function neverAnswers(unanswered: (url: string) => boolean) {
    const answered = fetcher.getMockImplementation()!
    const signals = new Map<string, AbortSignal | null | undefined>()
    fetcher.mockImplementation((input, init) => {
      const url = String(input)
      if (!unanswered(url)) return answered(input, init)
      signals.set(new URL(url).pathname.split('/').at(-1)!, init?.signal)
      return new Promise<Response>(() => {})
    })
    return {
      signals,
      answerAgain: () => {
        fetcher.mockImplementation(async (input, init) => {
          const url = String(input)
          if (url.includes('/labels/INBOX')) return Response.json({ threadsUnread: 4 })
          if (url.includes('/profile')) return Response.json({ historyId: '10' })
          return answered(input, init)
        })
      },
    }
  }

  it.each([
    ['a token', (url: string) => url.includes('/token'), ['token']],
    [
      'a read',
      (url: string) => !url.includes('/token') && !url.includes('/revoke'),
      ['INBOX', 'calendarList', 'profile'],
    ],
  ])('stops a vault whose polls wait for %s', async (_name, unanswered, waited) => {
    const google = neverAnswers(unanswered)
    const r = await rig()
    const { mailLabels } = await getGoogleOwner(dir, testCredentials)
    const { sub } = manager.list(A)[0]!
    await mailLabels.setPreferences(
      sub,
      { enabled: ['reply-needed'], automatic: true, boardSync: false },
      0,
    )
    const heard: VaultEvent[] = []
    const watch = () => {
      const { events } = r.contexts.get(A)!
      events.on((event) => {
        if (event.type === 'upcoming') heard.push(event)
      })
      events.emit({
        type: 'interest',
        interest: { task: false, calendar: [sub], mail: [{ account: sub, query: 'in:inbox' }] },
      })
    }
    await r.enter(A)
    watch()
    const requests = waited.includes('profile') ? 5 : 1
    await vi.waitFor(() => {
      expect([...google.signals.keys()].sort()).toEqual(waited)
      expect(fetcher.mock.calls.filter(([url]) => unanswered(String(url)))).toHaveLength(requests)
    })

    await r.host.stop(A)
    expect(r.activity).not.toHaveBeenCalled()
    expect(heard).toEqual([])
    const shared = waited.includes('token')
    expect([...google.signals.values()].every((signal) => signal?.aborted === !shared)).toBe(true)

    if (shared) return
    google.answerAgain()
    await r.enter(A)
    watch()
    await vi.waitFor(async () => {
      expect(await r.call(A, 'mailAttention')).toMatchObject({ status: 'fresh', unreadThreads: 4 })
      expect(heard).toContainEqual(expect.objectContaining({ type: 'upcoming', account: sub }))
    })
  })

  it('stops the calendar reminders while they read the agenda', async () => {
    const google = neverAnswers((url) => url.includes('/calendarList'))
    const r = await rig()
    const notify = vi.fn(() => true)
    const close = await googleMain.background!.start({
      userData: dir,
      credentials: testCredentials,
      vaults: async () => [{ remote: A, root: r.roots[A]! }],
      notify,
      navigate: () => {},
    } as unknown as AppCtx)
    await vi.waitFor(() => expect(google.signals.size).toBe(1))

    await close()
    expect(google.signals.get('calendarList')?.aborted).toBe(true)
    expect(notify).not.toHaveBeenCalled()
  })

  it('takes back a Send now that has not left when its vault stops, and waits for one that has', async () => {
    const answered = fetcher.getMockImplementation()!
    const draft = {
      id: 'r1',
      message: { id: 'm-1', payload: { headers: [{ name: 'To', value: 'ada@syv.ai' }] } },
    }
    let reads = 0
    const reading = deferred<void>()
    const left = deferred<AbortSignal | null | undefined>()
    const answer = deferred<Response>()
    fetcher.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/drafts/send')) {
        left.resolve(init?.signal)
        return answer.promise
      }
      if (!url.includes('/drafts/r1')) return answered(input, init)
      reads += 1
      if (reads !== 2) return Response.json(draft)
      reading.resolve()
      return new Promise<Response>(() => {})
    })
    const r = await rig()
    await r.enter(A)
    const { scheduledSends } = await getGoogleOwner(dir, testCredentials)
    const entry = await scheduledSends.schedule(A, {
      connectionId: manager.list(A)[0]!.sub,
      draftId: 'r1',
      origin: 'ui',
      sendAt: Date.now() + 3_600_000,
    })

    const undispatched = r.call(A, 'sendScheduledNow', { id: entry.id })
    await reading.promise
    await r.host.stop(A)
    expect(await undispatched).toEqual({ outcome: 'stopped' })
    expect(await scheduledSends.list(A)).toEqual([entry])

    await Promise.all([r.enter(A), r.enter(B)])
    const dispatched = r.call(A, 'sendScheduledNow', { id: entry.id }).catch(() => null)
    const signal = await left.promise
    let stopped = false
    const stopping = r.host.stop(A).then(() => {
      stopped = true
    })
    await r.host.stop(B)
    expect(stopped).toBe(false)
    expect(signal?.aborted).toBe(false)
    answer.resolve(Response.json({ id: 'm-1' }))
    await stopping
    await dispatched
    expect(await scheduledSends.list(A)).toEqual([])
  })

  it('preserves unlinked markers and purges only an owned connection', async () => {
    const subA = manager.list(A)[0]!.sub
    const subB = manager.list(B)[0]!.sub
    const one = createMailMarkerStore(dir, subA)
    const two = createMailMarkerStore(dir, subB)
    await one.set('thread-1', 'red-star')
    await one.setPreferences({ enabledOrder: ['red-star', 'blue-question'] })
    await two.set('thread-1', 'blue-question')
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])

    await r.call(A, 'disconnectVault')
    await expect(manager.removeAccount(A, subA)).rejects.toThrow()
    expect(await one.read(['thread-1'])).toEqual({ 'thread-1': 'red-star' })
    expect(await one.preferences()).toEqual({ enabledOrder: ['red-star', 'blue-question'] })
    expect(await r.call(B, 'agenda', WINDOW)).toEqual([expect.objectContaining({ title: 'two' })])

    const ctx = r.contexts.get(B)!
    expect(await ctx.providerAccounts()).toContainEqual({ account: subB, connected: true })
    await manager.removeAccount(B, subB)
    expect(await ctx.providerAccounts()).toEqual([{ account: subA, connected: true }])
    expect(await createMailMarkerStore(dir, subB).read(['thread-1'])).toEqual({ 'thread-1': null })
    expect(await createMailMarkerStore(dir, subB).preferences()).toEqual({
      enabledOrder: ['yellow-star'],
    })
    expect(await one.read(['thread-1'])).toEqual({ 'thread-1': 'red-star' })
    expect(await manager.sessionFor(B)).toBeNull()
  })

  it('isolates accounts and vault calendar settings', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    expect(await r.call(A, 'agenda', WINDOW)).toEqual([expect.objectContaining({ title: 'one' })])
    expect(await r.call(B, 'agenda', WINDOW)).toEqual([expect.objectContaining({ title: 'two' })])
    await writePluginSettings(r.roots[A]!, 'google', { calendars: { primary: false } })
    expect(await r.call(A, 'agenda', WINDOW)).toEqual([])
    expect(await r.call(B, 'agenda', WINDOW)).toEqual([expect.objectContaining({ title: 'two' })])
  })

  it('stopping A never cancels the active consent owned by B', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    await r.call(A, 'connect')
    const first = await listen.mock.results[0]!.value
    await r.call(B, 'connect')
    const second = await listen.mock.results[1]!.value
    expect(first.close).toHaveBeenCalled()
    await r.host.stop(A)
    expect(second.close).not.toHaveBeenCalled()
    await r.call(B, 'cancelConnect')
    expect(second.close).toHaveBeenCalledTimes(1)
  })

  it('cancels consent creation from a stopped activation without cancelling B', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    const gate = deferred<LoopbackServer>()
    listen.mockImplementationOnce(() => gate.promise)
    const pending = r.call(A, 'connect')
    const rejected = expect(pending).rejects.toThrow()
    await vi.waitFor(() => expect(listen).toHaveBeenCalledTimes(1))
    await r.host.stop(A)
    await r.call(B, 'connect')
    const second = await listen.mock.results[1]!.value
    const close = vi.fn()
    gate.resolve({ port: 1, waitForRedirect: () => new Promise(() => {}), close })
    await rejected
    expect(close).toHaveBeenCalled()
    expect(second.close).not.toHaveBeenCalled()
  })

  it('keeps B reads and polling alive when A stops, with events scoped to each account', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const eventsA: unknown[] = []
    const eventsB: unknown[] = []
    const ctxA = r.contexts.get(A)!
    const ctxB = r.contexts.get(B)!
    ctxA.events.on((event) => {
      if (event.type === 'upcoming') eventsA.push(event)
    })
    ctxB.events.on((event) => {
      if (event.type === 'upcoming') eventsB.push(event)
    })
    const interestFor = (remote: string) => ({
      type: 'interest' as const,
      interest: { task: false, calendar: [manager.list(remote)[0]!.sub], mail: [] },
    })
    ctxA.events.emit(interestFor(A))
    ctxB.events.emit(interestFor(B))
    await vi.waitFor(() => expect(eventsA).toHaveLength(1))
    await vi.waitFor(() => expect(eventsB).toHaveLength(1))
    expect(eventsA[0]).toMatchObject({ moments: [expect.objectContaining({ id: 'one' })] })
    expect(eventsB[0]).toMatchObject({ moments: [expect.objectContaining({ id: 'two' })] })
    const original = fetcher.getMockImplementation()!
    const gate = deferred<Response>()
    const started = deferred<void>()
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).includes('/calendars/')) {
        started.resolve()
        return gate.promise
      }
      return original(url, init)
    })
    const reading = r.call(B, 'agenda', WINDOW)
    await started.promise
    await r.host.stop(A)
    const countA = eventsA.length
    gate.resolve(Response.json({ items: [] }))
    await expect(reading).resolves.toEqual([])
    fetcher.mockImplementation(original)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await vi.waitFor(() => expect(eventsB).toHaveLength(2))
    expect(eventsA).toHaveLength(countA)
    expect(await r.call(B, 'status')).toMatchObject({ account: { email: 'two@example.test' } })
  })

  it('never returns agenda rows for a stale account, from a live fetch or from cache', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    const oldSub = (await manager.sessionFor(B))!.accountSub!
    const oldBinding = (await manager.bindingFor(B, oldSub))!
    expect(oldBinding.isCurrent()).toBe(true)
    const oldWindow = { ...WINDOW, expectedAccountSub: oldSub }
    const oldAgenda = await r.call(B, 'agenda', oldWindow)
    expect(oldAgenda).toEqual([expect.objectContaining({ title: 'two' })])
    await expect(r.call(B, 'agendaCached', oldWindow)).resolves.toEqual(oldAgenda)

    const original = fetcher.getMockImplementation()!
    const gate = deferred<void>()
    const started = deferred<void>()
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).includes('/calendars/')) {
        started.resolve()
        await gate.promise
      }
      return original(url, init)
    })
    const pending = expect(r.call(B, 'agenda', oldWindow)).rejects.toThrow(
      /no longer connected|account changed/,
    )
    await started.promise
    try {
      listen.mockImplementationOnce(async () => ({
        port: 1,
        waitForRedirect: async () => ({ code: 'replacement', state: consentState }),
        close: vi.fn(),
      }))
      const originalFetch = fetcher.getMockImplementation()!
      fetcher.mockImplementation(async (url, init) => {
        if (String(url).includes('/token')) {
          return Response.json({
            access_token: 'access-three',
            refresh_token: 'refresh-three',
            expires_in: 3600,
            scope: GOOGLE_SCOPES.join(' '),
            id_token: `header.${Buffer.from(
              JSON.stringify({ sub: 'three', email: 'three@example.test' }),
            ).toString('base64url')}.signature`,
          })
        }
        return originalFetch(url, init)
      })
      const replacement = await manager.connect(B)
      await replacement.wait()
      const owned = manager.list(B)
      expect(owned).toHaveLength(2)
      expect(owned).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sub: oldSub, email: 'two@example.test' }),
          expect.objectContaining({ email: 'three@example.test' }),
        ]),
      )
      expect((await manager.overview(B)).defaultSub).toBe(oldSub)
      const newSub = owned.find((account) => account.email === 'three@example.test')!.sub
      await manager.link(B, newSub)
      expect((await manager.overview(B)).defaultSub).toBe(newSub)
      expect(oldBinding.isCurrent()).toBe(true)
      await manager.unlinkVault(B, oldSub)
      expect(oldBinding.isCurrent()).toBe(false)
    } finally {
      gate.resolve()
      fetcher.mockImplementation(original)
    }
    await pending
    const newWindow = { ...WINDOW, expectedAccountSub: (await manager.sessionFor(B))!.accountSub! }
    expect(newWindow.expectedAccountSub).not.toBe(oldSub)
    const newAgenda = await r.call(B, 'agenda', newWindow)
    expect(newAgenda).toEqual([expect.objectContaining({ title: 'three' })])
    await expect(r.call(B, 'agendaCached', oldWindow)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(r.call(B, 'agendaCached', newWindow)).resolves.toEqual(newAgenda)
    expect(await r.call(A, 'status')).toMatchObject({ account: { email: 'one@example.test' } })
  })

  it('routes a captured draft to its owning connection and refuses it after unlink', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    const oldSub = (await manager.sessionFor(B))!.accountSub!
    const payload = {
      expectedAccountSub: oldSub,
      mail: {
        from: 'two@example.test',
        to: ['recipient@example.test'],
        subject: 'Captured',
        body: 'Draft body',
      },
    }

    listen.mockImplementationOnce(async () => ({
      port: 1,
      waitForRedirect: async () => ({ code: 'replacement', state: consentState }),
      close: vi.fn(),
    }))
    const originalFetch = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).includes('/token'))
        return Response.json({
          access_token: 'access-three',
          refresh_token: 'refresh-three',
          expires_in: 3600,
          scope: GOOGLE_SCOPES.join(' '),
          id_token: `header.${Buffer.from(
            JSON.stringify({ sub: 'three', email: 'three@example.test' }),
          ).toString('base64url')}.signature`,
        })
      return originalFetch(url, init)
    })
    const replacement = await manager.connect(B)
    await replacement.wait()
    fetcher.mockImplementation(originalFetch)
    const newSub = manager.list(B).find((account) => account.email === 'three@example.test')!.sub
    await manager.link(B, newSub)
    expect((await manager.overview(B)).defaultSub).toBe(newSub)
    expect(manager.list(B)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sub: oldSub }),
        expect.objectContaining({ sub: newSub }),
      ]),
    )

    const result = await r.call(B, 'saveDraft', payload)
    expect(result).toEqual({ id: 'draft-two' })
    const draftRequest = fetcher.mock.calls.find(([url]) =>
      String(url).includes('/gmail/v1/users/me/drafts'),
    )!
    expect(new Headers(draftRequest[1]?.headers).get('Authorization')).toBe('Bearer access-two')
    const encoded = (JSON.parse(String(draftRequest[1]?.body)) as { message: { raw: string } })
      .message.raw
    expect(Buffer.from(encoded, 'base64url').toString()).toContain('To: recipient@example.test')
    expect(
      fetcher.mock.calls.filter(([url]) => String(url).includes('/gmail/v1/users/me/drafts')),
    ).toHaveLength(1)

    await manager.unlinkVault(B, oldSub)
    await expect(r.call(B, 'saveDraft', payload)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(r.call(A, 'saveDraft', payload)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(
      fetcher.mock.calls.filter(([url]) => String(url).includes('/gmail/v1/users/me/drafts')),
    ).toHaveLength(1)
  })

  it('drops a late agenda result after removal and does not recreate its cache', async () => {
    const r = await rig()
    await Promise.all([r.enter(A), r.enter(B)])
    const original = fetcher.getMockImplementation()!
    const gate = deferred<Response>()
    const started = deferred<void>()
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).includes('/calendars/')) {
        started.resolve()
        return gate.promise
      }
      return original(url, init)
    })
    const removedSub = manager.list(B)[0]!.sub
    const removedCache = join(dir, `google-cache-${removedSub}.db`)
    const pending = r.call(B, 'agenda', WINDOW)
    const rejected = expect(pending).rejects.toThrow(/no longer connected/)
    await started.promise
    await manager.removeAccount(B, manager.list(B)[0]!.sub)
    gate.resolve(Response.json({ items: [] }))
    await rejected
    expect(existsSync(removedCache)).toBe(false)
    expect(await r.call(A, 'status')).toMatchObject({ account: { email: 'one@example.test' } })
    expect(await r.call(B, 'status')).toMatchObject({ account: null })
  })

  it('awaits marker purge on removal and retires the cache even when purge fails', async () => {
    const r = await rig()
    await r.enter(A)
    const markerPath = join(dir, `google-mail-markers-${manager.list(A)[0]!.sub}.json`)
    await mkdir(markerPath)
    await writeFile(join(markerPath, 'blocked'), 'cannot remove the non-empty marker directory')
    const cachePath = join(dir, `google-cache-${manager.list(A)[0]!.sub}.db`)
    await Promise.all(
      ['', '-wal', '-shm', '-journal'].map((suffix) => writeFile(cachePath + suffix, 'old')),
    )

    await expect(manager.removeAccount(A, manager.list(A)[0]!.sub)).rejects.toThrow(
      /personal mail state could not be deleted/,
    )
    for (const suffix of ['', '-wal', '-shm', '-journal'])
      expect(existsSync(cachePath + suffix)).toBe(false)
    expect(manager.list(A).some((account) => account.sub === 'one')).toBe(false)
  })

  it('deletes unopened persisted caches and all SQLite sidecars on removal', async () => {
    const r = await rig()
    await r.enter(A)
    const path = join(dir, `google-cache-${manager.list(A)[0]!.sub}.db`)
    await Promise.all(
      ['', '-wal', '-shm', '-journal'].map((suffix) => writeFile(path + suffix, 'old')),
    )
    await manager.removeAccount(A, manager.list(A)[0]!.sub)
    for (const suffix of ['', '-wal', '-shm', '-journal'])
      expect(existsSync(path + suffix)).toBe(false)
  })

  it('retries owner initialization after a failure without retaining a partial activation', async () => {
    const r = await rig()
    vi.mocked(createGoogleAccountsManager).mockRejectedValueOnce(new Error('keychain unavailable'))
    await r.enter(A)
    expect(r.host.failures(A)).toHaveProperty('google')
    await r.enter(A)
    expect(r.host.failures(A)).toEqual({})
    expect(createGoogleAccountsManager).toHaveBeenCalledTimes(2)
    expect(await r.call(A, 'status')).toMatchObject({ account: { email: 'one@example.test' } })
  })
})
