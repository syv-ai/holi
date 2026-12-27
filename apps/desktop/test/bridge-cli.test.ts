import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentCapabilities } from '../src/plugins/agent/main/host/capabilities'
import { appsCapabilities, storeCapabilities } from '../src/plugins/apps/main/capabilities'
import { installHoliCli, resolveArgv } from '../src/main/bridge/cli'
import { windowsClient } from '../src/main/bridge/cli-windows'
import { JOB_ENV } from '../src/main/bridge/env-file'
import { publishCliEndpoint, type CliEndpoint } from '../src/main/bridge/cli-endpoint'
import { createActivityLog } from '../src/main/activity/log'
import { logsCapabilities } from '../src/main/capabilities/logs-caps'
import { createBridgeServer, type BridgeServer } from '../src/main/bridge/server'
import { SPILL_BYTES } from '../src/main/bridge/spill'
import { OUT_DIR } from '../src/main/vault/out-files'
import { CapabilityError, NEXT_STEP } from '../src/main/capabilities/error'
import { createCapabilityHost } from '../src/main/capabilities/dispatch'
import {
  cap,
  createCapabilityRegistry,
  type AnyCapability,
} from '../src/main/capabilities/registry'
import { noCoreServices } from '../src/main/capabilities/services'
import { vaultCapabilities } from '../src/main/capabilities/vault-caps'
import { pdfCapabilities } from '../src/plugins/pdf/main/capabilities'
import { taskCapabilities } from '../src/plugins/tasks/main/capabilities'
import { bridgeLines, writeVaultEnv } from './helpers/bridge-env'

const execFileAsync = promisify(execFile)

async function run(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input = '',
  cwd = dir,
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const child = execFileAsync(bin, args, { env, cwd })
    child.child.stdin?.end(input)
    const { stdout, stderr } = await child
    return { stdout, stderr, code: 0 }
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; code?: number }
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', code: e.code ?? 1 }
  }
}

type Called = (name: string, params: Record<string, string>) => Promise<{ text: string }>

function recording(
  called: Called,
  caller?: (name: string, value: unknown) => void,
): Record<string, AnyCapability> {
  const real: Record<string, AnyCapability> = {
    ...vaultCapabilities({
      updateSkills: async () => ({ summary: '', conflicts: null }),
      pendingSkills: async () => [],
      open: () => {},
      screenshot: async () => new Uint8Array(),
    }),
    ...appsCapabilities({
      events: { emit: () => {} },
      appDoor: () => {
        throw new Error('no app door here')
      },
      grants: { status: async () => ({ codeHash: '', affordances: [] }), grant: async () => true },
      previews: { read: async () => null, save: async () => true, forget: async () => {} },
      previewPlacements: new Map(),
      capture: async () => null,
      issueFrameLease: () => ({ token: '', nonce: '' }),
      releaseFrameLease: () => true,
    }),
    ...storeCapabilities(),
    ...taskCapabilities({ today: () => '2026-09-30' }),
    ...pdfCapabilities({
      signatures: { read: async () => '[]', write: async () => {} },
      typst: async () => null,
      diagrams: async () => [],
    }),
    ...agentCapabilities({
      sessions: {} as never,
      terminals: {} as never,
      liveRemote: () => null,
      commitNow: async () => null,
    }),
    ...logsCapabilities(createActivityLog()),
  }
  return Object.fromEntries(
    Object.entries(real).map(([name, entry]) => [
      name,
      {
        ...entry,
        params: (raw: unknown) => raw,
        run: (ctx, p) => {
          caller?.(name, ctx.caller)
          return called(name, p)
        },
        cliValue: (result) => result,
        text: (r: { text: string }) => r.text,
      },
    ]),
  )
}

let dir: string
let bin: string
let server: BridgeServer
let endpoint: CliEndpoint | undefined
let env: NodeJS.ProcessEnv
let capability: ReturnType<typeof vi.fn<Called>>

function bridge(table: Record<string, AnyCapability>, namespaces: string[]): BridgeServer {
  const registry = createCapabilityRegistry()
  registry.register(namespaces, table)
  return createBridgeServer({
    log: () => {},
    cli: {
      dispatch: createCapabilityHost({
        registry,
        rootFor: async () => dir,
        get: (_remote) => null,
        core: noCoreServices,
        pluginEnabled: async () => true,
        claims: async () => [],
      }).dispatch,
      commands: (remote) => registry.commands(remote),
      rootFor: async () => dir,
      machine: {
        token: () => endpoint?.token ?? '',
        listVaults: async () => [{ remote: 'owner/repo', name: 'repo', live: true }],
        resolveTarget: async (selector, cwd) => {
          const root = await realpath(dir)
          const physicalCwd = cwd === null ? null : await realpath(cwd).catch(() => cwd)
          const fromCwd = physicalCwd === null ? null : relative(root, physicalCwd)
          const cwdMatches =
            physicalCwd !== null &&
            isAbsolute(physicalCwd) &&
            (fromCwd === '' ||
              (fromCwd !== '..' && !fromCwd.startsWith(`..${sep}`) && !isAbsolute(fromCwd)))
          return (selector === null && !cwdMatches) ||
            (selector !== null && selector.toLowerCase() !== 'owner/repo')
            ? null
            : { remote: 'owner/repo', root, live: true }
        },
      },
    },
  })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-cli-'))
  bin = await installHoliCli(dir)
  capability = vi.fn<Called>((name, params) =>
    params.id === 'gone'
      ? Promise.reject(new Error('no such record'))
      : Promise.resolve({ name, params, text: `${name} ok` }),
  )
  const table = recording(capability)
  server = bridge(table, [...new Set(Object.keys(table).map((n) => n.split('.')[0]!))])
  await startBridge()
  env = { PATH: process.env.PATH ?? '' }
})

