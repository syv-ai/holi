import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  pluginRunDeny,
  readAllowList,
  readPluginAllowList,
  SETTINGS_LOCAL_FILE,
} from '@holi/shared'
import { DefaultAgentUnknownError, type PrivateRouteHandler } from '../../../main/plugin-api'
import { createCommunityAgentDelegation, type DelegatedRun } from '../main/agent-delegation'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function setup(
  userData: string,
  options: {
    provider?: () => Promise<string>
    allow?: string[]
    unreadable?: number
    plugin?: () => { pin: unknown } | null
  } = {},
) {
  const routes = new Map<string, PrivateRouteHandler>()
  const disposed: string[] = []
  const launches: { owner: string; input: DelegatedRun }[] = []
  const stops: { owner: string; sessionId: string }[] = []
  let unreadable = options.unreadable ?? 0
  const delegation = createCommunityAgentDelegation({
    userData,
    root: '/vault',
    remote: 'owner/repo',
    snapshot: async (id) => {
      if (unreadable-- > 0) throw new Error('unreadable')
      const plugin = options.plugin === undefined ? { pin: {} } : options.plugin()
      return plugin && { source: { id }, manifest: {}, ...plugin, allow: options.allow ?? ['Read'] }
    },
    consentReadable: async () => true,
    provider: options.provider ?? (async () => 'claude'),
    launch: async (owner, input) => {
      launches.push({ owner, input })
      return { ok: true, sessionId: `session-${launches.length}` }
    },
    stop: async (owner, sessionId) => {
      stops.push({ owner, sessionId })
      return { ok: true }
    },
    privateRoute: (path, handler) => {
      routes.set(path, handler)
      return {
        url: `http://local${path}`,
        token: 'route-token',
        dispose: () => {
          disposed.push(path)
          routes.delete(path)
        },
      }
    },
  })
  const routeCall = async (plugin: string, body: unknown) => {
    const env = await delegation.environment(plugin)
    const route = [...routes.entries()].find(([path]) => env.env.HOLI_AGENT_URL?.endsWith(path))
    if (!route) throw new Error('No route for plugin')
    return route[1](JSON.stringify(body), new AbortController().signal)
  }
  return { delegation, routes, disposed, launches, stops, routeCall }
}

const grantKey = (id: string) => JSON.stringify(['/vault', 'owner/repo', id])

async function storeGrant(userData: string, id: string, allow: string[], provider = 'claude') {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(['/vault', 'owner/repo', { id }, {}, {}, allow, provider]))
    .digest('hex')
  await writeFile(
    join(userData, 'plugin-agent-consent.json'),
    JSON.stringify({ [grantKey(id)]: { fingerprint, nonce: 'stored-nonce' } }),
  )
}

const storedGrants = async (userData: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(join(userData, 'plugin-agent-consent.json'), 'utf8'))

async function directory() {
  const userData = await mkdtemp(join(tmpdir(), 'community-agent-'))
  directories.push(userData)
  return userData
}

