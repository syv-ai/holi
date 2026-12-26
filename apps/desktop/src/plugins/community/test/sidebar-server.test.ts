import { existsSync } from 'node:fs'
import { chmod, cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PLUGIN_COMMANDS_DIR } from '@holi/shared'
import { expect, test } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import {
  sidebarFixture as harness,
  serverStarts as starts,
  serverResponse as response,
  runningSidebar as running,
} from './sidebar-fixture'

test.each([false, undefined])(
  'omitted or false background leaves servers view-owned (%s)',
  async (background) => {
    const h = await harness({ background })
    const a = await h.activate('a')
    await a.refresh()
    expect(await starts(a.root)).toEqual([])
    const ui = await a.call('community.sidebarAcquire', { id: 'sample' })
    expect(await response(ui.port)).toMatch(/^\d+$/)
    await a.call('community.release', { lease: ui.lease })
    await expect(response(ui.port)).rejects.toThrow()
  },
)

test.each(['newer', 'forbidden'] as const)(
  'a plugin loses its commands, server and agent while its consent cannot be read (%s)',
  async (kind) => {
    const stopped: unknown[] = []
    const h = await harness({
      background: true,
      allow: ['Read'],
      call: (async (name: string, params: { id: string }) => {
        if (name === 'agent.stop') stopped.push(params.id)
        return name === 'agent.launch' ? { ok: true, sessionId: 'run-1' } : { ok: true }
      }) as unknown as PluginCtx['call'],
    })
    const commit = 'a'.repeat(40)
    const manifest = { ...h.manifest, bin: { 'holi-sample': 'sample.sh' } }
    await writeFile(join(h.folder, 'holi-plugin.json'), JSON.stringify(manifest))
    await writeFile(join(h.folder, 'sample.sh'), '#!/bin/sh\n')
    await chmod(join(h.folder, 'sample.sh'), 0o755)
    await cp(h.folder, h.owner.store.releaseDir('sample', commit), { recursive: true })
    await h.owner.store.put({
      id: 'sample',
      manifest,
      source: { kind: 'release', repo: 'owner/sample', path: '', tag: 'v1.0.0', commit },
      setup: 'ok',
    })
    await h.owner.consent.grant('sample', commit)
    const vault = await h.activate('a')
    const row = async () => (await vault.call('community.list'))[0]
    await running(vault)
    await vault.call('community.agentGrant', {
      id: 'sample',
      token: (await row()).agentApproval.token,
    })
    const port = await running(vault)
    await [...vault.routes.values()].at(-1)!(
      JSON.stringify({ method: 'start', prompt: 'work' }),
      new AbortController().signal,
    )
    const command = join(vault.root, PLUGIN_COMMANDS_DIR, 'holi-sample')
    expect(existsSync(command)).toBe(true)

    const path = join(h.base, 'user-data/plugin-consent.json')
    const consent = await readFile(path, 'utf8')
    if (kind === 'forbidden') await chmod(path, 0o000)
    else await writeFile(path, JSON.stringify({ ...JSON.parse(consent), version: 2 }))
    await vault.refresh()

    expect(await row()).toMatchObject({ status: 'needs-consent', running: false })
    expect(existsSync(command)).toBe(false)
    await expect(response(port)).rejects.toThrow()
    expect(stopped).toEqual(['run-1'])
    expect(vault.routes.size).toBe(0)

    await chmod(path, 0o600)
    await writeFile(path, consent)
    await vault.refresh()
    expect(await row()).toMatchObject({ running: true, agentApproval: { approved: true } })
    expect(existsSync(command)).toBe(true)
    const restoredRoute = [...vault.routes.values()].at(-1)!
    const launched = await restoredRoute(
      JSON.stringify({ method: 'start', prompt: 'work after consent restoration' }),
      new AbortController().signal,
    )
    expect(launched.status).toBe(200)
  },
  20_000,
)