async function startBridge() {
  await server.start()
  endpoint = await publishCliEndpoint(join(dir, 'cli-endpoint.json'), server.port()!)
}

afterEach(async () => {
  await endpoint?.dispose()
  await server.stop()
  await rm(dir, { recursive: true, force: true })
})

describe('the installed script', () => {
  it('is executable', async () => {
    expect((await stat(bin)).mode & 0o777).toBe(0o755)
  })

  it('parses tasks list value options through the real capability spec', () => {
    const registry = createCapabilityRegistry()
    registry.register(['tasks'], taskCapabilities({ today: () => '2026-09-30' }))
    const commands = registry.commands('owner/repo')
    expect(resolveArgv(['tasks', 'list', '--due', 'today'], commands, null)).toMatchObject({
      kind: 'run',
      name: 'tasks.list',
      params: { due: 'today' },
    })
    expect(
      resolveArgv(['tasks', 'list', '--assignee', 'Ada', '--open'], commands, null),
    ).toMatchObject({
      kind: 'run',
      name: 'tasks.list',
      params: { assignee: 'Ada', open: 'true' },
    })
    expect(
      resolveArgv(
        ['tasks', 'list', '--due', 'today', '--assignee', 'Ada', '--open'],
        commands,
        null,
      ),
    ).toMatchObject({
      kind: 'run',
      name: 'tasks.list',
      params: { due: 'today', assignee: 'Ada', open: 'true' },
    })
  })
})

describe('when Holi is not running', () => {
  it('exits non-zero with a sentence a human can read', async () => {
    await endpoint?.dispose()
    endpoint = undefined
    await writeVaultEnv(dir, bridgeLines(server.port()!, server.tokenForVault('owner/repo')))
    const res = await run(bin, ['apps', 'open', 'retro'], env)
    expect(res.code).toBe(1)
    expect(res.stderr).toMatch(/holi: Holi is not running/)
  })

  it('finds the vault from a folder inside it, and nothing outside one', async () => {
    await mkdir(join(dir, 'Notes/deep'), { recursive: true })
    expect((await run(bin, ['sync', 'status'], env, '', join(dir, 'Notes/deep'))).code).toBe(0)
    expect((await run(bin, ['sync', 'status'], env, '', tmpdir())).code).toBe(2)
  })

  it('uses the machine endpoint selector rather than vault-local credentials', async () => {
    const selected = await run(bin, ['sync', 'status', '--vault=owner/repo'], env, '', tmpdir())
    expect(selected).toMatchObject({ code: 0, stdout: 'sync.status ok\n' })
    const missing = await run(bin, ['sync', 'status'], env, '', tmpdir())
    expect(missing.code).toBe(2)
    expect(missing.stderr).toContain('target required')
  })

  it('reads the endpoint descriptor, never runs it', async () => {
    await writeFile(join(dir, 'cli-endpoint.json'), `$(touch ${dir}/ran)\n`, { mode: 0o600 })
    const res = await run(bin, ['sync', 'status'], env)
    expect(res.code).toBe(1)
    expect(res.stderr).toContain('CLI endpoint descriptor is malformed')
    await expect(stat(join(dir, 'ran'))).rejects.toThrow()
  })
})

describe('legacy command option grammar', () => {
  it('accepts undeclared value options for commands without strict metadata', () => {
    const legacy = [
      { name: 'google.draft', cli: { args: [], summary: 'draft' } },
      { name: 'google.schedule', cli: { args: [], summary: 'schedule' } },
      { name: 'browser.read', cli: { args: [], summary: 'read' } },
      { name: 'holis.search', cli: { args: ['query', 'words'], summary: 'search' } },
    ]
    for (const [args, command] of [
      [['google', 'draft', '--to', 'ada@example.test', '--subject', 'fixture'], 'google.draft'],
      [
        [
          'google',
          'schedule',
          '--title',
          'fixture',
          '--start',
          '2026-01-01T12:00:00Z',
          '--end',
          '2026-01-01T13:00:00Z',
        ],
        'google.schedule',
      ],
      [['browser', 'read', '--tab', 'fixture'], 'browser.read'],
      [['holis', 'search', 'fixture', 'words', '--since', '30d'], 'holis.search'],
    ] as const) {
      expect(resolveArgv(args, legacy, '')).toMatchObject({ kind: 'run', name: command })
    }
    expect(resolveArgv(['google', 'draft', '--subject=--update'], legacy, '')).toMatchObject({
      kind: 'run',
      params: { subject: '--update' },
    })
    expect(
      resolveArgv(
        ['fixture', 'read', '--all=false'],
        [{ name: 'fixture.read', cli: { args: [], flags: ['all'], summary: 'read' } }],
        '',
      ),
    ).toMatchObject({ kind: 'run', params: { all: 'false' } })
  })
})

