import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { ChildProcess, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUN_ASK_RULES } from '@holi/shared'
import {
  createClaudeCli,
  parseBackgrounded,
  sessionName,
  type RunOptions,
} from '../main/claude/cli'
import { UnconfirmedOwnedProgramError, type execProgram } from '../../../main/plugin-api'
import { fakeClaudeCommand } from './fake-claude-command'
import { POSIX_STATUS_LINE } from '../main/claude/seed'
import {
  isLive,
  ListingParseError,
  parseListing,
  readContextPercent,
  readModelName,
  summarise,
  watchConfigDir,
  type ClaudeRow,
} from '../main/claude/listing'
import { delimiter } from 'node:path'

const ROOT = '/Users/ada/Holi/syv/vault'
const target = { root: ROOT, configDir: '/cfg/vault', binDir: '/holi/bin' }

const LIVE = {
  pid: 4242,
  id: '20c9f6e8',
  cwd: ROOT,
  kind: 'background',
  startedAt: 1790627831838,
  sessionId: '20c9f6e8-567a-4741-be50-89368985fa5a',
  name: 'Fix the broken CSV import',
  status: 'busy',
  state: 'working',
}

const listing = (rows: unknown[]): string => JSON.stringify(rows, null, 2) + '\n'

describe('Claude report-token launch settings', () => {
  it('passes a private per-run settings file without placing the token on argv', async () => {
    const token = 'b'.repeat(64)
    let settingsPath = ''
    const cli = createClaudeCli({
      resolveBin: () => '/fake/claude',
      run: async (_bin, args) => {
        const index = args.indexOf('--settings')
        settingsPath = args[index + 1]!
        expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({
          env: { HOLI_REPORT_TOKEN: token },
          permissions: { ask: RUN_ASK_RULES },
        })
        if (process.platform !== 'win32')
          expect((await stat(settingsPath)).mode & 0o777).toBe(0o600)
        expect(args.join(' ')).not.toContain(token)
        return 'backgrounded · 1234abcd\n'
      },
    })
    await expect(
      cli.startBg(target, { prompt: 'go', reportToken: token, permissions: 'asking' }),
    ).resolves.toMatchObject({
      ok: true,
      id: '1234abcd',
    })
    await expect(readFile(settingsPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('attributed Claude Code 2.1.319 fixture consumers', () => {
  it('exercises launch output, status fields, and consumed CLI argv', async () => {
    const fixture = JSON.parse(
      await readFile(
        resolve(
          fileURLToPath(new URL('.', import.meta.url)),
          'fixtures/claude-compatibility/agents-2.1.319.json',
        ),
        'utf8',
      ),
    ) as {
      sourceVersion: string
      reference: string
      provenance: string
      launchOutput: string
      statusLineInput: unknown
      rows: unknown[]
    }
    expect(fixture).toMatchObject({ sourceVersion: '2.1.319', provenance: 'constructed' })
    expect(fixture.reference).toMatch(/Claude Code 2.1.319/)
    expect(parseBackgrounded(fixture.launchOutput)).toBe('1234abcd')
    expect(readModelName(fixture.statusLineInput)).toBe('Sonnet 4')
    expect(readContextPercent(fixture.statusLineInput)).toBe(43)

    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/fake/claude',
      run: async (_bin, args) => {
        calls.push(args)
        return fixture.launchOutput
      },
    })
    expect(
      await cli.startBg(target, {
        name: 'Compatibility run',
        prompt: 'Inspect',
        model: 'sonnet',
        allow: ['Read'],
        deny: ['Bash'],
        appendSystemPrompt: 'Rules',
        mcpConfig: '/tmp/mcp.json',
      }),
    ).toEqual({ ok: true, id: '1234abcd' })
    expect(calls[0]).toEqual([
      '--bg',
      '--model',
      'sonnet',
      '--append-system-prompt',
      'Rules',
      '--mcp-config=/tmp/mcp.json',
      '--allowedTools=Read',
      '--disallowedTools=Bash',
      '--name',
      'Compatibility run',
      '--',
      'Inspect',
    ])
  })
})

describe('shipped Claude turn signal hook', () => {
  it('sends turn edges, Claude pid, pending work, and session-channel data locally', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-turn-hook-'))
    const received: Array<{ url: string; body: string }> = []
    const server = createServer((request, response) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => {
        body += chunk
      })
      request.on('end', () => {
        received.push({ url: request.url ?? '', body })
        response.statusCode = request.url?.startsWith('/turn/end') ? 200 : 204
        if (response.statusCode === 200) response.end(JSON.stringify({ tree: '0123456789abcdef' }))
        else response.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No loopback server address')
    try {
      const vault = dir
      await mkdir(join(vault, '.holi/state'), { recursive: true })
      await writeFile(join(vault, '.holi/vault'), '')
      await writeFile(
        join(vault, '.holi/state/bridge.local.env'),
        `HOLI_BRIDGE_PORT=${address.port}\nHOLI_BRIDGE_TOKEN=abc123\n`,
      )
      const hook = resolve(
        fileURLToPath(new URL('.', import.meta.url)),
        '../main/claude/vault/shipped/.claude/hooks/turn-signal.mjs',
      )
      const run = (edge: string, input: unknown, extra: NodeJS.ProcessEnv = {}) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, [hook, edge], {
            cwd: vault,
            env: {
              ...process.env,
              CLAUDE_JOB_DIR: join(vault, '.claude/jobs/1234abcd'),
              CLAUDE_PID: '7788',
              ...extra,
            },
            stdio: ['pipe', 'ignore', 'pipe'],
          })
          let stderr = ''
          child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            stderr += chunk
          })
          child.stdin.end(JSON.stringify(input))
          const timer = setTimeout(() => {
            child.kill()
            reject(new Error(`${edge} hook timed out`))
          }, 4000)
          child.once('error', (error) => {
            clearTimeout(timer)
            reject(error)
          })
          child.once('close', (code) => {
            clearTimeout(timer)
            code === 0 ? resolve() : reject(new Error(`${edge} hook exited ${code}: ${stderr}`))
          })
        })
      await run('start', {})
      await run('end', { background_tasks: [{ id: 'pending' }], session_crons: [{}] })
      await run(
        'session',
        {},
        {
          CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/inbox.sock',
          CLAUDE_CODE_MESSAGING_TOKEN: 'inbox-secret',
        },
      )
      expect(received).toHaveLength(3)
      expect(received[0]?.url).toContain('/turn/start?t=abc123&job=1234abcd&pid=7788')
      expect(received[1]?.url).toContain('/turn/end?t=abc123&job=1234abcd&pending=2')
      expect(received[2]?.url).toContain('/session?t=abc123&job=1234abcd')
      expect(JSON.parse(received[2]!.body)).toEqual({
        socket: '/tmp/inbox.sock',
        token: 'inbox-secret',
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('shipped Claude statusline command', () => {
  it('emits current status fields to a bounded loopback bridge', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-statusline-'))
    const requests: Array<{ url: string; body: string }> = []
    const server = createServer((request, response) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => {
        body += chunk
      })
      request.on('end', () => {
        requests.push({ url: request.url ?? '', body })
        response.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No loopback server address')
    try {
      await mkdir(join(dir, '.holi/state'), { recursive: true })
      await writeFile(join(dir, '.holi/vault'), '')
      await writeFile(
        join(dir, '.holi/state/bridge.local.env'),
        `HOLI_BRIDGE_PORT=${address.port}\nHOLI_BRIDGE_TOKEN=abc123\n`,
      )
      const child = spawn('sh', ['-c', POSIX_STATUS_LINE], {
        cwd: dir,
        env: { ...process.env, CLAUDE_JOB_DIR: join(dir, '.claude/jobs/1234abcd') },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stdout = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk
      })
      child.stdin.end(
        JSON.stringify({
          model: { display_name: 'Sonnet 4' },
          context_window: { used_percentage: 42.6 },
        }),
      )
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('statusline subprocess timed out')), 3000)
        child.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        child.once('close', (code) => {
          clearTimeout(timer)
          code === 0 ? resolve() : reject(new Error(`statusline exited ${code}`))
        })
      })
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 2500 })
      expect(stdout).toContain('Sonnet 4 · 43% context')
      expect(requests[0]).toMatchObject({
        url: '/statusline?t=abc123&job=1234abcd',
        body: expect.stringContaining('Sonnet 4'),
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('parseListing', () => {
  it('consumes the attributed constructed compatibility listing, including history', async () => {
    const fixture = JSON.parse(
      await readFile(
        resolve(
          fileURLToPath(new URL('.', import.meta.url)),
          'fixtures/claude-compatibility/agents-2.1.319.json',
        ),
        'utf8',
      ),
    ) as { sourceVersion: string; provenance: string; rows: unknown[] }
    expect(fixture).toMatchObject({ sourceVersion: '2.1.319', provenance: 'constructed' })
    const rows = parseListing(listing(fixture.rows), '/fixture/vault')
    expect(rows.map((row) => row.id)).toEqual(['20c9f6e8', '7b1e0c42'])
    expect(isLive(rows[0]!)).toBe(true)
    expect(isLive(rows[1]!)).toBe(false)
  })

  it('reads a background row keyed by its job id', () => {
    expect(parseListing(listing([LIVE]), ROOT)).toEqual([
      {
        id: '20c9f6e8',
        sessionId: '20c9f6e8-567a-4741-be50-89368985fa5a',
        name: 'Fix the broken CSV import',
        pid: 4242,
        status: 'busy',
        state: 'working',
        startedAt: LIVE.startedAt,
      },
    ])
  })

  it('keeps a row under the root and drops one for another tree', () => {
    const under = { ...LIVE, id: 'aaaaaaaa', cwd: `${ROOT}/notes` }
    const sibling = { ...LIVE, id: 'bbbbbbbb', cwd: `${ROOT}-other` }
    expect(parseListing(listing([under, sibling]), ROOT).map((r) => r.id)).toEqual(['aaaaaaaa'])
  })

  it.each([
    [
      'C:\\Vault',
      [
        ['C:\\Vault', true],
        ['c:\\VAULT\\sub', true],
        ['C:/vault\\Sub/./notes/../drafts', true],
        ['C:\\Vault\\..notes', true],
        ['C:\\Vault-sibling\\sub', false],
        ['C:\\Vault\\a\\..\\..\\escape', false],
        ['D:\\Vault\\sub', false],
        ['\\Vault\\sub', false],
        ['/Vault/sub', false],
      ],
    ],
    [
      'c:/vault/',
      [
        ['C:\\Vault\\Sub', true],
        ['C:/vault-sibling/sub', false],
      ],
    ],
    [
      '\\\\Server\\Share\\Vault',
      [
        ['//server/SHARE/vault/sub', true],
        ['\\\\server\\share\\Vault2', false],
        ['\\\\server\\other-share\\Vault\\sub', false],
        ['\\\\server\\share-more\\Vault\\sub', false],
        ['\\\\other-server\\share\\Vault\\sub', false],
      ],
    ],
    [
      ROOT,
      [
        [`${ROOT}/sub/../notes`, true],
        [`${ROOT}/notes/../../escape`, false],
        [`${ROOT.toUpperCase()}/sub`, false],
      ],
    ],
  ] as const)('checks normalized path containment in %s', (root, cases) => {
    const rows = cases.map(([cwd, keep], index) => ({
      ...LIVE,
      cwd,
      id: `row-${index}`,
      keep,
    }))
    expect(parseListing(listing(rows), root).map(({ id }) => id)).toEqual(
      rows.filter(({ keep }) => keep).map(({ id }) => id),
    )
  })

  it('drops interactive rows, which Holi never starts', () => {
    expect(parseListing(listing([{ ...LIVE, kind: 'interactive' }]), ROOT)).toEqual([])
  })

  it('keeps a row whose process has exited, without pid or status', () => {
    const { pid: _p, status: _s, ...exited } = LIVE
    const [row] = parseListing(listing([{ ...exited, state: 'stopped' }]), ROOT)
    expect(row?.pid).toBeUndefined()
    expect(row !== undefined && isLive(row)).toBe(false)
  })

  it('reads a finished row as `--all` prints it (2.1.319) as past', () => {
    const done = {
      cwd: ROOT,
      id: '7b1e0c42',
      kind: 'background',
      name: 'Tidy the inbox',
      sessionId: '7b1e0c42-1f3a-4c55-9d0e-2a6b8f1c3d47',
      startedAt: 1790627831838,
      state: 'done',
    }
    const [row] = parseListing(listing([done]), ROOT)
    expect(row).toMatchObject({ id: '7b1e0c42', state: 'done', sessionId: done.sessionId })
    expect(row !== undefined && isLive(row)).toBe(false)
  })

  it('accepts empty listings, optional display metadata, and unknown extra fields', () => {
    expect(parseListing('[]', ROOT)).toEqual([])
    expect(
      parseListing(
        listing([
          { kind: 'background', cwd: ROOT, id: 'old-job', state: 'done', heartbeat: { time: 1 } },
        ]),
        ROOT,
      ),
    ).toEqual([{ id: 'old-job', name: '', state: 'done' }])
  })

  it.each(
    [
      null,
      [],
      { ...LIVE, kind: 'backgroun' },
      { ...LIVE, cwd: 42 },
      { ...LIVE, cwd: 'relative' },
      { ...LIVE, id: 7 },
      { ...LIVE, id: '--help' },
      { ...LIVE, pid: '4242' },
      { ...LIVE, pid: null },
      { ...LIVE, pid: 0 },
      { ...LIVE, pid: -1 },
      { ...LIVE, pid: 1.5 },
      { ...LIVE, status: 1 },
      { ...LIVE, status: 'unknown' },
      { ...LIVE, sessionId: {} },
      { ...LIVE, name: true },
      { ...LIVE, waitingFor: [] },
      { ...LIVE, state: false },
      { ...LIVE, startedAt: 'yesterday' },
    ].map((entry) => [entry]),
  )('rejects the entire snapshot for malformed row %j', (entry) => {
    expect(() => parseListing(listing([LIVE, entry]), ROOT)).toThrow(ListingParseError)
  })

  it('rejects ambiguous duplicate ids in the vault, not coincident ids across vaults', () => {
    expect(() => parseListing(listing([LIVE, { ...LIVE, pid: undefined }]), ROOT)).toThrow(
      ListingParseError,
    )
    expect(parseListing(listing([LIVE, { ...LIVE, cwd: `${ROOT}-other` }]), ROOT)).toHaveLength(1)
  })

  it.each([null, 'not json', '{}'])(
    'distinguishes unusable listing output %j from empty',
    (stdout) => {
      expect(() => parseListing(stdout, ROOT)).toThrow(ListingParseError)
    },
  )
})

describe('summarise', () => {
  const row = (over: Partial<ClaudeRow>): ClaudeRow => ({ id: '20c9f6e8', name: 'CSV', ...over })
  const none = new Set<string>()

  it('says needs-you, with the reason, for a waiting session', () => {
    expect(
      summarise(row({ status: 'waiting', waitingFor: 'permission prompt' }), none),
    ).toMatchObject({ state: 'needs-you', waitingFor: 'permission prompt' })
  })

  it('says working for busy and shell', () => {
    expect(summarise(row({ status: 'busy' }), none).state).toBe('working')
    expect(summarise(row({ status: 'shell' }), none).state).toBe('working')
  })

  it('lets the hook bracket say working when the listing says idle', () => {
    expect(summarise(row({ status: 'idle' }), new Set(['20c9f6e8'])).state).toBe('working')
  })

  it('calls a session waiting for its first prompt idle, not needs-you', () => {
    expect(summarise(row({ status: 'idle', state: 'blocked' }), none).state).toBe('idle')
  })

  it('shows an unnamed session, listed under its id, as New session', () => {
    expect(summarise(row({ name: '20c9f6e8' }), none).name).toBe('New session')
    expect(summarise(row({ name: '' }), none).name).toBe('New session')
  })
})

describe('claude-cli', () => {
  it('parses the documented --bg line, colour codes and all', () => {
    expect(
      parseBackgrounded('backgrounded · \x1b[36maeea37bf\x1b[39m · lab\n  claude agents'),
    ).toBe('aeea37bf')
    expect(parseBackgrounded('something else')).toBeNull()
  })

  it('requires one distinct canonical id for a retained handoff, not the first or last match', () => {
    const first = 'backgrounded · 1234abcd · Existing'
    const second = 'backgrounded · deadbeef · New'
    expect(parseBackgrounded(`${first}\r\n${second}`, true)).toBeNull()
    expect(parseBackgrounded(`${second}\n${first}`, true)).toBeNull()
    expect(parseBackgrounded(`${first}\n${second}`)).toBe('1234abcd')
    expect(
      parseBackgrounded(
        `{"prelude":true}\r\n${first}\r\nbackgrounded · deadbeef\n\x1b[32m${first}\x1b[0m`,
        true,
      ),
    ).toBe('1234abcd')
  })

  it('names from the first line only, capped', () => {
    expect(sessionName('Fix this\nand that')).toBe('Fix this')
    expect(sessionName('   ')).toBeNull()
    expect(sessionName('x'.repeat(80))?.length).toBe(60)
  })

  it('runs every command in the vault, on its config dir, with Holi first on PATH', async () => {
    const calls: Array<{ args: string[]; opts: RunOptions }> = []
    const cli = createClaudeCli({
      resolveBin: () => '/usr/local/bin/claude',
      run: async (_bin, args, opts) => {
        calls.push({ args, opts })
        return args[0] === '--bg' ? 'backgrounded · 1234abcd · x\n' : '[]'
      },
      log: () => {},
    })

    await cli.list(target)
    await cli.stop(target, '1234abcd')
    await cli.startBg(target, { name: 'Tidy\nthe inbox', prompt: 'go' })
    await cli.forkBg(target, 'uuid-1', 'Copy')

    expect(calls.map((c) => c.args)).toEqual([
      ['agents', '--json', '--all'],
      ['stop', '1234abcd'],
      ['--bg', '--name', 'Tidy', '--', 'go'],
      ['--bg', '--resume', 'uuid-1', '--fork-session', '--name', 'Copy'],
    ])
    for (const { opts } of calls) {
      expect(opts.cwd).toBe(ROOT)
      expect(opts.env.CLAUDE_CONFIG_DIR).toBe('/cfg/vault')
      expect(opts.env.PATH?.split(delimiter)[0]).toBe('/holi/bin')
    }
    expect(calls.map(({ opts }) => opts.retainDescendantsOnSuccess ?? false)).toEqual([
      false,
      false,
      true,
      true,
    ])
  })

  it('lists finished sessions with --all, and without it on a Claude Code that refuses it', async () => {
    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/c',
      run: async (_bin, args) => {
        calls.push(args)
        if (args.includes('--all')) throw new Error("error: unknown option '--all'")
        return '[]'
      },
      log: () => {},
    })
    expect(await cli.list(target)).toBe('[]')
    expect(await cli.list(target)).toBe('[]')
    expect(calls).toEqual([
      ['agents', '--json', '--all'],
      ['agents', '--json'],
      ['agents', '--json'],
    ])
  })

  it('answers a listing that fails for another reason with nothing, without retrying', async () => {
    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/c',
      run: async (_bin, args) => {
        calls.push(args)
        throw new Error('timed out')
      },
      log: () => {},
    })
    expect(await cli.list(target)).toBeNull()
    expect(calls).toEqual([['agents', '--json', '--all']])
  })

  it('starts a scheduled run or a Holi with its model, rules and who it is, a plain option ending the rules', async () => {
    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/c',
      run: async (_bin, args) => {
        calls.push(args)
        return 'backgrounded · 1234abcd · x\n'
      },
      log: () => {},
    })
    await cli.startBg(target, {
      name: 'Inbox · 10:30',
      prompt: 'Check mail.',
      model: 'sonnet',
      allow: ['Bash(holi google search:*)', 'Edit'],
      appendSystemPrompt: 'You are the Holi Proposal.',
    })
    await cli.startBg(target, { prompt: 'Check mail.', allow: ['Edit'] })
    expect(calls).toEqual([
      [
        '--bg',
        '--model',
        'sonnet',
        '--append-system-prompt',
        'You are the Holi Proposal.',
        '--allowedTools=Bash(holi google search:*)',
        '--allowedTools=Edit',
        '--name',
        'Inbox · 10:30',
        '--',
        'Check mail.',
      ],
      ['--bg', '--allowedTools=Edit', '--name', 'Scheduled run', '--', 'Check mail.'],
    ])
  })

  it('starts an asking run in the mode that asks, with the paths it asks about', async () => {
    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/c',
      run: async (_bin, args) => {
        calls.push(args)
        return 'backgrounded · 1234abcd · x\n'
      },
      log: () => {},
    })
    await cli.startBg(target, { prompt: 'go', allow: ['Edit(inbox/**)'], permissions: 'asking' })
    const args = calls[0]!
    const options = args.slice(0, args.indexOf('--'))
    expect(options[options.indexOf('--permission-mode') + 1]).toBe('default')
    expect(options).toContain('--allowedTools=Edit(inbox/**)')
    const settings = JSON.parse(options[options.indexOf('--settings') + 1]!)
    expect(settings).toEqual({ permissions: { ask: RUN_ASK_RULES } })
    expect(settings.permissions.ask).toEqual(
      expect.arrayContaining(['Edit(AGENTS.md)', 'Edit(CLAUDE.md)', 'Edit(.claude/**)']),
    )
  })

  it('starts a guarded run with the paths it asks about, in the mode it would have anyway', async () => {
    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/c',
      run: async (_bin, args) => {
        calls.push(args)
        return 'backgrounded · 1234abcd · x\n'
      },
      log: () => {},
    })
    await cli.startBg(target, { prompt: 'go', permissions: 'guarded' })
    const args = calls[0]!
    const options = args.slice(0, args.indexOf('--'))
    expect(JSON.parse(options[options.indexOf('--settings') + 1]!)).toEqual({
      permissions: { ask: RUN_ASK_RULES },
    })
    expect(options).not.toContain('--permission-mode')
  })

  it('passes an MCP config as one `=` argument, before the name ends the options', async () => {
    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/c',
      run: async (_bin, args) => {
        calls.push(args)
        return 'backgrounded · 1234abcd · x\n'
      },
      log: () => {},
    })
    await cli.startBg(target, {
      name: 'Meeting · Planning',
      prompt: 'Begin.',
      allow: ['Bash(holi meeting:*)'],
      mcpConfig: '/Users/me/mcp.json',
    })
    expect(calls).toEqual([
      [
        '--bg',
        '--mcp-config=/Users/me/mcp.json',
        '--allowedTools=Bash(holi meeting:*)',
        '--name',
        'Meeting · Planning',
        '--',
        'Begin.',
      ],
    ])
  })

  it('passes each deny rule as its own `=` argument, a plain option ending them', async () => {
    const calls: string[][] = []
    const cli = createClaudeCli({
      resolveBin: () => '/c',
      run: async (_bin, args) => {
        calls.push(args)
        return 'backgrounded · 1234abcd · x\n'
      },
      log: () => {},
    })
    await cli.startBg(target, {
      name: 'Meeting · Planning',
      prompt: 'Begin.',
      allow: ['Bash(holi meeting:*)'],
      deny: ['Read', 'Read(//**)'],
    })
    await cli.startBg(target, { prompt: 'Begin.', deny: ['WebFetch'] })
    expect(calls).toEqual([
      [
        '--bg',
        '--allowedTools=Bash(holi meeting:*)',
        '--disallowedTools=Read',
        '--disallowedTools=Read(//**)',
        '--name',
        'Meeting · Planning',
        '--',
        'Begin.',
      ],
      ['--bg', '--disallowedTools=WebFetch', '--name', 'Scheduled run', '--', 'Begin.'],
    ])
  })

  it('answers the new id, or why there is none', async () => {
    const ok = createClaudeCli({
      resolveBin: () => '/c',
      run: async () => 'backgrounded · 1234abcd · x\n',
    })
    expect(await ok.startBg(target, {})).toEqual({ ok: true, id: '1234abcd' })

    const silent = createClaudeCli({ resolveBin: () => '/c', run: async () => '', log: () => {} })
    expect(await silent.startBg(target, {})).toMatchObject({ ok: false, cleanupUnconfirmed: true })

    const failing = createClaudeCli({
      resolveBin: () => '/c',
      run: async () => {
        throw new Error('boom')
      },
      log: () => {},
    })
    expect(await failing.list(target)).toBeNull()
    expect(await failing.stop(target, 'x')).toMatchObject({ ok: false, message: 'boom' })
  })

  it('refuses without a binary', async () => {
    const cli = createClaudeCli({ resolveBin: () => null, log: () => {} })
    expect(await cli.list(target)).toBeNull()
    expect((await cli.startBg(target, {})).ok).toBe(false)
  })
})