describe('community agent delegation', () => {
  it('creates a grant, exposes its route, and revokes persisted access', async () => {
    const { delegation, routeCall, disposed } = setup(await directory())
    const pending = await delegation.approval('plugin')
    expect((await delegation.grant('plugin', pending.token)).approved).toBe(true)
    const environment = await delegation.environment('plugin')
    expect(environment.env.HOLI_AGENT_URL).toContain('http://local/community/')
    expect((await routeCall('plugin', { method: 'list' })).status).toBe(200)
    await delegation.revoke('plugin')
    expect(disposed).toHaveLength(2)
    expect((await delegation.approval('plugin')).approved).toBe(false)
    await delegation.close()
  })

  it('does not grant code-only approval and scopes persisted grants by vault and plugin', async () => {
    const userData = await directory()
    const first = setup(userData)
    const approval = await first.delegation.approval('plugin-a')
    expect(approval.approved).toBe(false)
    expect((await first.delegation.grant('plugin-a', approval.token)).approved).toBe(true)
    expect((await first.delegation.approval('plugin-b')).approved).toBe(false)
    await first.delegation.close()
    const otherVault = createCommunityAgentDelegation({
      userData,
      root: '/other-vault',
      remote: 'owner/repo',
      snapshot: async () => ({
        source: { id: 'plugin-a' },
        manifest: {},
        pin: {},
        allow: ['Read'],
      }),
      consentReadable: async () => true,
      provider: async () => 'claude',
      launch: async () => ({ ok: true, sessionId: 'other' }),
      stop: async () => ({ ok: true }),
      privateRoute: () => ({ url: 'http://local', token: 'token', dispose() {} }),
    })
    expect((await otherVault.approval('plugin-a')).approved).toBe(false)
    await otherVault.close()
  })

  it('restores consent after restart with a fresh owner that can launch', async () => {
    const userData = await directory()
    const first = setup(userData)
    const grant = await first.delegation.grant(
      'plugin',
      (await first.delegation.approval('plugin')).token,
    )
    await first.routeCall('plugin', { method: 'start', prompt: 'hello' })
    const oldOwner = first.launches[0]?.owner
    await first.delegation.close()
    const next = setup(userData)
    expect((await next.delegation.approval('plugin')).approved).toBe(true)
    expect((await next.routeCall('plugin', { method: 'list' })).body).toBe('[]')
    expect((await next.routeCall('plugin', { method: 'start', prompt: 'again' })).status).toBe(200)
    expect(next.launches).toHaveLength(1)
    expect(next.launches[0]?.owner).not.toBe(oldOwner)
    expect(grant.approved).toBe(true)
    await next.delegation.close()
  })

  it.each([
    ['claude', { allow: ['Read'], deny: [] }],
    ['codex', { allow: ['Read'] }],
    ['pi', {}],
  ])(
    'routes starts to the approved %s provider with the rules it reads',
    async (provider, rules) => {
      const setupResult = setup(await directory(), { provider: async () => provider })
      const { delegation, routeCall, launches } = setupResult
      await delegation.grant('plugin', (await delegation.approval('plugin')).token)
      const result = await routeCall('plugin', { method: 'start', prompt: 'do work' })
      expect(result.status).toBe(200)
      const { name: _name, ...run } = launches[0]!.input
      expect(run).toEqual({ provider, prompt: 'do work', ...rules })
      await delegation.close()
    },
  )

  it.each([
    ['claude', 'Edit'],
    ['claude', 'Bash'],
    ['claude', 'Edit(.claude/**)'],
    ['claude', 'Read,Edit'],
    ['codex', 'Edit(AGENTS.md)'],
    ['pi', 'Write'],
  ])('refuses approval, a route and a run on %s for the rule %s', async (provider, rule) => {
    const { delegation, routes, launches } = setup(await directory(), {
      provider: async () => provider,
      allow: ['Read', rule],
    })
    const refusal = readAllowList(['Read', rule])
    const pending = await delegation.approval('plugin')
    expect(pending).toEqual({
      approved: false,
      provider,
      token: '',
      refused: true,
      error: refusal.ok ? undefined : refusal.error,
    })
    await expect(delegation.grant('plugin', pending.token)).rejects.toThrow()
    expect((await delegation.approval('plugin')).approved).toBe(false)
    expect((await delegation.environment('plugin')).env).toEqual({})
    expect(routes.size).toBe(0)
    expect(launches).toHaveLength(0)
    await delegation.close()
  })

  it('starts a run with the rules as the shared check read them', async () => {
    const { delegation, routeCall, launches } = setup(await directory(), {
      allow: [' Edit(notes/**) ', 'Bash(git log:*)'],
    })
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    expect((await routeCall('plugin', { method: 'start', prompt: 'do work' })).status).toBe(200)
    expect(launches[0]?.input).toHaveProperty('allow', ['Edit(notes/**)', 'Bash(git log:*)'])
    await delegation.close()
  })

  it('starts a run by file type on Claude Code with the files it must not reach denied', async () => {
    const allow = ['Read', 'Edit(**/*.meeting)']
    const { delegation, routeCall, launches } = setup(await directory(), { allow })
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    expect((await routeCall('plugin', { method: 'start', prompt: 'do work' })).status).toBe(200)
    expect(launches[0]?.input).toMatchObject({ allow, deny: pluginRunDeny(allow) })
    await delegation.close()
  })

  it.each([
    ['codex', 'Edit(**/*.meeting)'],
    ['codex', 'Edit(/Digest.md)'],
    ['codex', 'Bash(git log:*)'],
    ['pi', 'Edit(**/*.meeting)'],
  ])('refuses at approval what a run on %s cannot start with: %s', async (provider, rule) => {
    const allow = ['Read', rule]
    const { delegation, routes, launches } = setup(await directory(), {
      provider: async () => provider,
      allow,
    })
    const refusal = readPluginAllowList(allow, provider)
    const pending = await delegation.approval('plugin')
    expect(pending).toMatchObject({ approved: false, refused: true, token: '' })
    expect(pending.error).toBe(refusal.ok ? undefined : refusal.error)
    await expect(delegation.grant('plugin', pending.token)).rejects.toThrow()
    expect((await delegation.environment('plugin')).env).toEqual({})
    expect(routes.size).toBe(0)
    expect(launches).toHaveLength(0)
    await delegation.close()
  })

  it('keeps a grant stored on Claude Code while the vault is on an agent that refuses its rules', async () => {
    const userData = await directory()
    const allow = ['Read', 'Bash(git log:*)']
    await storeGrant(userData, 'plugin', allow)
    const codex = setup(userData, { allow, provider: async () => 'codex' })
    expect((await codex.delegation.environment('plugin')).env).toEqual({})
    expect((await codex.delegation.approval('plugin')).approved).toBe(false)
    await codex.delegation.close()
    const claude = setup(userData, { allow })
    expect((await claude.delegation.approval('plugin')).approved).toBe(true)
    await claude.delegation.close()
  })

  it('keeps a grant, and starts nothing on it, while the default agent is unknown', async () => {
    const unknown = new DefaultAgentUnknownError({
      file: SETTINGS_LOCAL_FILE,
      reason: 'unreadable',
    })
    let known = true
    const { delegation, launches, routeCall, routes } = setup(await directory(), {
      provider: async () => {
        if (!known) throw unknown
        return 'codex'
      },
    })
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    await delegation.environment('plugin')
    const running = [...routes.values()][0]!
    known = false
    await delegation.reconcile()
    expect(await delegation.approval('plugin')).toMatchObject({
      approved: false,
      error: unknown.message,
    })
    expect((await delegation.environment('plugin')).env).toEqual({})
    const reply = await running(
      JSON.stringify({ method: 'start', prompt: 'do work' }),
      new AbortController().signal,
    )
    expect(reply.status).toBe(403)
    expect(launches).toHaveLength(0)
    known = true
    await delegation.reconcile()
    expect((await delegation.approval('plugin')).approved).toBe(true)
    expect((await routeCall('plugin', { method: 'start', prompt: 'do work' })).status).toBe(200)
    expect(launches).toMatchObject([{ input: { provider: 'codex' } }])
    await delegation.close()
  })

  describe('while the default agent is unknown', () => {
    const unknown = new DefaultAgentUnknownError({
      file: SETTINGS_LOCAL_FILE,
      reason: 'unreadable',
    })

    it.each([
      ['off', null],
      ['changed', { pin: { version: '2' } }],
    ])('a plugin that is %s loses its access and its runs stop', async (_what, after) => {
      let known = true
      let plugin: { pin: unknown } | null = { pin: {} }
      const userData = await directory()
      const { delegation, routeCall, stops } = setup(userData, {
        provider: async () => {
          if (!known) throw unknown
          return 'codex'
        },
        plugin: () => plugin,
      })
      await delegation.grant('plugin', (await delegation.approval('plugin')).token)
      await routeCall('plugin', { method: 'start', prompt: 'do work' })
      known = false
      await delegation.reconcile()
      expect(stops).toEqual([])
      expect(await delegation.approval('plugin')).toMatchObject({ approved: false, kept: true })
      plugin = after
      await delegation.reconcile()
      expect(stops).toMatchObject([{ sessionId: 'session-1' }])
      expect(await storedGrants(userData)).toEqual({})
      plugin = { pin: {} }
      known = true
      expect((await delegation.approval('plugin')).approved).toBe(false)
      await delegation.close()
    })

    it('a grant from before a restart is withdrawn once its plugin is off', async () => {
      const userData = await directory()
      await storeGrant(userData, 'plugin', ['Read'], 'codex')
      let on = true
      const { delegation } = setup(userData, {
        provider: async () => {
          throw unknown
        },
        plugin: () => (on ? { pin: {} } : null),
      })
      expect((await delegation.approval('plugin')).kept).toBe(true)
      await delegation.reconcile()
      expect(Object.keys(await storedGrants(userData))).toEqual([grantKey('plugin')])
      on = false
      await delegation.reconcile()
      expect(await storedGrants(userData)).toEqual({})
      await delegation.close()
    })
  })

  it('honours a grant stored for rules that pass, as the manifest wrote them', async () => {
    const userData = await directory()
    const allow = [' Edit(notes/**) ', 'Read']
    await storeGrant(userData, 'plugin', allow)
    const { delegation, routeCall, launches } = setup(userData, { allow })
    expect((await delegation.approval('plugin')).approved).toBe(true)
    expect((await routeCall('plugin', { method: 'start', prompt: 'do work' })).status).toBe(200)
    expect(launches).toHaveLength(1)
    await delegation.close()
  })

  it.each(['claude', 'codex', 'pi'])(
    'does not honour a grant stored on %s for rules the shared check refuses',
    async (provider) => {
      const userData = await directory()
      const allow = ['Read', 'Edit']
      await storeGrant(userData, 'plugin', allow, provider)
      const { delegation, routes, launches } = setup(userData, {
        allow,
        provider: async () => provider,
      })
      expect((await delegation.environment('plugin')).env).toEqual({})
      expect(routes.size).toBe(0)
      const refusal = readAllowList(allow)
      const approval = await delegation.approval('plugin')
      expect(approval).toEqual({
        approved: false,
        provider,
        token: '',
        refused: true,
        error: refusal.ok ? undefined : refusal.error,
      })
      await expect(delegation.grant('plugin', approval.token)).rejects.toThrow()
      await expect(delegation.grant('plugin', 'stored-nonce')).rejects.toThrow()
      expect(launches).toHaveLength(0)
      expect(await storedGrants(userData)).not.toHaveProperty([grantKey('plugin')])
      await delegation.close()
    },
  )

  it('does not honour such a grant when the plugin could not be read while reconciling', async () => {
    const userData = await directory()
    const allow = ['Read', 'Edit']
    await storeGrant(userData, 'plugin', allow)
    const { delegation, routes, launches } = setup(userData, { allow, unreadable: 1 })
    expect((await delegation.environment('plugin')).env).toEqual({})
    expect(routes.size).toBe(0)
    expect(launches).toHaveLength(0)
    await delegation.close()
  })

  it('keeps a stored grant of a plugin that is not running', async () => {
    const userData = await directory()
    await storeGrant(userData, 'plugin', ['Read'])
    const delegation = createCommunityAgentDelegation({
      userData,
      root: '/vault',
      remote: 'owner/repo',
      snapshot: async () => null,
      consentReadable: async () => true,
      provider: async () => 'claude',
      launch: async () => ({ ok: true, sessionId: 'session' }),
      stop: async () => ({ ok: true }),
      privateRoute: () => ({ url: 'http://local', token: 'token', dispose() {} }),
    })
    await delegation.reconcile()
    expect(await storedGrants(userData)).toHaveProperty([grantKey('plugin')])
    await delegation.close()
  })

  it.each(['drainInstall', 'reconcile'] as const)(
    '%s stops the running agent when a newer Holi wrote the grants',
    async (operation) => {
      const userData = await directory()
      const { delegation, routeCall, stops, disposed, routes } = setup(userData)
      await delegation.grant('plugin', (await delegation.approval('plugin')).token)
      expect((await routeCall('plugin', { method: 'start', prompt: 'work' })).status).toBe(200)
      const path = join(userData, 'plugin-agent-consent.json')
      const newer = JSON.stringify({ ...(await storedGrants(userData)), version: 2 })
      await writeFile(path, newer)

      await delegation[operation]('plugin')

      expect(stops.map((stop) => stop.sessionId)).toEqual(['session-1'])
      expect(disposed).toHaveLength(1)
      expect(routes.size).toBe(0)
      const after = await delegation.approval('plugin')
      expect(after).toMatchObject({ approved: false, error: expect.any(String) })
      await expect(delegation.grant('plugin', after.token)).rejects.toMatchObject({
        reason: 'newer',
      })
      expect(await readFile(path, 'utf8')).toBe(newer)
      await delegation.close()
    },
  )

  it('reports an unreadable grant on explicit revoke after draining its run', async () => {
    const userData = await directory()
    const { delegation, routeCall, stops } = setup(userData)
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    await routeCall('plugin', { method: 'start', prompt: 'work' })
    const path = join(userData, 'plugin-agent-consent.json')
    const newer = JSON.stringify({ ...(await storedGrants(userData)), version: 2 })
    await writeFile(path, newer)

    await expect(delegation.revoke('plugin', true)).rejects.toMatchObject({ reason: 'newer' })

    expect(stops.map((stop) => stop.sessionId)).toEqual(['session-1'])
    expect(await readFile(path, 'utf8')).toBe(newer)
    await delegation.close()
  })

  it('drains every active owner when grants become unreadable', async () => {
    const userData = await directory()
    const { delegation, routeCall, stops, routes } = setup(userData)
    for (const id of ['one', 'two']) {
      await delegation.grant(id, (await delegation.approval(id)).token)
      await routeCall(id, { method: 'start', prompt: `work ${id}` })
    }
    const path = join(userData, 'plugin-agent-consent.json')
    await rm(path)
    await mkdir(path)

    await expect(delegation.reconcile()).rejects.toThrow()

    expect(stops.map((stop) => stop.sessionId).sort()).toEqual(['session-1', 'session-2'])
    expect(routes.size).toBe(0)
    await delegation.close()
  })

  it('tells the running agent to stop before it writes the revocation', async () => {
    const userData = await directory()
    const { delegation, routeCall, stops } = setup(userData)
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    await routeCall('plugin', { method: 'start', prompt: 'work' })
    const path = join(userData, 'plugin-agent-consent.json')
    await rm(path)
    await mkdir(path)

    await expect(delegation.revoke('plugin')).rejects.toMatchObject({ code: 'EISDIR' })

    expect(stops.map((stop) => stop.sessionId)).toEqual(['session-1'])
    await delegation.close()
  })

  it('does not let revoke race a pending approval into a new grant', async () => {
    const provider = deferred<string>()
    let holdProvider = false
    const { delegation } = setup(await directory(), {
      provider: async () => (holdProvider ? provider.promise : 'claude'),
    })
    const pending = await delegation.approval('plugin')
    holdProvider = true
    const granting = delegation.grant('plugin', pending.token)
    await Promise.resolve()
    await delegation.revoke('plugin')
    provider.resolve('claude')
    await expect(granting).rejects.toThrow()
    expect((await delegation.approval('plugin')).approved).toBe(false)
    await delegation.close()
  })

  it('rejects stale approval tokens after the displayed provider changes', async () => {
    let provider = 'claude'
    const { delegation } = setup(await directory(), { provider: async () => provider })
    const pending = await delegation.approval('plugin')
    provider = 'codex'
    await expect(delegation.grant('plugin', pending.token)).rejects.toThrow()
    await delegation.close()
  })

  it('does not restore approval when its last fingerprint resolves after revocation', async () => {
    const checked = deferred<void>()
    const provider = deferred<string>()
    let hold = false
    let remaining = 3
    const { delegation } = setup(await directory(), {
      provider: async () => {
        if (hold && --remaining === 0) {
          checked.resolve()
          return provider.promise
        }
        return 'claude'
      },
    })
    const approval = await delegation.approval('plugin')
    hold = true
    const granting = delegation.grant('plugin', approval.token)
    await checked.promise
    await delegation.revoke('plugin')
    provider.resolve('claude')
    await expect(granting).rejects.toThrow()
    expect((await delegation.approval('plugin')).approved).toBe(false)
    expect((await delegation.environment('plugin')).env).not.toHaveProperty('HOLI_AGENT_URL')
    await delegation.close()
  })

  it('lists a delegated Claude turn while waiting, after resuming and after completion', async () => {
    const { delegation, routeCall } = setup(await directory())
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    const started = await routeCall('plugin', { method: 'start', prompt: 'work' })
    const run = JSON.parse(started.body!)
    for (const [state, expected] of [
      ['needs-you', 'needs-you'],
      ['working', 'running'],
      ['idle', 'completed'],
    ] as const) {
      delegation.observe([{ id: 'session-1', state }])
      const list = await routeCall('plugin', { method: 'list' })
      expect(JSON.parse(list.body!)).toEqual([{ ...run, state: expected }])
    }
    await delegation.close()
  })

  it('keeps an idle Claude run active until its background work finishes', async () => {
    const { delegation, routeCall } = setup(await directory())
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    await routeCall('plugin', { method: 'start', prompt: 'work' })
    const state = async () =>
      JSON.parse((await routeCall('plugin', { method: 'list' })).body!)[0].state
    const idle = [{ id: 'session-1', state: 'idle' }]
    delegation.observe(idle)
    delegation.turnEnded('session-1', 2)
    expect(await state()).toBe('running')
    delegation.observe(idle)
    expect(await state()).toBe('running')
    delegation.turnEnded('session-1', 0)
    expect(await state()).toBe('completed')
    await delegation.close()
  })

  it('lets only the owning plugin list and stop its runs', async () => {
    const { delegation, routeCall, launches } = setup(await directory())
    for (const id of ['one', 'two'])
      await delegation.grant(id, (await delegation.approval(id)).token)
    await routeCall('one', { method: 'start', prompt: 'work' })
    const run = launches[0]
    const ownList = await routeCall('one', { method: 'list' })
    const otherList = await routeCall('two', { method: 'list' })
    expect(ownList.status).toBe(200)
    expect(otherList.status).toBe(200)
    const runId = JSON.parse(ownList.body!)[0].id
    expect(JSON.parse(otherList.body!)).toEqual([])
    expect((await routeCall('two', { method: 'stop', id: runId })).status).toBe(403)
    expect(run?.owner).not.toBe(launches[1]?.owner)
    expect((await routeCall('one', { method: 'stop', id: runId })).status).toBe(200)
    await delegation.close()
  })

  it('revokes the exact route while a request is waiting for validation', async () => {
    const validation = deferred<string>()
    let holdValidation = false
    const result = setup(await directory(), {
      provider: async () => (holdValidation ? validation.promise : 'claude'),
    })
    const { delegation, routes, disposed, launches } = result
    await delegation.grant('plugin', (await delegation.approval('plugin')).token)
    const env = await delegation.environment('plugin')
    const [path, handler] = [...routes.entries()][0]!
    holdValidation = true
    const request = handler('{"method":"start","prompt":"wait"}', new AbortController().signal)
    await Promise.resolve()
    await delegation.revoke('plugin')
    validation.resolve('claude')
    expect((await request).status).toBe(403)
    expect(disposed).toContain(path)
    expect(launches).toHaveLength(0)
    expect(env.env.HOLI_AGENT_URL).toContain(path)
    await delegation.close()
  })
})