describe('usage', () => {
  it('names every command with its summary when called with none, and succeeds', async () => {
    const res = await run(bin, [], env)
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('holi apps open <path>')
    expect(res.stdout).toContain('holi store put <bundle> <collection> <value> [<id>]')
    expect(res.stdout).toContain('holi skills update')
    expect(res.stdout).toContain("a vault PDF's comments")
    expect(res.stdout).toContain('--fields <paths>')
    expect(res.stdout).toContain('--fields <paths> selects comma-separated dotted fields')
  })

  it('answers --help with usage and exit 0, running nothing', async () => {
    for (const args of [['--help'], ['-h'], ['sync', '--help']]) {
      const res = await run(bin, args, env)
      expect(res.code, args.join(' ')).toBe(0)
      expect(res.stdout).toContain('holi apps open <path>')
    }
    const one = await run(bin, ['apps', 'open', '--help'], env)
    expect(one.code).toBe(0)
    expect(one.stdout).toContain('usage: holi apps open <path>')
    expect(one.stdout).not.toContain('holi skills update')
    expect(capability).not.toHaveBeenCalled()
  })

  it('runs bare logs from the generated script with valued filters and specific help', async () => {
    const help = await run(bin, ['logs', '--help'], env)
    expect(help.code).toBe(0)
    expect(help.stdout).toContain('usage: holi logs [--channel <channel>] [--since <since>]')
    const result = await run(bin, ['logs', '--channel', 'google', '--since', '15m', '--json'], env)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('"name": "logs.list"')
    expect(capability).toHaveBeenCalledWith('logs.list', { channel: 'google', since: '15m' })
    const bare = await run(bin, ['logs'], env)
    expect(bare.code).toBe(0)
    expect(bare.stdout).toContain('logs.list ok')
    expect(capability).toHaveBeenLastCalledWith('logs.list', {})
  })

  it('refuses an unknown command rather than doing something adjacent', async () => {
    const res = await run(bin, ['apps', 'delete', 'retro'], env)
    expect(res.code).toBe(2)
    expect(res.stderr).toContain('no such command: apps delete')
    expect(capability).not.toHaveBeenCalled()
  })

  it('rejects invalid field selection before dispatch', async () => {
    for (const args of [
      ['store', 'list', 'T.app', 'items', '--fields', 'bundle'],
      ['store', 'list', 'T.app', 'items', '--json', '--fields', 'bundle,,collection'],
      ['store', 'list', 'T.app', 'items', '--json', '--fields', 'bundle.constructor'],
    ]) {
      expect((await run(bin, args, env)).code, args.join(' ')).toBe(2)
    }
    expect(capability).not.toHaveBeenCalled()
  })

  it('refuses anything before the verb', async () => {
    for (const args of [['--json', 'sync', 'status'], ['sync', '--json', 'status'], ['sync']]) {
      expect((await run(bin, args, env)).code, args.join(' ')).toBe(2)
    }
    expect(capability).not.toHaveBeenCalled()
  })

  it('needs every required argument, and no more', async () => {
    for (const args of [
      ['apps', 'open'],
      ['store', 'list', 'T.app'],
      ['store', 'get', 'T.app', 'items'],
      ['store', 'check'],
      ['vault', 'members', 'all'],
      ['pdf', 'comments', '--all', 'a.pdf'],
    ]) {
      const res = await run(bin, args, env)
      expect(res.code, args.join(' ')).toBe(2)
    }
    expect(capability).not.toHaveBeenCalled()
  })
})

describe('machine vault selector parsing', () => {
  const commands = [
    { name: 'logs.list', cli: { args: [], summary: 'logs', standalone: true } },
    { name: 'holis.search', cli: { args: ['query'], summary: 'search' } },
  ] as const

  it('recognizes standalone selectors while preserving option values and terminators', () => {
    expect(resolveArgv(['logs', '--vault=owner/repo'], commands, null)).toMatchObject({
      kind: 'run',
      vault: 'owner/repo',
    })
    expect(
      resolveArgv(
        ['holis', 'search', '--query', '--vault=not/a-vault', '--vault', 'owner/repo'],
        commands,
        null,
      ),
    ).toMatchObject({
      kind: 'run',
      vault: 'owner/repo',
      params: { query: '--vault=not/a-vault' },
    })
    expect(
      resolveArgv(['holis', 'search', '--', '--vault=not/a-vault'], commands, null),
    ).toMatchObject({
      kind: 'run',
      vault: null,
      params: { query: '--vault=not/a-vault' },
    })
  })
})

describe('JSON field projection usage', () => {
  const commands = [{ name: 'x.call', cli: { args: [], summary: 'call' } }] as const

  it('parses and trims dotted field paths alongside JSON', () => {
    expect(
      resolveArgv(
        ['x', 'call', '--json', '--fields', ' threads.id, threads.subject '],
        commands,
        null,
      ),
    ).toMatchObject({
      kind: 'run',
      json: true,
      fields: [
        ['threads', 'id'],
        ['threads', 'subject'],
      ],
    })
  })

  it('requires JSON and rejects malformed or prototype-sensitive paths', () => {
    for (const args of [
      ['x', 'call', '--fields', 'a'],
      ['x', 'call', '--json', '--fields', ''],
      ['x', 'call', '--json', '--fields', 'a,,b'],
      ['x', 'call', '--json', '--fields', '.a'],
      ['x', 'call', '--json', '--fields', 'a.*'],
      ['x', 'call', '--json', '--fields', 'a[0]'],
      ['x', 'call', '--json', '--fields', '__proto__.polluted'],
      ['x', 'call', '--json', '--fields', 'a.constructor'],
      ['x', 'call', '--json', '--fields', 'a.prototype'],
    ]) {
      expect(resolveArgv(args, commands, null), args.join(' ')).toMatchObject({ kind: 'usage' })
    }
  })
})

