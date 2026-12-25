import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pluginRunDeny } from '@holi/shared'
import { expect, test, vi } from 'vitest'
import * as pluginApi from '../../../main/plugin-api'
import { writeVaultSettings } from '../../../main/plugin-api'
import {
  sidebarFixture as harness,
  serverStarts as starts,
  serverResponse as response,
  runningSidebar as running,
} from './sidebar-fixture'

test('activation starts one shared server before any view and owns it independently per vault', async () => {
  const h = await harness()
  const a = await h.activate('a')
  const b = await h.activate('b')
  const portA = await running(a)
  const portB = await running(b)
  const pidA = await response(portA)
  expect(await response(portB)).not.toBe(pidA)
  expect(await starts(a.root)).toEqual([{ pid: Number(pidA), agent: false }])
  const ui = await a.call('community.sidebarAcquire', { id: 'sample' })
  expect(ui.port).toBe(portA)
  expect(await response(ui.port)).toBe(pidA)
  await a.call('community.release', { lease: ui.lease })
  expect(await response(portA)).toBe(pidA)
  await a.disable()
  await expect(response(portA)).rejects.toThrow()
  expect(await response(portB)).not.toBe(pidA)
  await b.close()
  await expect(response(portB)).rejects.toThrow()
})

test('disabled and unconsented installations never start automatically', async () => {
  const h = await harness()
  const a = await h.activate('a', false)
  await a.refresh()
  expect(await starts(a.root)).toEqual([])
  const install = (await h.owner.store.get('sample'))!
  await h.owner.store.put({
    ...install,
    source: {
      kind: 'release',
      repo: 'owner/sample',
      path: '',
      tag: 'v1.0.0',
      commit: 'a'.repeat(40),
    },
  })
  const b = await h.activate('b')
  await b.refresh()
  expect(await b.call('community.list')).toMatchObject([
    { status: 'needs-consent', running: false },
  ])
  expect(await starts(b.root)).toEqual([])
})

test('a failed start remains readable without implicit retries and Check again recovers', async () => {
  const h = await harness()
  const good = await readFile(join(h.folder, 'serve.cjs'), 'utf8')
  await writeFile(
    join(h.folder, 'serve.cjs'),
    "require('node:fs').appendFileSync(process.env.HOLI_VAULT_ROOT+'/starts','{}\\n');process.exit(1)",
  )
  const a = await h.activate('a')
  await expect.poll(async () => (await a.call('community.list'))[0]?.check?.ok).toBe(false)
  expect((await a.call('community.list'))[0].check.hint).toMatch(/server/i)
  await writeFile(join(h.folder, 'serve.cjs'), good)
  for (let i = 0; i < 3; i++) {
    await a.refresh()
    await a.call('community.list')
  }
  expect(await starts(a.root)).toHaveLength(1)
  await a.call('community.check', { id: 'sample' })
  const port = await running(a)
  expect(await starts(a.root)).toHaveLength(2)
  expect((await a.call('community.list'))[0].check).toBeNull()
  expect(await response(port)).toMatch(/^\d+$/)
})

