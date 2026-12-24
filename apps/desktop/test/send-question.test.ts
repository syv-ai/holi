import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { emptyVaultSnapshot } from '@holi/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishCliEndpoint, type CliEndpoint } from '../src/main/bridge/cli-endpoint'
import { createBridgeServer, type BridgeServer } from '../src/main/bridge/server'
import { createVaultCliInstallations } from '../src/main/bridge/vault-cli'
import { createCapabilityHost, type CapabilityHost } from '../src/main/capabilities/dispatch'
import { cap, createCapabilityRegistry } from '../src/main/capabilities/registry'
import { noCoreServices } from '../src/main/capabilities/services'
import { updateShipped } from '../src/main/vault/seed/update'
import { wiredHook, wiredHookParams } from '../src/plugins/agent/main/claude/wired-hook'
import type { GoogleAccountsManager } from '../src/plugins/google/main/accounts'
import { googleCapabilities, GOOGLE_NAMESPACES } from '../src/plugins/google/main/capabilities'
import type { GoogleData } from '../src/plugins/google/main/data'
import type { ScheduledSends } from '../src/plugins/google/main/scheduled-send'
import { sendQuestion } from '../src/plugins/google/main/send-question'
import { SEED_CONTRIBUTIONS, seedVault } from './helpers/seed'

const REMOTE = 'owner/repo'
const SETTINGS = '.claude/settings.json'
const LOCAL = '.claude/settings.local.json'
const GATE = '.claude/hooks/google-send-gate.mjs'

const SEND = ['google', 'send', '--draft', 'd1']
const SCHEDULE = [...SEND, '--at', '2026-12-25T10:00', '--zone', 'UTC', '--to', 'ada@syv.ai']
const REPLY = ['google', 'reply', 't1']
const RESPOND = ['google', 'respond', 'e1', '--yes']
const API = ['google', 'api', 'POST', 'gmail/v1/users/me/drafts/send', '--body', '{"id":"d1"}']

let dir: string
let root: string
let configDir: string
let server: BridgeServer
let machine: CliEndpoint
let host: CapabilityHost
let agent: { asks: string; unasked: string }
let sent: string[]

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'holi-send-question-')))
  root = join(dir, 'vault')
  configDir = join(dir, 'config')
  await mkdir(root)
  await mkdir(configDir)
  await promisify(execFile)('git', ['init', '-q', root])
  await seedVault(root)
  sent = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      if ((init?.method ?? 'GET') !== 'GET') sent.push('request')
      return new Response(JSON.stringify({ id: 'e1', attendees: [{ self: true }], messages: [] }))
    }),
  )
  const session = { accountSub: 'sub', getAccessToken: async () => 'token' }
  const registry = createCapabilityRegistry()
  registry.register(['agent'], {
    'agent.wiredHook': cap({
      doors: ['ui'],
      params: wiredHookParams,
      run: (_ctx, hook) => wiredHook(root, configDir, hook),
    }),
  })
  registry.register(
    GOOGLE_NAMESPACES,
    googleCapabilities({
      accounts: {
        sessionFor: async () => session,
        bindingFor: async () => ({ session, revision: 'r', isCurrent: () => true }),
      } as unknown as GoogleAccountsManager,
      dataFor: async () => null,
      dataForSession: () =>
        ({
          sendMail: async () => {
            sent.push('mail')
            return { id: 'm1' }
          },
        }) as unknown as GoogleData,
      scheduledSends: {
        leaving: async (_sub: string, _draft: string, _how: string, work: () => unknown) => work(),
        schedule: async () => {
          sent.push('scheduled')
          return { id: 's1', to: [], cc: [], bcc: [], sendAt: 0, zone: 'UTC', state: 'scheduled' }
        },
      } as unknown as ScheduledSends,
      sendQuestion: sendQuestion(async (name, params) => {
        const { value } = await host.dispatch({ door: 'ui', remote: REMOTE, name, params })
        return value
      }),
      settings: {
        read: async () => ({ calendars: {}, imageSenders: [], imagesFromAllSenders: false }),
        write: async () => {},
      },
    }),
  )
  host = createCapabilityHost({
    registry,
    rootFor: async () => root,
    get: () => null,
    core: noCoreServices,
    pluginEnabled: async () => true,
    claims: async () => [],
    scan: async () => emptyVaultSnapshot(),
  })
  server = createBridgeServer({
    log: () => {},
    cli: {
      dispatch: host.dispatch,
      commands: (remote) => registry.commands(remote),
      rootFor: async () => root,
      machine: {
        token: () => machine.token,
        resolveTarget: async () => ({ remote: REMOTE, root, live: true }),
      },
    },
  })
  await server.start()
  machine = await publishCliEndpoint(join(dir, 'cli-endpoint.json'), server.port()!)
  const tokenOf = async (binDir: string) =>
    JSON.parse(await readFile(join(binDir, '../cli-endpoint.json'), 'utf8')).token as string
  const clis = createVaultCliInstallations(dir, server, process.execPath)
  agent = {
    asks: await tokenOf(await clis.forRemote(REMOTE)),
    unasked: await tokenOf(await clis.forRemote(REMOTE, false)),
  }
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await server.stop()
  await rm(dir, { recursive: true, force: true })
})

async function holi(argv: string[], token = agent.asks): Promise<{ status: number; body: string }> {
  const form = new URLSearchParams([
    ...argv.map((word) => ['argv', word]),
    ['cwd', root],
    ['stdin', 'Hello'],
  ])
  const { request } = await import('node:http')
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port()!,
        path: '/cli',
        method: 'POST',
        headers: { 'x-holi-cli-token': token },
      },
      (res) => {
        let body = ''
        res.on('data', (chunk: Buffer) => (body += chunk.toString()))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    req.end(form.toString())
  })
}