describe('a command', () => {
  it('passes a path through verbatim, spaces and all', async () => {
    const res = await run(bin, ['apps', 'open', 'My Apps/my app'], env)
    expect(res.code).toBe(0)
    expect(res.stdout).toBe('apps.open ok\n')
    expect(capability).toHaveBeenCalledWith('apps.open', { path: 'My Apps/my app' })
  })

  it('projects JSON before printing and leaves the capability parameters untouched', async () => {
    capability.mockResolvedValueOnce({ name: 'store.get', params: { id: 't1' }, text: 'ok' })
    const res = await run(
      bin,
      ['store', 'get', 'T.app', 'items', 't1', '--json', '--fields', 'params.id'],
      env,
    )
    expect(res.code).toBe(0)
    expect(JSON.parse(res.stdout)).toEqual({ params: { id: 't1' } })
    expect(capability).toHaveBeenCalledWith('store.get', {
      bundle: 'T.app',
      collection: 'items',
      id: 't1',
    })
  })

  it('preserves Unicode arguments and the option terminator', async () => {
    const res = await run(bin, ['apps', 'open', '--', 'føø/日本語.md'], env)
    expect(res.code).toBe(0)
    expect(capability).toHaveBeenCalledWith('apps.open', { path: 'føø/日本語.md' })
  })

  it('prints JSON with --json, before or after the path', async () => {
    for (const args of [
      ['--json', 'a.pdf'],
      ['a.pdf', '--json'],
    ]) {
      const res = await run(bin, ['pdf', 'comments', ...args], env)
      expect(res.code).toBe(0)
      expect(JSON.parse(res.stdout)).toMatchObject({
        name: 'pdf.comments',
        params: { path: 'a.pdf' },
      })
    }
  })

  it('takes any param as --name value', async () => {
    await run(bin, ['store', 'list', '--collection', 'items', 'T.app'], env)
    expect(capability).toHaveBeenLastCalledWith('store.list', {
      bundle: 'T.app',
      collection: 'items',
    })
  })

  it('puts a value verbatim, with or without an id', async () => {
    const value = '{"title": "a b & c=d"}'
    await run(bin, ['store', 'put', 'My Apps/T.app', 'items', value], env)
    expect(capability).toHaveBeenLastCalledWith('store.put', {
      bundle: 'My Apps/T.app',
      collection: 'items',
      value,
    })
    await run(bin, ['store', 'put', 'T.app', 'items', value, '2026-09-30'], env)
    expect(capability).toHaveBeenLastCalledWith('store.put', {
      bundle: 'T.app',
      collection: 'items',
      id: '2026-09-30',
      value,
    })
  })

  it('maps each spelling to its capability', async () => {
    for (const [args, name] of [
      [['sync', 'status'], 'sync.status'],
      [['agent', 'sessions'], 'agent.sessions'],
      [['vault', 'members'], 'vault.members'],
      [['vault', 'recents'], 'vault.recents'],
      [['skills', 'update'], 'skills.update'],
      [['apps', 'init', 'retro-board'], 'apps.init'],
      [['tasks', 'complete', 'task.rent.md'], 'tasks.complete'],
      [['docs', 'render', 'My notes/a b.md'], 'docs.render'],
      [['store', 'check', 'T.app/data/items/x.json'], 'store.check'],
    ] as const) {
      const res = await run(bin, [...args], env)
      expect(res.code, args.join(' ')).toBe(0)
      expect(res.stdout).toBe(`${name} ok\n`)
    }
  })

  it('puts a refusal on stderr after the command, and exits 1', async () => {
    const res = await run(
      bin,
      ['store', 'delete', 'T.app', 'items', 'gone', '--json', '--fields', 'id'],
      env,
    )
    expect(res.code).toBe(1)
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('holi store delete: no such record\n')
  })

  it('names a refusal code and the next step, the thrower one when it gave one', async () => {
    capability.mockRejectedValueOnce(new CapabilityError('UNAUTHORIZED', 'expired', 'reconnect X'))
    const own = await run(bin, ['store', 'get', 'T.app', 'items', 'a'], env)
    expect(own.code).toBe(1)
    expect(own.stderr).toBe('holi store get: UNAUTHORIZED: expired\nnext: reconnect X\n')

    capability.mockRejectedValueOnce(new CapabilityError('BAD_REQUEST', 'bad id'))
    const generic = await run(bin, ['store', 'get', 'T.app', 'items', 'a'], env)
    expect(generic.stderr).toBe(
      `holi store get: BAD_REQUEST: bad id\nnext: ${NEXT_STEP.BAD_REQUEST}\n` +
        'usage: holi store get <bundle> <collection> <id>\n',
    )
  })
})