describe('watchConfigDir', () => {
  const dirs: string[] = []

  async function untilLive(probe: string, onChange: ReturnType<typeof vi.fn>): Promise<void> {
    await vi.waitFor(
      async () => {
        if (onChange.mock.calls.length > 0) return
        await writeFile(probe, String(Date.now()))
        throw new Error('watch not live yet')
      },
      { timeout: 5_000, interval: 250 },
    )
    onChange.mockClear()
  }
  afterEach(async () => {
    vi.useRealTimers()
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  it('fires, debounced, on a change under jobs/ or sessions/', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'holi-claude-sessions-'))
    dirs.push(dir)
    await mkdir(join(dir, 'sessions'))
    await mkdir(join(dir, 'jobs', 'abcd1234'), { recursive: true })
    const onChange = vi.fn()
    const stop = watchConfigDir(dir, onChange, () => {})
    await untilLive(join(dir, 'sessions', 'probe.json'), onChange)

    await writeFile(join(dir, 'jobs', 'abcd1234', 'state.json'), '{}')
    await writeFile(join(dir, 'sessions', '42.json'), '{}')
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2_000 })
    stop()
  })

  it('takes a directory that appears later, and reports its arrival', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'holi-claude-sessions-'))
    dirs.push(dir)
    await mkdir(join(dir, 'jobs'))
    const onChange = vi.fn()
    const stop = watchConfigDir(dir, onChange, () => {})
    await untilLive(join(dir, 'jobs', 'probe.json'), onChange)

    await mkdir(join(dir, 'sessions'))
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 3_000 })
    stop()
  })
})

