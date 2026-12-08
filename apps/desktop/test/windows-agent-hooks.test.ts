import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, join, resolve as resolvePath } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { installNodeFallback } from '../src/main/bridge/node-fallback'
import { createBridgeServer } from '../src/main/bridge/server'
import { installSignalCommand, registerSignalRoute } from '../src/plugins/agent/main/harness/signal'
import { codexProvider, registerCodexRoutes } from '../src/plugins/agent/main/codex'
import { reconcileCodexSessionStart } from '../src/plugins/agent/main/codex/hook-config'
import { installHoliCli } from '../src/main/bridge/cli'
import { resolveBundledWindowsNode } from '../src/main/windows-node-runtime'
import { bridgeLines, writeVaultEnv } from './helpers/bridge-env'

const exec = promisify(execFile)

/** One argument as Rust's `std::process::Command` writes it on Windows
 *  (`make_command_line` and `append_arg`): a quote is always escaped with a
 *  backslash and the backslashes before it doubled; the argument is quoted
 *  when it has a space, a tab or nothing in it, and the program always. */
function rustQuote(arg: string, always = false): string {
  const quote = always || arg === '' || /[ \t]/.test(arg)
  let out = quote ? '"' : ''
  let backslashes = 0
  for (const char of arg) {
    if (char === '\\') backslashes += 1
    else {
      if (char === '"') out += '\\'.repeat(backslashes + 1)
      backslashes = 0
    }
    out += char
  }
  return quote ? out + '\\'.repeat(backslashes) + '"' : out
}

/** A first ask with a quote, an apostrophe, a glob and backslashes in it. */
const ASK = 'it\'s a *.md "quote" C:\\x\\\\y'