describe('an answer too long to print', () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({ id: `t${i}`, subject: 'x'.repeat(40) }))

  it('projects before spill so a reduced answer stays inline', async () => {
    capability.mockResolvedValueOnce({ keep: 'small', discard: 'x'.repeat(SPILL_BYTES * 2) })
    const res = await run(
      bin,
      ['store', 'list', 'T.app', 'items', '--json', '--fields', 'keep'],
      env,
    )
    expect(res.code).toBe(0)
    expect(JSON.parse(res.stdout)).toEqual({ keep: 'small' })
    await expect(readdir(join(dir, OUT_DIR))).rejects.toThrow()
  })

  it('spills when the selected JSON answer remains large', async () => {
    const payload = 'x'.repeat(SPILL_BYTES * 2)
    capability.mockResolvedValueOnce({ keep: payload, discard: 'small' })
    const res = await run(
      bin,
      ['store', 'list', 'T.app', 'items', '--json', '--fields', 'keep'],
      env,
    )
    expect(res.code).toBe(0)
    const notice = JSON.parse(res.stdout) as { spilled: string }
    expect(await readFile(join(dir, notice.spilled), 'utf8')).toBe(
      JSON.stringify({ keep: payload }, null, 2),
    )
  })

  it('is written to a local file under machine state, and the path printed', async () => {
    const text = JSON.stringify(rows)
    expect(Buffer.byteLength(text)).toBeGreaterThan(SPILL_BYTES)
    capability.mockResolvedValueOnce({ text })
    const res = await run(bin, ['store', 'list', 'T.app', 'items'], env)
    expect(res.code).toBe(0)
    const path = /\n {2}(\S+)\n/.exec(res.stdout)?.[1]
    expect(path).toMatch(new RegExp(`^${OUT_DIR}/.*store-list.*\\.local\\.json$`))
    expect(res.stdout).toContain('a JSON array of 400 items, each with keys id, subject')
    expect(await readFile(join(dir, path!), 'utf8')).toBe(text)
  })

  it('stays JSON when asked for --json, so it still parses', async () => {
    capability.mockResolvedValueOnce({ text: JSON.stringify(rows) })
    const res = await run(bin, ['store', 'list', 'T.app', 'items', '--json'], env)
    expect(res.code).toBe(0)
    const notice = JSON.parse(res.stdout) as { spilled: string; bytes: number; shape: string }
    expect(notice.spilled).toMatch(new RegExp(`^${OUT_DIR}/.*store-list.*\\.local\\.json$`))
    const written = await readFile(join(dir, notice.spilled), 'utf8')
    expect(notice.bytes).toBe(Buffer.byteLength(written))
    expect(notice.shape).toMatch(/^a JSON object with keys /)
  })

  it('keeps only the newest spills', async () => {
    const text = JSON.stringify(rows)
    for (let i = 0; i < 52; i++) {
      capability.mockResolvedValueOnce({ text })
      await run(bin, ['store', 'list', 'T.app', 'items'], env)
    }
    const names = await readdir(join(dir, OUT_DIR))
    expect(names.filter((n) => n.startsWith('spill-')).length).toBe(50)
  })
})

describe('a pending docs mutation receipt', () => {
  const result =
    vi.fn<(params: Record<string, string>) => { path: string; revision: string; pushed: boolean }>()
  let pushed = false
  const mutation = cap({
    doors: ['cli'],
    writes: true,
    cli: { args: ['path'], summary: 'create note from stdin', stdin: 'body' },
    cliSucceeded: (value) =>
      typeof value === 'object' && value !== null && 'pushed' in value && value.pushed === true,
    params: (raw) => raw as Record<string, string>,
    run: async (_ctx, params) => {
      result(params)
      return { path: params.path!, revision: 'a'.repeat(64), pushed }
    },
  })

  beforeEach(async () => {
    await endpoint?.dispose()
    endpoint = undefined
    await server.stop()
    result.mockClear()
    pushed = false
    server = bridge({ 'docs.create': mutation }, ['docs'])
    await startBridge()
  })

  it('exits 1 with the full JSON receipt on stderr and writes stdin only once', async () => {
    const res = await run(
      bin,
      ['docs', 'create', 'draft.md', '--json', '--fields', 'path'],
      env,
      '# Draft\n',
    )
    expect(res.code).toBe(1)
    expect(res.stdout).toBe('')
    expect(JSON.parse(res.stderr)).toEqual({
      path: 'draft.md',
      revision: 'a'.repeat(64),
      pushed: false,
    })
    expect(result).toHaveBeenCalledTimes(1)
    expect(result).toHaveBeenCalledWith({ path: 'draft.md', body: '# Draft\n' })
  })

  it('exits 0 when the receipt confirms the push', async () => {
    pushed = true
    const res = await run(bin, ['docs', 'create', 'draft.md'], env, '# Draft\n')
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('"pushed": true')
    expect(result).toHaveBeenCalledTimes(1)
  })
})