describe('legacy POSIX Claude launch receipts', () => {
  it('keeps the command error but does not show Claude stderr for a failed start', async () => {
    const commandError = Object.assign(new Error('Claude exited unsuccessfully'), {
      cmd: 'claude --bg',
    })
    const exec = vi.fn<typeof execProgram>((_bin, _args, _opts, done) => {
      done(commandError, '', 'raw Claude diagnostic', { kind: 'settled' })
      return new ChildProcess()
    })
    const cli = createClaudeCli({ platform: 'darwin', resolveBin: () => '/c', execProgram: exec })
    const result = await cli.startBg(target, {})
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining('Claude Code'),
      error: commandError,
    })
    expect(result).not.toHaveProperty('cleanupUnconfirmed')
    if (!result.ok) expect(result.message).not.toContain('raw Claude diagnostic')
  })

  it('accepts a backgrounded line after a prelude with lease-free settlement metadata', async () => {
    const exec = vi.fn<typeof execProgram>((_bin, _args, _opts, done) => {
      done(null, '{"prelude":true}\nbackgrounded · 1234abcd\n', '', { kind: 'settled' })
      return new ChildProcess()
    })
    const cli = createClaudeCli({ platform: 'darwin', resolveBin: () => '/c', execProgram: exec })
    expect(
      await cli.startBg(target, { allow: ['Edit'], deny: ['WebFetch'], prompt: '- go' }),
    ).toEqual({ ok: true, id: '1234abcd' })
    expect(exec).toHaveBeenCalledWith(
      '/c',
      [
        '--bg',
        '--allowedTools=Edit',
        '--disallowedTools=WebFetch',
        '--name',
        'Scheduled run',
        '--',
        '- go',
      ],
      expect.objectContaining({ cwd: ROOT, retainDescendantsOnSuccess: true }),
      expect.any(Function),
    )
  })

  it.skipIf(process.platform === 'win32').each(['', 'started but no native id\n'])(
    'retains a successful child with unparseable receipt %j and reports typed uncertainty',
    async (output) => {
      const command = await fakeClaudeCommand(output)
      try {
        const result = await command.cli.startBg(command.target, {
          name: 'Mail catch-up',
          prompt: 'Read only',
        })
        expect(result).toMatchObject({ ok: false, cleanupUnconfirmed: true })
        expect(result).not.toHaveProperty('id')
        if (result.ok) throw new Error('unparseable launch unexpectedly succeeded')
        expect(result.message).toContain('native session ownership is known')
        const pid = await command.childPid()
        expect(pid).toBeGreaterThan(1)
        expect(() => process.kill(pid, 0)).not.toThrow()
        expect(await command.cli.list(command.target)).toBe('[]')
        expect(() => process.kill(pid, 0)).not.toThrow()
        const beat = await command.heartbeat()
        await vi.waitFor(async () => expect(await command.heartbeat()).toBeGreaterThan(beat))
        expect((await command.calls()).map((args) => args[0])).toEqual(['--bg', 'agents'])
      } finally {
        await command.close()
      }
    },
  )
})