const windows = process.platform === 'win32'
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe.skipIf(!windows)('Windows agent hook launchers', () => {
  async function setup() {
    const root = await mkdtemp(join(tmpdir(), 'holi-agent-hook-'))
    roots.push(root)
    const userData = join(root, 'user data')
    await mkdir(userData, { recursive: true })
    const git = (await exec('where.exe', ['git'])).stdout.split(/\r?\n/)[0]!.trim()
    const gitRoot = join(git, '..', '..')
    const shell = join(gitRoot, 'bin', 'sh.exe')
    const fallbackDir = await installNodeFallback(userData, process.execPath)
    const systemPath = (process.env.PATH ?? '')
      .split(delimiter)
      .filter((entry) => !/node/i.test(entry))
    const path = [
      join(gitRoot, 'usr', 'bin'),
      join(gitRoot, 'bin'),
      ...systemPath,
      fallbackDir,
    ].join(delimiter)
    const env = { ...process.env, PATH: path }
    const nodePath = resolveBundledWindowsNode()
    if (!nodePath) throw new Error('Bundled Windows Node is required')
    const dispatched: unknown[] = []
    let checkResult = {
      value: ['invalid record: missing required field name'],
      text: 'invalid record: missing required field name',
    }
    const server = createBridgeServer({
      log: () => {},
      cli: {
        dispatch: async (invocation) => {
          dispatched.push(invocation)
          return checkResult
        },
        commands: () => [
          {
            name: 'store.check',
            cli: { args: ['path'], summary: 'check a record' },
          },
        ],
        rootFor: async () => root,
      },
    })
    await server.start()
    const token = server.tokenForVault('owner/repo')
    await writeVaultEnv(root, bridgeLines(server.port()!, token))
    return {
      root,
      userData,
      shell,
      env,
      server,
      token,
      dispatched,
      nodePath,
      acceptRecord: () => {
        checkResult = { value: [], text: '' }
      },
    }
  }

  it('runs the installed signal command into the registered signal route', async () => {
    const x = await setup()
    const signals: unknown[] = []
    registerSignalRoute(x.server, {
      onSignal: (_remote, session, signal) => signals.push({ session, signal }),
    })
    try {
      const bin = join(x.userData, 'bin')
      await installSignalCommand(bin)
      await exec(
        x.shell,
        [join(bin, 'holi-signal'), 'status', '--context', '42.4', '--model', 'Codex'],
        {
          cwd: x.root,
          env: { ...x.env, HOLI_AGENT_SESSION: 'p123456789abc' },
          timeout: 10000,
        },
      )
      expect(signals).toEqual([
        {
          session: 'p123456789abc',
          signal: { kind: 'status', contextPercent: 42, model: 'Codex' },
        },
      ])
    } finally {
      await x.server.stop()
    }
  })

  it('executes native SessionStart and notify hooks through production ownership routes', async () => {
    const x = await setup()
    const starts: unknown[] = []
    const completions: unknown[] = []
    registerCodexRoutes(x.server, {
      onSessionStart: (_remote, session, generation, conversationId) =>
        starts.push({ session, generation, conversationId }),
      onTurnComplete: (_remote, session, generation, about) =>
        completions.push({ session, generation, about }),
      onTurn: () => {
        throw new Error('Codex completion must use native ownership admission')
      },
    })
    try {
      await mkdir(join(x.root, '.holi'), { recursive: true })
      await writeFile(join(x.root, '.holi/vault'), 'owner/repo')
      const env = {
        ...x.env,
        HOLI_AGENT_SESSION: 'p123456789abc',
        HOLI_AGENT_GENERATION: 'a'.repeat(32),
        HOLI_AGENT_VAULT_ROOT: x.root,
      }
      const sessionStart = JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: '123e4567-e89b-42d3-a456-426614174000',
        source: 'startup',
      })
      await mkdir(join(x.root, '.codex'), { recursive: true })
      await reconcileCodexSessionStart(x.root)
      const installed = JSON.parse(await readFile(join(x.root, '.codex/hooks.json'), 'utf8'))
      const sessionStartCommand = installed.hooks.SessionStart.flatMap(
        (group: { hooks: { commandWindows?: string }[] }) => group.hooks,
      ).find((hook: { commandWindows?: string }) => hook.commandWindows)?.commandWindows
      if (!sessionStartCommand) throw new Error('Installed Codex hook has no Windows command')
      const invokeSessionStart = async (childEnv: NodeJS.ProcessEnv) => {
        const child = spawn('cmd.exe', ['/C', `"${sessionStartCommand}"`], {
          cwd: x.root,
          env: childEnv,
          stdio: ['pipe', 'ignore', 'ignore'],
          windowsVerbatimArguments: true,
          timeout: 10000,
        })
        child.stdin.end(sessionStart)
        await new Promise<void>((resolve, reject) => {
          child.once('error', reject)
          child.once('close', (code) =>
            code === 0 ? resolve() : reject(new Error(`SessionStart hook exited ${code}`)),
          )
        })
      }
      await invokeSessionStart(env)
      await invokeSessionStart({ ...env, HOLI_AGENT_GENERATION: 'invalid' })
      const launch = codexProvider({ resolveBin: () => 'codex' }).terminal({
        root: x.root,
        configDir: join(x.root, '.codex'),
        binDir: join(x.userData, 'bin'),
      })
      const override = launch?.args.find((arg) => arg.startsWith('notify='))
      if (!override) throw new Error('Codex was launched without its notify hook')
      const argv = JSON.parse(override.slice('notify='.length)) as string[]
      // Codex's payload: its cwd is a Windows path, whose backslashes JSON doubles.
      const payload = JSON.stringify({
        type: 'agent-turn-complete',
        'thread-id': '123e4567-e89b-42d3-a456-426614174000',
        'turn-id': '1',
        cwd: x.root,
        'input-messages': [ASK],
        'last-assistant-message': 'done',
      })
      // Started the way Codex starts it: Rust's command line, verbatim, and
      // a PATH that holds Git's `cmd` folder and System32, as a default
      // Git for Windows install leaves it (no `sh`).
      // Git's root from `git --exec-path` (`<root>/mingw64/libexec/git-core`),
      // whichever of its folders comes first on this machine's PATH.
      const execPath = (await exec('git', ['--exec-path'])).stdout.trim()
      const gitCmd = join(execPath, '..', '..', '..', 'cmd')
      expect((await stat(join(gitCmd, 'git.exe'))).isFile()).toBe(true)
      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
      const hookEnv = {
        PATH: [gitCmd, join(systemRoot, 'System32')].join(delimiter),
        SystemRoot: systemRoot,
        HOLI_AGENT_SESSION: env.HOLI_AGENT_SESSION,
        HOLI_AGENT_GENERATION: env.HOLI_AGENT_GENERATION,
        HOLI_AGENT_VAULT_ROOT: env.HOLI_AGENT_VAULT_ROOT,
      }
      await new Promise<void>((resolve, reject) => {
        const child = spawn(argv[0]!, [...argv.slice(1), payload].map(rustQuote), {
          argv0: rustQuote(argv[0]!, true),
          cwd: x.root,
          env: hookEnv,
          stdio: 'ignore',
          windowsVerbatimArguments: true,
          timeout: 10000,
        })
        child.once('error', reject)
        child.once('close', (code) =>
          code === 0 ? resolve() : reject(new Error(`notify hook exited ${code}`)),
        )
      })
      expect(starts).toEqual([
        {
          session: 'p123456789abc',
          generation: 'a'.repeat(32),
          conversationId: '123e4567-e89b-42d3-a456-426614174000',
        },
      ])
      expect(completions).toEqual([
        {
          session: 'p123456789abc',
          generation: 'a'.repeat(32),
          about: {
            name: ASK,
            conversationId: '123e4567-e89b-42d3-a456-426614174000',
          },
        },
      ])
    } finally {
      await x.server.stop()
    }
  })

  it('runs the shipped vault-app hook through the installed CLI store.check contract', async () => {
    const x = await setup()
    try {
      const binding = {
        descriptorPath: join(x.userData, 'vault-cli-endpoint.json'),
        binDir: join(x.userData, 'vault-bin'),
      }
      const cli = await installHoliCli(x.userData, 'win32', binding)
      await writeFile(
        binding.descriptorPath,
        JSON.stringify({ host: '127.0.0.1', port: x.server.port(), token: x.token }, null, 2) +
          '\n',
      )
      const hook = join(x.root, 'vault-app-check.mjs')
      await copyFile(
        join(
          process.cwd(),
          'src/plugins/apps/main/vault/shipped/.claude/hooks/vault-app-check.mjs',
        ),
        hook,
      )
      const app = join(x.root, 'demo.app', 'data', 'things', 'record.json')
      await mkdir(join(x.root, 'demo.app/data/things'), { recursive: true })
      await writeFile(app, '{}')
      const result = await new Promise<{ stdout: string }>((resolve, reject) => {
        const child = spawn(x.nodePath, [hook], {
          cwd: x.root,
          env: { ...x.env, HOLI_BIN: cli },
          timeout: 10000,
        })
        let stdout = ''
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
        child.on('error', reject)
        child.on('close', (code) =>
          code === 0 ? resolve({ stdout }) : reject(new Error(`hook exited ${code}`)),
        )
        child.stdin.on('error', reject)
        child.stdin.end(JSON.stringify({ cwd: x.root, tool_input: { file_path: app } }))
      })
      const output = JSON.parse(result.stdout) as {
        hookSpecificOutput?: { additionalContext?: string }
      }
      expect(output.hookSpecificOutput?.additionalContext).toContain(
        'invalid record: missing required field name',
      )
      expect(x.dispatched).toHaveLength(1)
      const invocation = x.dispatched[0] as { params: { path: string } }
      expect(invocation).toMatchObject({ name: 'store.check', remote: 'owner/repo' })
      expect(resolvePath(x.root, invocation.params.path)).toBe(app)

      x.acceptRecord()
      await writeFile(app, '{"name":"valid"}')
      const valid = await new Promise<string>((resolve, reject) => {
        const child = spawn(x.nodePath, [hook], { cwd: x.root, env: { ...x.env, HOLI_BIN: cli } })
        let stdout = ''
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
        child.on('error', reject)
        child.on('close', (code) =>
          code === 0 ? resolve(stdout) : reject(new Error(`hook exited ${code}`)),
        )
        child.stdin.on('error', reject)
        child.stdin.end(JSON.stringify({ cwd: x.root, tool_input: { file_path: app } }))
      })
      expect(valid).toBe('')
      expect(x.dispatched.slice(1)).toContainEqual(expect.objectContaining({ name: 'store.check' }))
    } finally {
      await x.server.stop()
    }
  })
})
