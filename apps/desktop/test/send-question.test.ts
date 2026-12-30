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
import type { AcceptsSettings } from '../src/plugins/agent/main/claude/doctor'
import { wiredHook, wiredHookParams } from '../src/plugins/agent/main/claude/wired-hook'
import type { GoogleAccountsManager } from '../src/plugins/google/main/accounts'
import { googleCapabilities, GOOGLE_NAMESPACES } from '../src/plugins/google/main/capabilities'
import type { GoogleData } from '../src/plugins/google/main/data'
import type { ScheduledSends } from '../src/plugins/google/main/scheduled-send'
import { sendQuestion } from '../src/main/plugin-api'
import { SEED_CONTRIBUTIONS, seedVault } from './helpers/seed'

const REMOTE = 'owner/repo'
const SETTINGS = '.claude/settings.json'
const LOCAL = '.claude/settings.local.json'
const GATE = '.claude/hooks/google-send-gate.mjs'

const EARLY = fileURLToPath(new URL('./fixtures/google-send-gate.2026-10-01.txt', import.meta.url))

const SEND = ['google', 'send', '--to', 'ada@syv.ai', '--subject', 'Hello', '--account', 'sub']
const REVIEW = 'a'.repeat(64)
const SCHEDULE = [
  'google',
  'send',
  '--draft',
  'd1',
  '--fingerprint',
  REVIEW,
  '--account',
  'sub',
  '--at',
  '2026-12-25T10:00',
  '--zone',
  'UTC',
  '--to',
  'ada@syv.ai',
]
const REPLY = ['google', 'reply', 't1', '--fingerprint', REVIEW, '--account', 'sub']
const RESPOND = ['google', 'respond', 'e1', '--yes', '--fingerprint', REVIEW, '--account', 'sub']
const API = ['google', 'api', 'POST', 'gmail/v1/users/me/drafts/send', '--body', '{"id":"d1"}']