describe('a command that reads stdin', () => {
  const ran = vi.fn<(params: unknown) => void>()
  const echo = cap({
    doors: ['cli'],
    writes: true,
    cli: {
      args: ['to'],
      summary: 'echo a body',
      stdin: 'body',
      stdinUnless: 'draft',
      many: ['attach'],
    },
    params: (raw) => raw as Record<string, string>,
    run: async (_ctx, p) => {
      ran(p)
      return p.body ?? ''
    },
    text: (body) => body,
  })

  beforeEach(async () => {
    await endpoint?.dispose()
    endpoint = undefined
    await server.stop()
    ran.mockClear()
    server = bridge({ 'x.echo': echo }, ['x'])
    await startBridge()
  })

  it('runs once, with stdin, preserving paths with spaces', async () => {
    const res = await run(bin, ['x', 'echo', 'My notes/a b.md'], env, 'hello\nthere\n')
    expect(res).toMatchObject({ code: 0, stdout: 'hello\nthere\n\n' })
    expect(ran).toHaveBeenCalledTimes(1)
    expect(ran).toHaveBeenCalledWith({ to: 'My notes/a b.md', body: 'hello\nthere\n' })
  })

  it('keeps an explicit vault selector when stdin triggers a retry', async () => {
    const res = await run(
      bin,
      ['x', 'echo', 'My notes/a b.md', '--vault=owner/repo'],
      env,
      'body from outside the vault',
      tmpdir(),
    )
    expect(res).toMatchObject({ code: 0, stdout: 'body from outside the vault\n' })
    expect(ran).toHaveBeenCalledWith({ to: 'My notes/a b.md', body: 'body from outside the vault' })
  })

  it('never reads stdin when the body is given', async () => {
    const res = await run(bin, ['x', 'echo', 'ada', '--body', 'hi'], env, 'ignored')
    expect(res).toMatchObject({ code: 0, stdout: 'hi\n' })
    expect(ran).toHaveBeenCalledWith({ to: 'ada', body: 'hi' })
  })

  it('never asks for stdin when the param that means "no body" is given', async () => {
    const res = await run(bin, ['x', 'echo', 'ada', '--draft', 'd1'], env, 'ignored')
    expect(res.code).toBe(0)
    expect(ran).toHaveBeenCalledWith({ to: 'ada', draft: 'd1' })
  })

  it('collects an option it may repeat into a list, in order', async () => {
    const args = ['x', 'echo', 'ada', '--attach', 'a b.pdf', '--attach=c.pdf', '--body', 'hi']
    expect((await run(bin, args, env)).code).toBe(0)
    expect(ran).toHaveBeenCalledWith({ to: 'ada', attach: ['a b.pdf', 'c.pdf'], body: 'hi' })
  })
})

describe('a command whose body is read from stdin only as `-`', () => {
  const commands = [
    { name: 'x.call', cli: { args: ['path'], summary: 'call', stdin: 'body', stdinOnDash: true } },
  ] as const

  it('has no body when it is left out, and never asks for stdin', () => {
    expect(resolveArgv(['x', 'call', 'a'], commands, null)).toMatchObject({
      kind: 'run',
      params: { path: 'a' },
    })
  })

  it('reads stdin for `--body -`, and takes any other value as it is', () => {
    expect(resolveArgv(['x', 'call', 'a', '--body', '-'], commands, null)).toEqual({
      kind: 'stdin',
      vault: null,
    })
    expect(resolveArgv(['x', 'call', 'a', '--body', '-'], commands, '{}')).toMatchObject({
      params: { path: 'a', body: '{}' },
    })
    expect(resolveArgv(['x', 'call', 'a', '--body', '{"a":1}'], commands, null)).toMatchObject({
      params: { body: '{"a":1}' },
    })
  })
})

describe('a command whose arguments are positional only', () => {
  const commands = [
    { name: 'x.call', cli: { args: ['method', 'path'], summary: 'call', positionalOnly: true } },
  ] as const

  it('takes them in their place', () => {
    expect(resolveArgv(['x', 'call', 'POST', 'a'], commands, null)).toMatchObject({
      kind: 'run',
      params: { method: 'POST', path: 'a' },
    })
  })

  it('refuses one given as an option', () => {
    expect(
      resolveArgv(['x', 'call', '--method', 'POST', '--path', 'a'], commands, null),
    ).toMatchObject({ kind: 'usage' })
    expect(resolveArgv(['x', 'call', 'a', '--method=POST'], commands, null)).toMatchObject({
      kind: 'usage',
    })
  })
})

describe('a command whose body is read from stdin only as `-`', () => {
  const commands = [
    { name: 'x.call', cli: { args: ['path'], summary: 'call', stdin: 'body', stdinOnDash: true } },
  ] as const

  it('has no body when it is left out, and never asks for stdin', () => {
    expect(resolveArgv(['x', 'call', 'a'], commands, null)).toMatchObject({
      kind: 'run',
      params: { path: 'a' },
    })
  })

  it('reads stdin for `--body -`, and takes any other value as it is', () => {
    expect(resolveArgv(['x', 'call', 'a', '--body', '-'], commands, null)).toEqual({
      kind: 'stdin',
      vault: null,
    })
    expect(resolveArgv(['x', 'call', 'a', '--body', '-'], commands, '{}')).toMatchObject({
      params: { path: 'a', body: '{}' },
    })
    expect(resolveArgv(['x', 'call', 'a', '--body', '{"a":1}'], commands, null)).toMatchObject({
      params: { body: '{"a":1}' },
    })
  })
})