async function refused(argv: string[], token?: string): Promise<string> {
  const { status, body } = await holi(argv, token)
  expect({ status, sent, body }).toMatchObject({ status: 422, sent: [] })
  expect(body).toContain('FORBIDDEN')
  return body
}

const write = (rel: string, text: string) => writeFile(join(root, rel), text)

async function settings(change: (value: Record<string, any>) => void, rel = SETTINGS) {
  const value = JSON.parse(await readFile(join(root, SETTINGS), 'utf8')) as Record<string, any>
  change(value)
  await write(rel, JSON.stringify(value))
}

const gateHook = (value: Record<string, any>) =>
  value.hooks.PreToolUse.find((group: { matcher: string }) => group.matcher === 'Bash').hooks[0]

const unwire = (value: Record<string, any>) => {
  value.hooks.PreToolUse = []
}

describe('in a vault where the question is in place', () => {
  it.each([
    ['send', SEND],
    ['send later', SCHEDULE],
    ['reply', REPLY],
    ['respond', RESPOND],
    ['api', API],
  ])('%s passes the check for an agent and for a terminal', async (_name, argv) => {
    for (const token of [agent.asks, machine.token])
      expect((await holi(argv, token)).body).not.toContain('FORBIDDEN')
  })

  it('an agent without a question is refused, and may still read and prepare', async () => {
    for (const argv of [SEND, SCHEDULE, REPLY, RESPOND, API]) await refused(argv, agent.unasked)
    const read = ['google', 'api', 'GET', 'gmail/v1/users/me/drafts']
    const draft = ['google', 'draft', '--to', 'ada@syv.ai', '--subject', 'Hi']
    for (const argv of [read, draft]) expect((await holi(argv, agent.unasked)).status).toBe(200)
  })

  it('the hook counts from the local settings file and through a link out of the vault', async () => {
    await settings(() => {}, LOCAL)
    await settings(unwire)
    expect((await holi(SEND)).status).toBe(200)
    await rename(join(root, '.claude'), join(dir, 'elsewhere'))
    await symlink(join(dir, 'elsewhere'), join(root, '.claude'))
    expect((await holi(SEND)).status).toBe(200)
  })
})

it('an early shipped hook counts for mail, and an update covers the rest', async () => {
  const early = fileURLToPath(
    new URL('./fixtures/google-send-gate.2026-10-01.txt', import.meta.url),
  )
  await write(GATE, await readFile(early, 'utf8'))
  expect((await holi(SEND)).status).toBe(200)
  sent.length = 0
  await refused(RESPOND)
  await refused(API)
  await updateShipped(root, SEED_CONTRIBUTIONS)
  expect((await holi(RESPOND)).body).not.toContain('FORBIDDEN')
})

describe('while the question is not in place', () => {
  const states: [string, string, () => Promise<unknown>][] = [
    ['the hook is not wired', SETTINGS, () => settings(unwire)],
    ['there are no settings', SETTINGS, () => rm(join(root, SETTINGS))],
    ['the settings are damaged', SETTINGS, () => write(SETTINGS, '{')],
    ['the local settings are damaged', LOCAL, () => write(LOCAL, '[]')],
    ['hooks are off', LOCAL, () => write(LOCAL, '{"disableAllHooks":true}')],
    [
      "hooks are off in the agent's own settings",
      'settings.json',
      () => writeFile(join(configDir, 'settings.json'), '{"disableAllHooks":true}'),
    ],
    [
      'the wired command is another one',
      SETTINGS,
      () => settings((value) => (gateHook(value).command += ' || true')),
    ],
    [
      'the wired hook has an option of its own',
      SETTINGS,
      () => settings((value) => (gateHook(value).async = true)),
    ],
    ['the script is missing', GATE, () => rm(join(root, GATE))],
    ['the script is not one Holi shipped', GATE, () => write(GATE, 'process.exit(0)\n')],
    [
      'a settings link and the local file lead nowhere Holi follows',
      SETTINGS,
      async () => {
        for (const rel of [SETTINGS, LOCAL]) {
          await writeFile(join(dir, 'out.json'), '{}')
          await rm(join(root, rel), { force: true })
          await symlink(join(dir, 'out.json'), join(root, rel))
        }
      },
    ],
  ]

  it.each(states)('%s: refused, and the file is named', async (_state, file, make) => {
    await make()
    for (const argv of [SEND, SCHEDULE, REPLY, RESPOND, API])
      expect(await refused(argv)).toContain(file)
    await refused(SEND, machine.token)
  })

  it('a person sends and schedules from Mail', async () => {
    await rm(join(root, '.claude'), { recursive: true })
    const account = { expectedAccountSub: 'sub' }
    const ui = (name: string, params: unknown) =>
      host.dispatch({ door: 'ui', remote: REMOTE, name, params })
    await ui('google.send', {
      ...account,
      draftId: 'd1',
      mail: { to: ['ada@syv.ai'], subject: 'Hi', body: 'Hello' },
    })
    await ui('google.scheduleSend', { ...account, draftId: 'd1', sendAt: Date.now() + 60_000 })
    expect(sent).toEqual(['mail', 'scheduled'])
  })

  it('an update wires the hook again', async () => {
    await settings(unwire)
    await refused(SEND)
    await updateShipped(root, SEED_CONTRIBUTIONS)
    expect((await holi(SEND)).status).toBe(200)
  })
})

it('a check that cannot answer refuses', async () => {
  const ask = sendQuestion(async () => {
    throw new Error('stopped')
  })
  await expect(ask({ asks: true }, 'send')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ask({}, 'send')).rejects.toMatchObject({ code: 'FORBIDDEN' })
})