test('an exited held server reports failure without regrowing until explicitly retried', async () => {
  const h = await harness()
  const a = await h.activate('a')
  const port = await running(a)
  process.kill(Number(await response(port)), 'SIGTERM')
  await expect.poll(async () => (await a.call('community.list'))[0]?.check?.ok).toBe(false)
  await a.refresh()
  expect(await starts(a.root)).toHaveLength(1)
  await a.call('community.check', { id: 'sample' })
  expect(await response(await running(a))).toMatch(/^\d+$/)
  expect(await starts(a.root)).toHaveLength(2)
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test.each(['disable', 'dispose', 'opt-out'] as const)(
  'a late background acquisition cannot resurrect after %s',
  async (action) => {
    const h = await harness()
    const entered = deferred()
    const resume = deferred()
    const acquire = h.owner.supervisor.acquire.bind(h.owner.supervisor)
    let port = 0
    const spy = vi
      .spyOn(h.owner.supervisor, 'acquire')
      .mockImplementation(async (key, spec, readmit) => {
        const result = await acquire(key, spec, readmit)
        port = result.port
        entered.resolve()
        await resume.promise
        return result
      })
    try {
      const a = await h.activate('a')
      await entered.promise
      expect(await response(port)).toMatch(/^\d+$/)
      const stopping =
        action === 'disable'
          ? a.disable()
          : action === 'dispose'
            ? a.close()
            : (async () => {
                const manifest = {
                  ...h.manifest,
                  sidebar: { ...h.manifest.sidebar, background: false },
                }
                await writeFile(join(h.folder, 'holi-plugin.json'), JSON.stringify(manifest))
                const install = (await h.owner.store.get('sample'))!
                await h.owner.store.put({ ...install, manifest })
                await a.refresh()
              })()
      await expect
        .poll(async () => {
          try {
            await response(port)
            return false
          } catch {
            return true
          }
        })
        .toBe(true)
      if (action !== 'dispose') await stopping
      resume.resolve()
      await stopping
      if (action !== 'dispose') await a.refresh()
      expect(await starts(a.root)).toHaveLength(1)
      await expect(response(port)).rejects.toThrow()
    } finally {
      resume.resolve()
      spy.mockRestore()
    }
  },
)

test('granting agent access restarts the held background server and a replacement manifest revokes it', async () => {
  const h = await harness()
  const a = await h.activate('a')
  const firstPort = await running(a)
  const firstPid = await response(firstPort)
  const ui = await a.call('community.sidebarAcquire', { id: 'sample' })
  const approval = (await a.call('community.list'))[0].agentApproval
  expect(approval.approved).toBe(false)
  await a.call('community.agentGrant', { id: 'sample', token: approval.token })
  const grantedPort = await running(a)
  expect(await response(grantedPort)).not.toBe(firstPid)
  expect((await starts(a.root)).at(-1)?.agent).toBe(true)
  const replacement = { ...h.manifest, version: '1.0.1' }
  await writeFile(join(h.folder, 'holi-plugin.json'), JSON.stringify(replacement))
  const install = (await h.owner.store.get('sample'))!
  await h.owner.store.put({ ...install, manifest: replacement })
  await a.refresh()
  const nextPort = await running(a)
  expect((await starts(a.root)).at(-1)?.agent).toBe(false)
  expect((await a.call('community.list'))[0].agentApproval.approved).toBe(false)
  const nextPid = await response(nextPort)
  await a.call('community.release', { lease: ui.lease })
  expect(await response(nextPort)).toBe(nextPid)
})

test('a dormant approval removes and restores credentials on its running server', async () => {
  const h = await harness({ background: true, allow: ['Bash(git log:*)'] })
  const a = await h.activate('a')
  await running(a)
  const approval = (await a.call('community.list'))[0].agentApproval
  await a.call('community.agentGrant', { id: 'sample', token: approval.token })
  await expect.poll(async () => (await starts(a.root)).at(-1)?.agent).toBe(true)

  const root = a.root
  await a.close()

  await writeVaultSettings(root, { local: { agentProvider: 'codex' } })
  const resumed = await h.activate('a')
  await running(resumed)
  await expect.poll(async () => (await starts(root)).at(-1)?.agent).toBe(false)
  expect((await resumed.call('community.list'))[0].agentApproval.approved).toBe(false)

  await writeVaultSettings(root, { local: { agentProvider: 'claude' } })
  await resumed.refresh()
  await expect
    .poll(async () => (await resumed.call('community.list'))[0].agentApproval.approved)
    .toBe(true)
  await expect.poll(async () => (await starts(root)).at(-1)?.agent).toBe(true)
  expect((await starts(root)).map((start) => start.agent)).toEqual([false, true, false, true])
})

test('unconfirmed cleanup blocks the exact sidebar replacement without blocking another vault', async () => {
  const h = await harness()
  let failedPid = 0
  const failure = new pluginApi.UnconfirmedOwnedProgramError(new Error('lost ownership receipt'), {
    async revoke() {},
  })
  const joinProgram = pluginApi.joinOwnedProgram
  const spy = vi.spyOn(pluginApi, 'joinOwnedProgram').mockImplementation((child, platform) =>
    joinProgram(child, platform).then((result) => {
      if (child.pid === failedPid) throw failure
      return result
    }),
  )
  try {
    const a = await h.activate('a')
    const b = await h.activate('b')
    const first = await running(a)
    await running(b)
    failedPid = Number(await response(first))
    a.expectCloseFailure(failure)
    const replacement = { ...h.manifest, version: '1.0.1' }
    await writeFile(join(h.folder, 'holi-plugin.json'), JSON.stringify(replacement))
    const install = (await h.owner.store.get('sample'))!
    await h.owner.store.put({ ...install, manifest: replacement })
    await a.refresh()
    expect((await a.call('community.list'))[0].check).toMatchObject({ ok: false })
    await expect(a.call('community.sidebarAcquire', { id: 'sample' })).rejects.toBe(failure)
    expect(await starts(a.root)).toHaveLength(1)
    await b.refresh()
    expect(await response(await running(b))).toMatch(/^\d+$/)
    await expect(a.close()).rejects.toBe(failure)
  } finally {
    spy.mockRestore()
  }
})

test('an externally changed manifest stops old views and explains why no replacement starts', async () => {
  const h = await harness()
  const a = await h.activate('a')
  const port = await running(a)
  const ui = await a.call('community.sidebarAcquire', { id: 'sample' })
  await writeFile(
    join(h.folder, 'holi-plugin.json'),
    JSON.stringify({ ...h.manifest, version: '1.0.1' }),
  )
  await a.refresh()
  await expect(response(port)).rejects.toThrow()
  expect((await a.call('community.list'))[0].check).toMatchObject({ ok: false })
  await expect(a.call('community.sidebarAcquire', { id: 'sample' })).rejects.toThrow(
    /manifest changed/,
  )
  await a.call('community.release', { lease: ui.lease })
  await a.refresh()
  expect(await starts(a.root)).toHaveLength(1)
})

test('a successful view start restores background ownership before the view can release it', async () => {
  const h = await harness()
  const good = await readFile(join(h.folder, 'serve.cjs'), 'utf8')
  await writeFile(join(h.folder, 'serve.cjs'), 'process.exit(1)')
  const a = await h.activate('a')
  await expect.poll(async () => (await a.call('community.list'))[0]?.check?.ok).toBe(false)
  await writeFile(join(h.folder, 'serve.cjs'), good)
  const ui = await a.call('community.sidebarAcquire', { id: 'sample' })
  const pid = await response(ui.port)
  await a.call('community.release', { lease: ui.lease })
  expect(await response(ui.port)).toBe(pid)
  expect((await a.call('community.list'))[0].check).toBeNull()
})

test('disable stops the backend despite a failed delegated drain and blocks replacement until recovery', async () => {
  let refuseStop = true
  const sessions = new Set<string>()
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = await harness({
    background: true,
    call: async (name, params) => {
      if (name === 'agent.launch') {
        sessions.add('owned-session')
        return { ok: true, sessionId: 'owned-session' }
      }
      if (
        name === 'agent.stop' &&
        params !== null &&
        typeof params === 'object' &&
        'id' in params &&
        params.id === 'owned-session'
      ) {
        if (refuseStop) return { ok: false, message: 'provider cannot confirm termination' }
        sessions.delete('owned-session')
        return { ok: true }
      }
      throw new Error(`Unexpected capability: ${name}`)
    },
  })
  try {
    const a = await h.activate('a')
    const b = await h.activate('b')
    await running(a)
    const siblingPort = await running(b)
    const approval = (await a.call('community.list'))[0].agentApproval
    await a.call('community.agentGrant', { id: 'sample', token: approval.token })
    const port = await running(a)
    const pid = Number(await response(port))
    const route = [...a.routes.values()][0]!
    const reply = await route(
      JSON.stringify({ method: 'start', prompt: 'background work' }),
      new AbortController().signal,
    )
    expect(reply.status).toBe(200)
    expect(sessions.size).toBe(1)
    const before = (await starts(a.root)).length
    await a.disable()
    await expect(response(port)).rejects.toThrow()
    expect(() => process.kill(pid, 0)).toThrow()
    expect(sessions.size).toBe(1)
    expect(a.routes.size).toBe(0)
    expect(
      errors.mock.calls.some((args) =>
        args.some(
          (error) =>
            error instanceof AggregateError &&
            error.errors.some(
              (cause) =>
                cause instanceof Error &&
                cause.message.includes('provider cannot confirm termination'),
            ),
        ),
      ),
    ).toBe(true)
    await writeFile(
      join(a.root, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  sample: true\n',
    )
    await a.refresh()
    await expect(a.call('community.sidebarAcquire', { id: 'sample' })).rejects.toThrow()
    expect(await starts(a.root)).toHaveLength(before)
    expect(await response(siblingPort)).toMatch(/^\d+$/)
    refuseStop = false
    await a.refresh()
    expect(sessions.size).toBe(0)
    expect(await response(await running(a))).toMatch(/^\d+$/)
    expect(await starts(a.root)).toHaveLength(before + 1)
  } finally {
    refuseStop = false
    errors.mockRestore()
  }
})

test('a run started through the activated plugin reaches the agent with its deny rules and still asks', async () => {
  const allow = ['Read', 'Edit(**/*.meeting)']
  const launched: { name: string; params: unknown }[] = []
  const h = await harness({
    background: true,
    allow,
    call: async (name, params) => {
      launched.push({ name, params })
      return name === 'agent.launch' ? { ok: true, sessionId: 'owned-session' } : { ok: true }
    },
  })
  const a = await h.activate('a')
  await running(a)
  const approval = (await a.call('community.list'))[0].agentApproval
  await a.call('community.agentGrant', { id: 'sample', token: approval.token })
  await running(a)
  const route = [...a.routes.values()][0]!
  const reply = await route(
    JSON.stringify({ method: 'start', prompt: 'write it up' }),
    new AbortController().signal,
  )
  expect(reply.status).toBe(200)
  const deny = pluginRunDeny(allow)
  expect(deny).not.toEqual([])
  expect(launched[0]).toMatchObject({
    name: 'agent.launch',
    params: { provider: 'claude', allow, deny, prompt: 'write it up' },
  })
  expect(launched[0]!.params).not.toHaveProperty('pinPermissions')
})

test('a sidebar label is listed without the characters that reorder it', async () => {
  const h = await harness({ background: false, label: 'Daily\u202e reader' })
  const a = await h.activate('a')
  expect((await a.call('community.list'))[0].sidebar.label).toBe('Daily reader')
})