describe('Windows Claude exec ownership metadata', () => {
  type Done = Parameters<typeof execProgram>[3]
  const idLine = 'backgrounded · 1234abcd · name\n'
  const firstError = Object.assign(new Error('first collection error'), { cmd: 'claude' })
  const proofError = new Error('helper exited before proof')

  function withReceipt(...reply: Parameters<Done>) {
    const exec = vi.fn<typeof execProgram>((_bin, _args, _opts, done) => {
      done(...reply)
      return new ChildProcess()
    })
    return {
      cli: createClaudeCli({
        resolveBin: () => 'claude.cmd',
        execProgram: exec,
        platform: 'win32',
      }),
      exec,
    }
  }

  it.each(['start', 'fork'] as const)(
    'preserves command error and proof independently in %s',
    async (verb) => {
      const call = (cli: ReturnType<typeof createClaudeCli>) =>
        verb === 'start' ? cli.startBg(target, {}) : cli.forkBg(target, 'source-conversation')
      const lease = { revoke: vi.fn(async () => {}) }
      const stderr = 'EMPTY: child-controlled text'
      const { cli } = withReceipt(firstError, idLine, stderr, {
        kind: 'unconfirmed',
        cause: proofError,
        lease,
      })
      const rejected = await call(cli)
      expect(rejected).toMatchObject({ ok: false, cleanupUnconfirmed: true })
      expect(rejected).not.toHaveProperty('id')
      if (rejected.ok || !rejected.cleanupUnconfirmed) throw new Error('Expected a proof failure')
      expect(rejected.error).toBeInstanceOf(UnconfirmedOwnedProgramError)
      expect(rejected.error.cause).toBe(proofError)
      expect(rejected.error).toHaveProperty('lease', lease)
      expect(rejected.error).toHaveProperty('commandError', firstError)
      expect(rejected.message).not.toBe(stderr)
      expect(lease.revoke).not.toHaveBeenCalled()

      const settled = await call(withReceipt(firstError, idLine, stderr, { kind: 'settled' }).cli)
      expect(settled).toEqual({
        ok: false,
        message: expect.stringContaining('Claude Code'),
        error: firstError,
      })
      if (!settled.ok) expect(settled.message).not.toContain(stderr)
      const missing = await call(withReceipt(firstError, idLine, stderr).cli)
      expect(missing).toMatchObject({
        ok: false,
        cleanupUnconfirmed: true,
        error: { commandError: firstError },
      })
      expect(await call(withReceipt(null, idLine, stderr).cli)).toMatchObject({
        ok: false,
        cleanupUnconfirmed: true,
      })
    },
  )

  it.each(['stop', 'respawn'] as const)(
    'preserves the exact typed failure from %s',
    async (verb) => {
      const lease = { revoke: vi.fn(async () => {}) }
      const error = Object.assign(new UnconfirmedOwnedProgramError(proofError, lease, firstError), {
        cmd: 'claude',
      })
      const { cli } = withReceipt(error, '', 'cleanup succeeded')
      const result = await cli[verb](target, '1234abcd')
      expect(result).toMatchObject({ ok: false, cleanupUnconfirmed: true })
      expect(!result.ok && result.error).toBe(error)
    },
  )

  it('rejects an unconfirmed listing without fallback even if stderr says unknown option', async () => {
    const lease = { revoke: vi.fn(async () => {}) }
    const { cli, exec } = withReceipt(firstError, '[]', 'unknown option --all', {
      kind: 'unconfirmed',
      cause: proofError,
      lease,
    })
    const listing = cli.list(target)
    await expect(listing).rejects.toBeInstanceOf(UnconfirmedOwnedProgramError)
    await expect(listing).rejects.toMatchObject({
      cause: proofError,
      lease,
      commandError: firstError,
    })
    expect(exec).toHaveBeenCalledTimes(1)
    expect(lease.revoke).not.toHaveBeenCalled()
  })

  it('preserves the exact typed listing error and distinguishes verified empty output', async () => {
    const lease = { revoke: vi.fn(async () => {}) }
    const error = Object.assign(new UnconfirmedOwnedProgramError(proofError, lease, firstError), {
      cmd: 'claude',
    })
    const metadata = { kind: 'unconfirmed', cause: proofError, lease } as const
    await expect(withReceipt(error, '[]', 'EMPTY', metadata).cli.list(target)).rejects.toBe(error)

    const settled = { kind: 'settled' } as const
    await expect(
      withReceipt(firstError, '[]', 'EMPTY', settled).cli.list(target),
    ).resolves.toBeNull()
    for (const stdout of [
      '',
      '{"rows":[]}',
      '[corrupt',
      listing([LIVE, { ...LIVE, pid: '4242' }]),
    ]) {
      await expect(withReceipt(null, stdout, '', settled).cli.list(target)).resolves.toBeNull()
    }
    await expect(withReceipt(null, '[]\n', '', settled).cli.list(target)).resolves.toBe('[]\n')
    const retained = { commit: vi.fn(async () => {}), revoke: vi.fn(async () => {}) }
    await expect(
      withReceipt(null, '[]', '', { kind: 'settled', lease: retained }).cli.list(target),
    ).rejects.toMatchObject({ name: 'UnconfirmedOwnedProgramError', lease: retained })
  })

  it.each([false, true])(
    'revokes the exact retained Job for an invalid id (revoke rejects: %s)',
    async (fails) => {
      const lease = {
        commit: vi.fn(async () => {}),
        revoke: vi.fn(async () => {
          if (fails) throw proofError
        }),
      }
      const { cli } = withReceipt(null, 'backgrounded · 1234abcd-fake · x', idLine, {
        kind: 'settled',
        lease,
      })
      const result = await cli.forkBg(target, 'known-conversation')
      expect(lease.revoke).toHaveBeenCalledTimes(1)
      expect(lease.commit).not.toHaveBeenCalled()
      expect(result).not.toHaveProperty('id')
      if (fails) {
        expect(result).toMatchObject({ ok: false, cleanupUnconfirmed: true })
        if (result.ok || !result.cleanupUnconfirmed)
          throw new Error('Expected a revocation failure')
        expect(result.error.cause).toBe(proofError)
        expect(result.error).toHaveProperty('lease', lease)
      } else {
        expect(result).toMatchObject({
          ok: false,
          message: expect.stringContaining('did not report'),
        })
        expect(result).not.toHaveProperty('cleanupUnconfirmed')
      }
    },
  )

  it('returns a validated receipt uncommitted and preserves native permissions argv', async () => {
    const lease = { commit: vi.fn(async () => {}), revoke: vi.fn(async () => {}) }
    const { cli, exec } = withReceipt(null, `provider prelude\r\n${idLine}`, '', {
      kind: 'settled',
      lease,
    })
    expect(
      await cli.startBg(target, { allow: ['Edit'], deny: ['WebFetch'], prompt: '- go' }),
    ).toEqual({ ok: true, id: '1234abcd', lease })
    expect(exec).toHaveBeenCalledWith(
      'claude.cmd',
      [
        '--bg',
        '--allowedTools=Edit',
        '--disallowedTools=WebFetch',
        '--name',
        'Scheduled run',
        '--',
        '- go',
      ],
      expect.objectContaining({ retainDescendantsOnSuccess: true }),
      expect.any(Function),
    )
    expect(lease.commit).not.toHaveBeenCalled()
    expect(lease.revoke).not.toHaveBeenCalled()
  })
})