let dir: string
let root: string
let configDirs: { holi: string; person: string }
let server: BridgeServer
let machine: CliEndpoint
let host: CapabilityHost
let agent: { asks: string; unasked: string }
let sent: string[]
let accepts: ReturnType<typeof vi.fn<AcceptsSettings>>

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'holi-send-question-')))
  root = join(dir, 'vault')
  configDirs = { holi: join(dir, 'config'), person: join(dir, 'person') }
  await mkdir(root)
  for (const configDir of Object.values(configDirs)) await mkdir(configDir)
  await git('init', '-q')
  await seedVault(root)
  sent = []
  accepts = vi.fn<AcceptsSettings>(async () => false)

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
      run: (_ctx, hook) => wiredHook(root, configDirs, hook, accepts),
    }),
  })
  registry.register(
    GOOGLE_NAMESPACES,
    googleCapabilities({
      accounts: {
        list: () => [{ sub: 'sub', email: 'ada@syv.ai' }],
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
  const asks = await clis.forRemote(REMOTE)
  const unasked = await clis.forRemote(REMOTE, false)
  agent = { asks: await tokenOf(asks), unasked: await tokenOf(unasked) }
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await server.stop()
  await rm(dir, { recursive: true, force: true })
})

const git = (...args: string[]) =>
  promisify(execFile)('git', [
    '-C',
    root,
    '-c',
    'user.name=Ada Holm',
    '-c',
    'user.email=ada@syv.ai',
    ...args,
  ])

async function holi(
  argv: string[],
  token = agent.asks,
  { cwd = root, inQuery = false, answer = '' } = {},
): Promise<{ status: number; body: string }> {
  const form = new URLSearchParams([
    ...argv.map((word) => ['argv', word]),
    ['cwd', cwd],
    ['stdin', 'Hello'],
    ['answer', answer],
  ])
  const { request } = await import('node:http')
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port()!,
        path: inQuery ? `/cli?t=${token}` : '/cli',
        method: 'POST',
        headers: inQuery ? {} : { 'x-holi-cli-token': token },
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

async function refused(...call: Parameters<typeof holi>): Promise<string> {
  const { status, body } = await holi(...call)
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

const nextStep = (body: string) => body.split('\nnext: ')[1]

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
    await refused(SEND, agent.unasked, { inQuery: true })
    const read = ['google', 'api', 'GET', 'gmail/v1/users/me/drafts']
    const draft = ['google', 'draft', '--to', 'ada@syv.ai', '--subject', 'Hi']
    for (const argv of [read, draft]) expect((await holi(argv, agent.unasked)).status).toBe(200)
  })

  it('a command the person said yes to passes once, whatever the vault files say', async () => {
    await settings(unwire)
    const yes = (argv: string[]) => server.acceptOnce(REMOTE, { argv, stdin: 'Hello' })
    for (const token of [agent.asks, machine.token])
      await refused(SEND, token, { answer: yes(SEND) })
    await refused(SEND, agent.unasked, { answer: yes(REPLY) })
    const answer = yes(SEND)
    expect((await holi(SEND, agent.unasked, { answer })).status).toBe(200)
    sent = []
    await refused(SEND, agent.unasked, { answer })
  })

  it('settings the agent accepts count, also ones Holi does not know', async () => {
    await settings((value) => {
      Object.assign(value, { somethingNew: { a: 1 }, model: 'opus', disableAllHooks: true })
      Object.assign(value.permissions, {
        defaultMode: 'plan',
        somethingNew: 1,
        ask: ['not a rule'],
      })
      value.hooks.SomethingNew = 'x'
      value.hooks.PreToolUse.push({ hooks: [{ type: 'command', command: 'true', timeout: 5 }] })
    })
    await write(LOCAL, '{"disableAllHooks":false}')
    await writeFile(join(configDirs.holi, 'settings.json'), '{')
    expect((await holi(SEND)).status).toBe(200)
  })

  const guard = (hook: object, group: object = {}) => ({
    hooks: { PermissionRequest: [{ ...group, hooks: [hook] }] },
  })
  const command = { type: 'command', command: 'true' }

  it.each<[string, Record<string, any>]>([
    ['an mcp_tool hook', guard({ type: 'mcp_tool', server: 'a', tool: 'b' })],
    ['an http hook', guard({ type: 'http', url: 'https://example.com' }, { matcher: 'Bash' })],
    ['a prompt hook', guard({ type: 'prompt', prompt: 'x' })],
    ['a hook with a timeout', guard({ ...command, timeout: 0.5 })],
    ['the auto mode', { permissions: { defaultMode: 'auto' } }],
    ['the bypass mode', { permissions: { defaultMode: 'bypassPermissions' } }],
    ['more folders', { permissions: { additionalDirectories: ['../a'] } }],
    ['a permission flag', { permissions: { denyInsteadOfPrompting: true } }],
    ['a mode turned off', { permissions: { disableAutoMode: 'disable' } }],
    ['a sandbox', { sandbox: { enabled: true } }],
    ['no attribution', { attribution: false }],
    ['a null where one is allowed', { enableWorkflows: null, feedbackDrafts: null }],
  ])('%s passes without asking Claude Code', async (_name, more) => {
    await settings((value) => {
      for (const [key, part] of Object.entries(more))
        value[key] = part !== null && typeof part === 'object' ? { ...value[key], ...part } : part
    })
    expect((await holi(SEND)).status).toBe(200)
    expect(accepts).not.toHaveBeenCalled()
  })

  it.each([
    ['rejected', '{"permissions":{"ask":null}}'],
    ['rejected, with hooks on', '{"verbose":"x","disableAllHooks":false}'],
    ['no object', '[]'],
    ['damaged', '{'],
  ])('a local settings file that is %s counts as absent', async (_name, text) => {
    await write(LOCAL, text)
    expect((await holi(SEND)).status).toBe(200)
  })

  it('a local settings file that is a folder counts as absent', async () => {
    await rm(join(root, LOCAL), { force: true })
    await mkdir(join(root, LOCAL))
    expect((await holi(SEND)).status).toBe(200)
  })

  it('a value the list does not know passes when Claude Code accepts the file', async () => {
    await settings((value) => (value.verbose = 'x'))
    const text = await readFile(join(root, SETTINGS), 'utf8')
    await refused(SEND)
    accepts.mockImplementation(async (file, asked) => file === SETTINGS && asked === text)
    expect((await holi(SEND)).status).toBe(200)
    accepts.mockRejectedValue(new Error('timed out'))
    sent.length = 0
    await refused(SEND)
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

describe('where the agent runs', () => {
  it('a session Holi started counts from every folder in the vault, and from no other', async () => {
    const nested = join(root, 'nested')
    const other = join(dir, 'other')
    for (const repo of [nested, other]) await promisify(execFile)('git', ['init', '-q', repo])
    for (const cwd of [join(root, '.claude'), nested])
      expect((await holi(SEND, agent.asks, { cwd })).status).toBe(200)
    sent.length = 0
    for (const cwd of [dir, other, join(root, 'gone')])
      expect(await refused(SEND, agent.asks, { cwd })).toContain(root)
  })

  it('a folder whose checkout git cannot tell is refused', async () => {
    await rename(join(root, '.git'), join(dir, 'git'))
    await refused(SEND, agent.asks, { cwd: join(root, '.claude') })
  })

  it('any other session counts only from the folder of the vault itself', async () => {
    const link = join(dir, 'link')
    await symlink(root, link)
    expect((await holi(SEND, machine.token, { cwd: link })).status).toBe(200)
    sent.length = 0
    for (const cwd of [join(root, '.claude'), dir])
      expect(await refused(SEND, machine.token, { cwd })).toContain(root)
  })

  it('another worktree of the vault has settings of its own', async () => {
    await git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'start')
    for (const cwd of [join(root, '.claude/worktrees/a'), join(dir, 'b')]) {
      await git('worktree', 'add', '-q', '--detach', cwd)
      for (const token of [agent.asks, machine.token])
        expect(await refused(SEND, token, { cwd })).toContain(root)
    }
    expect((await holi(SEND)).status).toBe(200)
  })
})

describe('what counts as the script Holi shipped', () => {
  it('refuses a UTF-16 hook that Node cannot execute', async () => {
    const script = await readFile(join(root, GATE), 'utf8')
    await writeFile(join(root, GATE), '\ufeff' + script, 'utf16le')
    await refused(SEND)
  })

  it('keeps linked hook contents out of the UI response', async () => {
    const outside = join(dir, 'private.txt')
    await writeFile(outside, 'private hook contents')
    await rm(join(root, GATE))
    await symlink(outside, join(root, GATE))
    const { value } = await host.dispatch({
      door: 'ui',
      remote: REMOTE,
      name: 'agent.wiredHook',
      params: {
        event: 'PreToolUse',
        matcher: 'Bash',
        script: 'google-send-gate',
        inHoliSession: true,
        cwd: root,
        since: '8d03e95347ca9bbbf439c928fb2a69ce5789245d5988bad053aa37c877741067',
      },
    })
    expect(JSON.stringify(value)).not.toContain('private hook contents')
  })

  it.each([
    ['Windows line ends', (text: string) => text.replaceAll('\n', '\r\n')],
    ['no newline at its end', (text: string) => text.trimEnd()],
  ])('one with %s, which an update leaves or replaces', async (_name, change) => {
    const current = await readFile(join(root, GATE), 'utf8')
    await write(GATE, change(current))
    expect((await holi(RESPOND)).body).not.toContain('FORBIDDEN')
    sent.length = 0
    await write(GATE, change(await readFile(EARLY, 'utf8')))
    await refused(RESPOND)
    await updateShipped(root, SEED_CONTRIBUTIONS)
    expect(await readFile(join(root, GATE), 'utf8')).toBe(current)
  })

  it('one of a newer Holi is refused with another step than an edited one', async () => {
    const current = await readFile(join(root, GATE), 'utf8')
    await write(GATE, `${current}\n`)
    const edited = nextStep(await refused(SEND))
    const newer = current.replace(/(?<=^\/\/ holi-revision: )\d+$/m, '9999')
    expect(newer).not.toBe(current)
    await write(GATE, `${newer}\n`)
    const update = nextStep(await refused(SEND))
    expect(update).not.toBe(edited)
    await settings((value) => (gateHook(value).command += ' --newer'))
    expect(nextStep(await refused(SEND))).toBe(update)
  })
})

it('an early shipped hook counts for mail, and an update covers the rest', async () => {
  await write(GATE, await readFile(EARLY, 'utf8'))
  expect((await holi(SEND)).status).toBe(200)
  expect((await holi(REPLY)).body).not.toContain('FORBIDDEN')
  sent.length = 0
  await refused(RESPOND)
  await refused(API)
  await updateShipped(root, SEED_CONTRIBUTIONS)
  expect((await holi(RESPOND)).body).not.toContain('FORBIDDEN')
})

it('generic mail send requires the latest shipped consent gate', async () => {
  const ask = sendQuestion(async (name, params) => {
    const { value } = await host.dispatch({ door: 'ui', remote: REMOTE, name, params })
    return value
  })
  const caller = { asks: true, inHoliSession: true, cwd: root }
  await expect(ask({ caller }, 'mail.send')).resolves.toBeUndefined()
  await write(GATE, await readFile(EARLY, 'utf8'))
  await expect(ask({ caller }, 'mail.send')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ask({ caller }, 'mail.send')).rejects.toMatchObject({
    next: expect.stringContaining('holi mail draft'),
  })
})

describe('while the question is not in place', () => {
  const update = () => updateShipped(root, SEED_CONTRIBUTIONS)
  const noLocal = () => rm(join(root, LOCAL), { force: true })
  const takeOutHook = async () => {
    await settings(unwire)
    await update()
  }
  const fromHistory = async () => {
    await git('checkout', 'HEAD', '--', GATE)
    await update()
  }
  const setting = (change: (value: Record<string, any>) => void, undo: typeof change) =>
    [() => settings(change), () => settings(undo)] as const

  const states: [
    state: string,
    file: string,
    make: () => Promise<unknown>,
    fix: () => Promise<unknown>,
  ][] = [
    ['the hook is not wired', SETTINGS, () => settings(unwire), update],
    ['there are no settings', SETTINGS, () => rm(join(root, SETTINGS)), update],
    [
      'the hook has a wider matcher',
      SETTINGS,
      () =>
        settings((value) => {
          for (const group of value.hooks.PreToolUse) group.matcher += '|Edit'
        }),
      update,
    ],
    [
      'the settings are damaged',
      SETTINGS,
      () => write(SETTINGS, '{'),
      async () => {
        await write(SETTINGS, '{}')
        await update()
      },
    ],
    [
      'damaged local settings may turn hooks off',
      LOCAL,
      () => write(LOCAL, '{"disableAllHooks":true,}'),
      noLocal,
    ],
    [
      'local settings the agent may reject turn hooks off',
      LOCAL,
      () => write(LOCAL, '{"disableAllHooks":true,"verbose":"x"}'),
      noLocal,
    ],
    [
      'the settings have an unknown permission mode',
      'permissions.defaultMode',
      ...setting(
        (value) => (value.permissions.defaultMode = 'yolo'),
        (value) => delete value.permissions.defaultMode,
      ),
    ],
    [
      'the settings have a rule list that is no list',
      'permissions.deny',
      ...setting(
        (value) => (value.permissions.deny = 'WebFetch'),
        (value) => delete value.permissions.deny,
      ),
    ],
    [
      'the settings have a hook without a command',
      'hooks.PermissionRequest',
      ...setting(
        (value) => (value.hooks.PermissionRequest = [{ hooks: [{ type: 'command' }] }]),
        (value) => delete value.hooks.PermissionRequest,
      ),
    ],
    [
      'the settings have a number written as text',
      'cleanupPeriodDays',
      ...setting(
        (value) => (value.cleanupPeriodDays = '30'),
        (value) => (value.cleanupPeriodDays = 30),
      ),
    ],
    [
      'the hook is only in local settings the agent rejects',
      LOCAL,
      async () => {
        await settings((value) => (value.verbose = 'x'), LOCAL)
        await settings(unwire)
      },
      async () => {
        const text = await readFile(join(root, LOCAL), 'utf8')
        await write(LOCAL, text.replace('"verbose":"x"', '"verbose":true'))
      },
    ],
    ['hooks are off', LOCAL, () => write(LOCAL, '{"disableAllHooks":true}'), noLocal],
    [
      'the wired command is another one',
      SETTINGS,
      () => settings((value) => (gateHook(value).command += ' || true')),
      takeOutHook,
    ],
    [
      'the wired hook has an option of its own',
      SETTINGS,
      () => settings((value) => (gateHook(value).async = true)),
      takeOutHook,
    ],
    ['the script is missing', GATE, () => rm(join(root, GATE)), fromHistory],
    [
      'the script is not one Holi shipped',
      GATE,
      () => write(GATE, 'process.exit(0)\n'),
      fromHistory,
    ],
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
      async () => {
        await noLocal()
        await rm(join(root, SETTINGS))
        await write(SETTINGS, '{}')
        await update()
      },
    ],
  ]

  it.each(states)(
    '%s: refused, what is wrong is named, and it can be put right',
    async (_state, named, make, fix) => {
      await git('add', '-f', '.claude')
      await git('commit', '-q', '--no-verify', '-m', 'start')
      await make()
      for (const argv of [SEND, SCHEDULE, REPLY, RESPOND, API])
        expect(await refused(argv)).toContain(named)
      await refused(SEND, machine.token)
      await fix()
      expect((await holi(SEND)).status).toBe(200)
    },
  )

  it.each<[string, Record<string, any>]>([
    ['permissions.additionalDirectories', { permissions: { additionalDirectories: [1] } }],
    ...[
      'blockReadsOutsideWorkingDirectories',
      'blockWritesOutsideWorkingDirectories',
      'denyInsteadOfPrompting',
      'disableAutoMode',
      'disableBypassPermissionsMode',
    ].map((flag): [string, Record<string, any>] => [
      `permissions.${flag}`,
      { permissions: { [flag]: 'x' } },
    ]),
    ['hooks.PreToolUse', { hooks: { PreToolUse: [{ matcher: 1, hooks: [] }] } }],
    [
      'hooks.PermissionRequest',
      {
        hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: 'a', timeout: 0 }] }] },
      },
    ],
    ['sandbox', { sandbox: true }],
    ['promptSuggestionEnabled', { promptSuggestionEnabled: 'false' }],
    ['timeZone', { timeZone: null }],
  ])('a value of %s that Claude Code rejects', async (named, more) => {
    await settings((value) => {
      for (const [key, part] of Object.entries(more)) {
        if (key === 'hooks' && part.PreToolUse) value.hooks.PreToolUse.push(...part.PreToolUse)
        else value[key] = typeof part === 'object' && part ? { ...value[key], ...part } : part
      }
    })
    expect(await refused(SEND)).toContain(named)
    expect(accepts).toHaveBeenCalledOnce()
  })

  it("hooks off in the agent's own settings: refused with its path, where that agent reads it", async () => {
    for (const [token, own, other] of [
      [agent.asks, configDirs.holi, machine.token],
      [machine.token, configDirs.person, agent.asks],
    ] as const) {
      const path = join(own, 'settings.json')
      await writeFile(path, '{"disableAllHooks":true}')
      expect(await refused(SEND, token)).toContain(path)
      expect((await holi(SEND, other)).status).toBe(200)
      await rm(path)
      sent.length = 0
    }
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
  const caller = { asks: true, inHoliSession: true, cwd: root }
  await expect(ask({ caller }, 'send')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ask({}, 'send')).rejects.toMatchObject({ code: 'FORBIDDEN' })
})
