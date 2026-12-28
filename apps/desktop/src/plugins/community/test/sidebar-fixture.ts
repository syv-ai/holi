import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { afterEach, expect } from 'vitest'
import type { CapabilityTable, PluginCtx, PrivateRouteHandler } from '../../../main/plugin-api'
import { communityMain } from '../main'
import { communityOwner } from '../main/owner'
import { createInstallStore } from '../main/store'
import { installCommunityCatalogue } from './catalogue'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

export async function sidebarFixture(
  options: {
    background?: boolean
    call?: PluginCtx['call']
    label?: string
    allow?: string[]
  } = { background: true },
) {
  const { background } = options
  installCommunityCatalogue()
  const base = await mkdtemp(join(tmpdir(), 'holi-background-'))
  cleanups.push(() => rm(base, { recursive: true, force: true }))
  const userData = join(base, 'user-data')
  const folder = join(base, 'plugin')
  await mkdir(folder)
  const manifest = {
    id: 'sample',
    name: 'Sample',
    version: '1.0.0',
    opens: [],
    sidebar: {
      label: options.label ?? 'Sample',
      icon: 'plug',
      serve: [process.execPath, 'serve.cjs', '{port}'],
      ...(background === undefined ? {} : { background }),
    },
    agent: { allow: options.allow ?? [] },
  }
  await writeFile(join(folder, 'holi-plugin.json'), JSON.stringify(manifest))
  await writeFile(
    join(folder, 'serve.cjs'),
    `const fs=require('node:fs');const http=require('node:http');fs.appendFileSync(process.env.HOLI_VAULT_ROOT+'/starts',JSON.stringify({pid:process.pid,agent:!!process.env.HOLI_AGENT_TOKEN})+'\\n');http.createServer((q,r)=>r.end(String(process.pid))).listen(Number(process.argv[2]),'127.0.0.1')`,
  )
  await createInstallStore(userData).put({
    id: 'sample',
    manifest,
    source: { kind: 'dev', folder },
    setup: 'ok',
  })
  const owner = communityOwner({ userData })
  async function activate(name: string, enabled = true) {
    const root = join(base, name)
    const remote = `owner/${name}`
    await mkdir(join(root, '.holi/settings'), { recursive: true })
    const settings = () =>
      writeFile(
        join(root, '.holi/settings/plugins.yaml'),
        `plugins:\n  community: true\n  sample: ${enabled}\n`,
      )
    await settings()
    let table!: CapabilityTable
    let snapshot!: (snapshot: never) => void
    const controller = new AbortController()
    const routes = new Map<string, PrivateRouteHandler>()
    const dispose = await communityMain.activate!({
      userData,
      root,
      remote,
      githubToken: null,
      activationSignal: controller.signal,
      register: (_names: unknown, value: CapabilityTable) => {
        table = value
        return () => {}
      },
      emit() {},
      hear: () => () => {},
      on: () => () => {},
      frameOrigin: () => () => {},
      call: options.call,
      privateRoute: (path: string, handler: PrivateRouteHandler) => {
        routes.set(path, handler)
        return {
          url: `http://127.0.0.1:1234${path}`,
          token: 'test-private-token',
          dispose() {
            routes.delete(path)
          },
        }
      },
      onSnapshot: (listener: typeof snapshot) => {
        snapshot = listener
        return () => {}
      },
    } as unknown as PluginCtx)
    const close = async () => {
      controller.abort()
      await dispose?.()
    }
    let expectedCloseFailure: unknown
    cleanups.push(async () => {
      try {
        await close()
      } catch (error) {
        if (error !== expectedCloseFailure) throw error
      }
    })
    const call = async (name: string, params: unknown = {}) => {
      const cap = table[name] as unknown as {
        params(raw: unknown): unknown
        run(ctx: unknown, params: unknown): Promise<any>
      }
      return cap.run({ root, remote }, cap.params(params))
    }
    const refresh = async () => {
      await owner.notifyMutation()
    }
    const disable = async () => {
      enabled = false
      await settings()
      await refresh()
    }
    return {
      root,
      remote,
      call,
      close,
      refresh,
      disable,
      snapshot,
      controller,
      routes,
      expectCloseFailure: (error: unknown) => {
        expectedCloseFailure = error
      },
    }
  }
  return { base, folder, owner, manifest, activate }
}

export async function serverStarts(root: string) {
  return (await readFile(join(root, 'starts'), 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { pid: number; agent: boolean })
}

export function serverResponse(port: number) {
  return new Promise<string>((resolve, reject) => {
    get({ host: '127.0.0.1', port, agent: false }, (response) => resolve(text(response))).on(
      'error',
      reject,
    )
  })
}

export async function runningSidebar(
  vault: Awaited<ReturnType<Awaited<ReturnType<typeof sidebarFixture>>['activate']>>,
) {
  let port = 0
  await expect
    .poll(async () => {
      const state = await vault.call('community.sidebarServer', { id: 'sample' })
      if (state?.state === 'running') port = state.port
      return state?.state
    })
    .toBe('running')
  return port
}
