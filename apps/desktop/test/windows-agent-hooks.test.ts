import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join, resolve as resolvePath } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { installNodeFallback } from '../src/main/bridge/node-fallback'
import { createBridgeServer } from '../src/main/bridge/server'
import { installSignalCommand, registerSignalRoute } from '../src/plugins/agent/main/harness/signal'
import { codexProvider, registerCodexRoutes } from '../src/plugins/agent/main/codex'
import { reconcileCodexSessionStart } from '../src/plugins/agent/main/codex/hook-config'
import { installHoliCli } from '../src/main/bridge/cli'
import { claudeProvider } from '../src/plugins/agent/main/claude'
import { buildAgentEnv, holiExecutable } from '../src/plugins/agent/main/claude/cli'
import { resolveBundledWindowsNode } from '../src/main/windows-node-runtime'
import { bridgeLines, writeVaultEnv } from './helpers/bridge-env'

const exec = promisify(execFile)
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
      gitCmd: join(gitRoot, 'cmd'),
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
      const base = Object.fromEntries(
        Object.entries(env).filter(([key]) => key.toUpperCase() !== 'PATH'),
      )
      const target = { root: x.root, configDir: '', binDir: join(x.userData, 'bin') }
      const provider = (Path: string) =>
        codexProvider({ base: { ...base, Path }, resolveBin: () => 'codex.exe' })
      const fakeCmd = join(x.root, 'incomplete git', 'cmd')
      await mkdir(fakeCmd, { recursive: true })
      await writeFile(join(fakeCmd, 'git.exe'), '')
      expect(() => provider(fakeCmd).terminal(target)).toThrow(/sh\.exe/)
      const terminal = provider(x.gitCmd).terminal(target, {
        session: 'p123456789abc',
        generation: 'a'.repeat(32),
      })
      if (!terminal) throw new Error('Codex terminal is unavailable')
      const override = terminal.args.find((arg) => arg.startsWith('notify='))
      if (!override) throw new Error('Missing Codex notify hook')
      const argv = JSON.parse(override.slice('notify='.length)) as string[]
      expect(argv[0]).toBe(x.shell)
      const bashGit = await exec(x.shell, ['-lc', 'cygpath -aw "$(command -v git)"'], {
        cwd: x.root,
        env: x.env,
        timeout: 10000,
      })
      const bash = provider(dirname(bashGit.stdout.trim())).terminal(target)
      expect(bash?.args).toContain(override)
      const payload = JSON.stringify({
        type: 'agent-turn-complete',
        'input-messages': ['Ada’s "café"; $(touch injected-marker)'],
        'thread-id': '123e4567-e89b-42d3-a456-426614174000',
      })
      await exec(argv[0]!, [...argv.slice(1), payload], {
        cwd: x.root,
        env: terminal.env,
        timeout: 10000,
      })
      await expect(readFile(join(x.root, 'injected-marker'))).rejects.toThrow()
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
            name: 'Ada’s "café"; $(touch injected-marker)',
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
      await installHoliCli(x.userData, 'win32', binding)
      const config = await claudeProvider({
        userData: x.userData,
        holiBin: () => holiExecutable(binding.binDir),
        systemPrefersDark: () => false,
        resolveBin: () => null,
      }).configure({ root: x.root, remote: 'owner/repo' })
      if (!config) throw new Error('Missing Claude settings')
      const settings = JSON.parse(await readFile(join(config.dir, 'settings.json'), 'utf8'))
      const agentEnv = buildAgentEnv(x.env, { binDir: binding.binDir })
      expect(settings.env.HOLI_BIN).toBe(agentEnv.HOLI_BIN)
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
          env: agentEnv,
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
        const child = spawn(x.nodePath, [hook], { cwd: x.root, env: agentEnv })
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

      const brokenEnv = buildAgentEnv(x.env, {
        binDir: join(x.userData, 'missing-holi-bin'),
        platform: 'win32',
      })
      const failed = await new Promise<string>((resolve, reject) => {
        const child = spawn(x.nodePath, [hook], { cwd: x.root, env: brokenEnv })
        let stdout = ''
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
        child.on('error', reject)
        child.on('close', (code) =>
          code === 0 ? resolve(stdout) : reject(new Error(`hook exited ${code}`)),
        )
        child.stdin.on('error', reject)
        child.stdin.end(JSON.stringify({ cwd: x.root, tool_input: { file_path: app } }))
      })
      expect(failed).toContain('holi store check could not run')
      expect(failed).toContain('check that HOLI_BIN points to the Holi CLI')
      expect(failed).not.toContain(brokenEnv.HOLI_BIN)
    } finally {
      await x.server.stop()
    }
  })
})