describe('a command whose arguments are positional only', () => {
  const commands = [
    { name: 'x.call', cli: { args: ['method', 'path'], summary: 'call', positionalOnly: true } },
  ] as const

  it('takes them in their place', () => {
    expect(resolveArgv(['x', 'call', 'POST', 'a'], commands, null)).toMatchObject({
      kind: 'run',
      params: { method: 'POST', path: 'a' },
    })
  })

  it('refuses one given as an option', () => {
    expect(
      resolveArgv(['x', 'call', '--method', 'POST', '--path', 'a'], commands, null),
    ).toMatchObject({ kind: 'usage' })
    expect(resolveArgv(['x', 'call', 'a', '--method=POST'], commands, null)).toMatchObject({
      kind: 'usage',
    })
  })
})

describe('report-token transport', () => {
  const received = vi.fn<(caller: unknown) => void>()
  const report = cap({
    doors: ['cli'],
    cli: { args: ['id', 'text'], summary: 'report', stdin: 'text' },
    params: (raw) => raw as Record<string, string>,
    run: async (ctx, params) => {
      received(ctx.caller)
      return params.text!
    },
    text: (value: string) => value,
  })

  beforeEach(async () => {
    await endpoint?.dispose()
    endpoint = undefined
    await server.stop()
    received.mockClear()
    server = bridge({ 'holis.report': report }, ['holis'])
    await startBridge()
  })

  it('passes the report token outside command parameters on POSIX and Windows', async () => {
    const token = 'a'.repeat(64)
    const tokenEnv = { ...env, HOLI_REPORT_TOKEN: token }
    expect(await run(bin, ['holis', 'report', 'proposal'], tokenEnv, 'Piped draft')).toMatchObject({
      code: 0,
      stdout: 'Piped draft\n',
    })
    expect(received).toHaveBeenLastCalledWith(expect.objectContaining({ reportToken: token }))
    expect(
      await run(bin, ['holis', 'report', 'proposal', 'done', '--job', 'abcd1234'], tokenEnv),
    ).toMatchObject({ code: 0 })
    expect(received).toHaveBeenLastCalledWith(expect.objectContaining({ reportToken: token }))
    const client = join(dir, 'holi-client.cjs')
    await writeFile(client, windowsClient(join(dir, 'cli-endpoint.json'), false))
    expect(
      await run(
        process.execPath,
        [client, 'holis', 'report', 'proposal', 'done', '--job', 'abcd1234'],
        tokenEnv,
      ),
    ).toMatchObject({ code: 0 })
    expect(received).toHaveBeenLastCalledWith(expect.objectContaining({ reportToken: token }))
    expect(
      await run(bin, ['holis', 'report', 'proposal', 'done', '--job', 'abcd1234'], env),
    ).toMatchObject({ code: 0 })
    expect(received).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ reportToken: expect.anything() }),
    )
  })
})

describe('a command that acts as the calling session', () => {
  const ran = vi.fn<(params: unknown) => void>()
  const who = cap({
    doors: ['cli'],
    cli: { args: [], summary: 'say which session is asking', job: 'session' },
    params: (raw) => raw as Record<string, string>,
    run: async (_ctx, p) => {
      ran(p)
      return p.session ?? 'nobody'
    },
    text: (session) => session,
  })
  const inSession = (job: string) => ({ ...env, CLAUDE_JOB_DIR: `/Users/ada/.claude/jobs/${job}` })

  beforeEach(async () => {
    await endpoint?.dispose()
    endpoint = undefined
    await server.stop()
    ran.mockClear()
    server = bridge({ 'x.who': who }, ['x'])
    await startBridge()
  })

  it('is the session the POSIX script runs in', async () => {
    const res = await run(bin, ['x', 'who'], {
      ...env,
      CLAUDE_JOB_DIR: '/Users/ada/Vault café/jobs/abcd1234',
    })
    expect(res).toMatchObject({ code: 0, stdout: 'abcd1234\n' })
  })

  it('is the run Holi started, ahead of a job folder the run inherited', async () => {
    const res = await run(bin, ['x', 'who'], { ...inSession('abcd1234'), [JOB_ENV]: 'beef0001' })
    expect(res).toMatchObject({ code: 0, stdout: 'beef0001\n' })
  })

  it('is the same session through the Windows client', async () => {
    const client = join(dir, 'holi-client.cjs')
    await writeFile(client, windowsClient(join(dir, 'cli-endpoint.json'), false))
    const who = (extra: NodeJS.ProcessEnv) => run(process.execPath, [client, 'x', 'who'], extra)
    const folder = { ...env, CLAUDE_JOB_DIR: 'C:\\Users\\Ada\\jobs\\abcd1234' }
    expect(await who(folder)).toMatchObject({ code: 0, stdout: 'abcd1234\n' })
    expect(await who({ ...env, [JOB_ENV]: 'beef0001' })).toMatchObject({ stdout: 'beef0001\n' })
    expect(await who({ ...folder, [JOB_ENV]: 'beef0001' })).toMatchObject({
      stdout: 'beef0001\n',
    })
    expect(await who({ ...folder, [JOB_ENV]: 'r0123456789ab' })).toMatchObject({
      code: 0,
      stdout: 'r0123456789ab\n',
    })
    expect(await who(inSession('r0123456789ab'))).toMatchObject({ stdout: 'nobody\n' })
    expect(await who({ ...folder, [JOB_ENV]: 'not a job' })).toMatchObject({ stdout: 'nobody\n' })
  })

  it('refuses to name another session from inside one, in either spelling', async () => {
    for (const flag of [['--session', 'ffff0000'], ['--session=ffff0000']]) {
      const res = await run(bin, ['x', 'who', ...flag], inSession('abcd1234'))
      expect(res.code, flag.join(' ')).toBe(2)
      expect(res.stderr).toContain('--session')
    }
    expect(ran).not.toHaveBeenCalled()
  })

  it('takes its own id given again', async () => {
    const res = await run(bin, ['x', 'who', '--session', 'abcd1234'], inSession('abcd1234'))
    expect(res).toMatchObject({ code: 0, stdout: 'abcd1234\n' })
  })

  it('takes the flag from a person at a terminal outside any session', async () => {
    const res = await run(bin, ['x', 'who', '--session', 'ffff0000'], env)
    expect(res).toMatchObject({ code: 0, stdout: 'ffff0000\n' })
  })
})

describe('a command that is its namespace and runs a program in the script’s place', () => {
  const hostile = [
    "it's",
    '$(touch pwned)',
    '`id`',
    'two\nlines',
    '"quoted" \\ back',
    '*',
    '--help',
  ]
  const whole = cap({
    doors: ['cli'],
    cli: { args: [], rest: true, summary: 'run what follows' },
    params: (raw) => raw as { argv: string[] },
    run: async (_ctx, { argv }) => argv,
    cliRun: (argv: string[]) =>
      argv[0] === 'print'
        ? null
        : {
            cwd: dir,
            argv: [
              process.execPath,
              '-e',
              `const input = require('node:fs').readFileSync(0, 'utf8')
               console.log(JSON.stringify({ argv: process.argv.slice(1), cwd: process.cwd(), env: process.env.X_VALUE, input }))
               process.exit(Number(process.env.X_EXIT))`,
              ...argv,
            ],
            env: { X_VALUE: "a 'b' $c", X_EXIT: '7' },
          },
    text: (argv: string[]) => `printed ${argv.join(' ')}`,
  })

  beforeEach(async () => {
    await server.stop()
    server = bridge({ 'x.run': whole }, ['x'])
    await endpoint?.dispose()
    await server.start()
    endpoint = await publishCliEndpoint(join(dir, 'cli-endpoint.json'), server.port()!)
    await writeVaultEnv(dir, bridgeLines(server.port()!, server.tokenForVault('owner/repo')))
  })

  it('hands every word after the namespace over unread, --help too, and the program runs as typed', async () => {
    const res = await run(bin, ['x', ...hostile], env, 'from stdin')
    expect(res.code).toBe(7)
    expect(JSON.parse(res.stdout)).toEqual({
      argv: hostile,
      cwd: await realpath(dir),
      env: "a 'b' $c",
      input: 'from stdin',
    })
    expect(await readdir(dir)).not.toContain('pwned')
  })

  it('removes private request files before handing control to a program', async () => {
    const temp = await mkdtemp(join(dir, 'private-tmp-'))
    const tools = join(dir, 'tools')
    await mkdir(tools)
    await writeFile(
      join(tools, 'mktemp'),
      '#!/bin/sh\nexec /usr/bin/mktemp "$TMPDIR/holi.XXXXXXXX"\n',
      { mode: 0o755 },
    )
    const handoff = cap({
      doors: ['cli'],
      cli: { args: [], rest: true, summary: 'inspect handoff temp files' },
      params: (raw) => raw as { argv: string[] },
      run: async (_ctx, { argv }) => argv,
      cliRun: (argv: string[]) => ({
        cwd: dir,
        argv: [
          process.execPath,
          '-e',
          `console.log(JSON.stringify(require('node:fs').readdirSync(process.env.TMPDIR)))\nprocess.exit(Number(process.argv[1]))`,
          argv[1] ?? '0',
        ],
        env: {},
      }),
    })
    await server.stop()
    server = bridge({ 'x.handoff': handoff }, ['x'])
    await endpoint?.dispose()
    await startBridge()

    expect(await readdir(temp)).toEqual([])
    for (const exit of ['0', '7']) {
      const res = await run(bin, ['x', 'inspect-temp', exit], {
        ...env,
        PATH: `${tools}:${env.PATH}`,
        TMPDIR: temp,
      })
      expect(res).toMatchObject({ code: Number(exit), stdout: '[]\n' })
      expect(JSON.parse(res.stdout)).toEqual([])
      expect(await readdir(temp)).toEqual([])
    }
  })

  it('prints a result that is not a program', async () => {
    expect(await run(bin, ['x', 'print', 'it'], env)).toMatchObject({
      code: 0,
      stdout: 'printed print it\n',
    })
  })

  it('reads as one line in bare holi', async () => {
    expect((await run(bin, [], env)).stdout).toContain('holi x [<arguments>...]')
  })

  it('is its namespace’s one command', () => {
    const registry = createCapabilityRegistry()
    const other = cap({
      doors: ['cli'],
      cli: { args: [], summary: 'other' },
      params: () => ({}),
      run: async () => '',
    })
    expect(() => registry.register(['x'], { 'x.run': whole, 'x.other': other })).toThrow(
      /one command/,
    )
  })
})
