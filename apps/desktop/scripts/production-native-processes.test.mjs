import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createConnection, createServer } from 'node:net'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  listNativeProcesses,
  listPtySession,
  prepareClaudeProcessBinding,
  preparePiProcessBinding,
} from './production-native-processes.mjs'

const skip = process.platform !== 'linux' && 'requires Linux procfs and util-linux script'

test('native process observation preserves empty command arguments', { skip }, async () => {
  const executable = await realpath(process.execPath)
  const child = spawn(executable, ['-e', 'setInterval(() => {}, 1000)', '', 'middle', '', ''], {
    env: { PATH: '/usr/bin:/bin' },
    stdio: 'ignore',
  })
  const exited = once(child, 'exit')
  try {
    const deadline = Date.now() + 5000
    let observed
    while (!observed && Date.now() < deadline) {
      observed = (await listNativeProcesses({ executable }, { binding: true })).find(
        ({ pid }) => pid === child.pid,
      )
      if (!observed) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert(observed)
    assert.deepEqual(observed.args, ['-e', 'setInterval(() => {}, 1000)', '', 'middle', '', ''])
  } finally {
    child.kill('SIGTERM')
    await exited
  }
})

for (const mode of ['bound', 'wrong-script', 'wrong-session']) {
  test(`native process binding after title change: ${mode}`, { skip, timeout: 15000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-binding-'), { mode: 0o700 })
    const config = join(root, 'config')
    const script = join(root, 'fixture.mjs')
    await mkdir(config, { mode: 0o700 })
    const executable = await realpath(process.execPath)
    const conversation = '046ccca7-e0ce-4a2a-a2c2-1442822fac47'
    await writeFile(
      script,
      `
process.title = 'pi'
process.stdout.write('ready\\n')
await new Promise((resolve) => process.stdin.once('data', resolve))
`,
    )
    const bindingApi = await preparePiProcessBinding({ root, executable, script, config })
    const launchedScript = mode === 'wrong-script' ? join(root, 'other.mjs') : script
    if (launchedScript !== script) await writeFile(launchedScript, await readFile(script))
    const launch = [
      executable,
      ...bindingApi.nodeArgs,
      launchedScript,
      '--session-id',
      mode === 'wrong-session' ? '6b2c7894-e2b4-4c65-90fe-c10cc44282eb' : conversation,
    ]
    const command = launch.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(' ')
    const child = spawn('script', ['-q', '-e', '-c', `exec ${command}`, '/dev/null'], {
      cwd: root,
      env: { HOME: root, PATH: '/usr/bin:/bin', PI_CODING_AGENT_DIR: config },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const exited = once(child, 'exit')
    try {
      await Promise.race([
        once(child.stdout, 'data'),
        exited.then(() => {
          throw new Error('fixture exited before readiness')
        }),
      ])
      if (mode !== 'bound') {
        await assert.rejects(
          bindingApi.bind({
            ppid: child.pid,
            cwd: root,
            conversation,
            signal: new AbortController().signal,
          }),
        )
        child.stdin.end('done\n')
        await exited
        return
      }
      const identity = await bindingApi.bind({
        ppid: child.pid,
        cwd: root,
        conversation,
        signal: new AbortController().signal,
      })
      assert.equal(identity.pid > 0, true)
      assert.equal(identity.ppid, child.pid)
      assert.equal(identity.proof, 'node-signal-report')
      assert.equal(identity.script, script)
      assert.equal(identity.environmentVariables, undefined)
      assert.deepEqual(await listNativeProcesses({ executable, script }, { binding: true }), [])
      assert.equal(identity.cwd, await realpath(root))
      assert.equal(identity.conversation, conversation)
      assert.match(identity.startTicks, /^[1-9]\d*$/)
      const observed = (await bindingApi.list({ binding: true })).find(
        ({ pid }) => pid === identity.pid,
      )
      assert.deepEqual(observed, identity)
      assert.deepEqual(
        (await bindingApi.list({ binding: true })).find(({ pid }) => pid === identity.pid),
        identity,
      )
      assert(
        (await listPtySession(identity.sid)).some(
          ({ pid, startTicks }) => pid === identity.pid && startTicks === identity.startTicks,
        ),
      )
      child.stdin.end('done\n')
      await exited
      assert.equal(
        (await bindingApi.list({ binding: true })).some(({ pid }) => pid === identity.pid),
        false,
      )
      assert.deepEqual(
        await listNativeProcesses({ executable, script: `${script}.wrong` }, { binding: true }),
        [],
      )
    } finally {
      if (child.exitCode === null) child.kill('SIGTERM')
      await exited.catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
  })
}

test(
  'Pi binding admits a new generation only after the prior process and PTY drain',
  { skip, timeout: 20000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-generations-'), { mode: 0o700 })
    const config = join(root, 'config')
    const script = join(root, 'fixture.mjs')
    const executable = await realpath(process.execPath)
    const conversations = [
      '046ccca7-e0ce-4a2a-a2c2-1442822fac47',
      '6b2c7894-e2b4-4c65-90fe-c10cc44282eb',
    ]
    await mkdir(config, { mode: 0o700 })
    await writeFile(
      script,
      "process.stdout.write('ready\\n'); await new Promise((resolve) => process.stdin.once('data', resolve))\n",
    )
    const api = await preparePiProcessBinding({ root, executable, script, config })
    const launch = async (conversation) => {
      const args = [executable, ...api.nodeArgs, script, '--session-id', conversation]
      const command = args.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(' ')
      const child = spawn('script', ['-q', '-e', '-c', `exec ${command}`, '/dev/null'], {
        cwd: root,
        env: { HOME: root, PATH: '/usr/bin:/bin', PI_CODING_AGENT_DIR: config },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const exited = once(child, 'exit')
      const generation = { child, exited }
      try {
        let output = ''
        while (!output.replaceAll('\r', '').includes('ready\n')) {
          const [chunk] = await Promise.race([
            once(child.stdout, 'data'),
            exited.then(() => {
              throw new Error('Pi generation exited before readiness')
            }),
          ])
          output += chunk.toString()
        }
        return generation
      } catch (error) {
        child.kill('SIGTERM')
        await exited
        throw error
      }
    }
    let generation
    try {
      generation = await launch(conversations[0])
      const first = await api.bind({
        ppid: generation.child.pid,
        cwd: root,
        conversation: conversations[0],
        signal: new AbortController().signal,
      })
      assert.deepEqual(
        await api.bind({
          ppid: generation.child.pid,
          cwd: root,
          conversation: conversations[0],
          signal: new AbortController().signal,
        }),
        first,
      )
      generation.child.stdin.end('done\n')
      await generation.exited
      generation = await launch(conversations[1])
      const second = await api.bind({
        ppid: generation.child.pid,
        cwd: root,
        conversation: conversations[1],
        signal: new AbortController().signal,
      })
      assert.notEqual(second.startTicks, first.startTicks)
      assert.equal(second.conversation, conversations[1])
      generation.child.stdin.end('done\n')
      await generation.exited
    } finally {
      if (generation?.child.exitCode === null) generation.child.kill('SIGTERM')
      await generation?.exited.catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  'Claude binding observes owned config and refuses wrong cwd or config',
  { skip, timeout: 15000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-claude-binding-'), { mode: 0o700 })
    const profile = join(root, 'profile')
    const workspace = join(root, 'workspace')
    const config = join(profile, 'agent-config', 'holi-production-alpha-1741b2e0')
    const executable = join(root, 'node')
    const fixture = join(root, 'fixture.mjs')
    let child
    let exited
    try {
      await mkdir(workspace)
      await mkdir(join(profile, 'agent-config'), { recursive: true, mode: 0o700 })
      await copyFile(await realpath(process.execPath), executable)
      const ready = join(root, 'ready.json')
      await writeFile(
        fixture,
        `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(ready)}, JSON.stringify({pid: process.pid, ppid: process.ppid})); await new Promise((resolve) => process.stdin.once('data', resolve))\n`,
      )
      const api = await prepareClaudeProcessBinding({ root, executable, profile, config })
      await assert.rejects(readFile(config), { code: 'ENOENT' })
      await mkdir(config, { mode: 0o700 })
      const command = [executable, fixture]
        .map((arg) => `'${arg.replaceAll("'", "'\\''")}'`)
        .join(' ')
      child = spawn('script', ['-q', '-e', '-c', `exec ${command}`, '/dev/null'], {
        cwd: workspace,
        env: { PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: config },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      exited = once(child, 'exit')
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          const report = JSON.parse(await readFile(ready, 'utf8'))
          assert.equal(report.ppid, child.pid)
          break
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          if (attempt === 99) throw new Error('Claude fixture did not become ready')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      }
      await assert.rejects(
        api.bind({ ppid: child.pid, cwd: root, signal: new AbortController().signal }),
      )
      const identity = await api.bind({
        ppid: child.pid,
        cwd: workspace,
        signal: new AbortController().signal,
      })
      assert.equal(identity.ppid, child.pid)
      assert.equal(identity.cwd, await realpath(workspace))
      assert.equal(identity.CLAUDE_CONFIG_DIR, config)
      assert.equal(identity.executable, await realpath(executable))
      assert.deepEqual(
        await api.bind({
          pid: identity.pid,
          ppid: child.pid,
          cwd: workspace,
          signal: new AbortController().signal,
        }),
        identity,
      )
      assert.deepEqual(api.ownedGenerations(), [identity])
      const background = await api.background({ signal: new AbortController().signal })
      assert(
        background.some(
          ({ pid, startTicks, role }) =>
            pid === identity.pid && startTicks === identity.startTicks && role === 'worker',
        ),
      )
      assert.deepEqual(
        (await api.list({ binding: true })).find(({ pid }) => pid === identity.pid),
        identity,
      )
      assert.deepEqual(
        (await api.list({ binding: true })).find(({ pid }) => pid === identity.pid),
        identity,
      )
      const wrongConfig = join(profile, 'agent-config', 'holi-production-beta-169a8e9c')
      await mkdir(wrongConfig, { recursive: true })
      const wrongApi = await prepareClaudeProcessBinding({
        root,
        executable,
        profile,
        config: wrongConfig,
      })
      assert.equal((await wrongApi.list()).length, 1)
      await assert.rejects(
        wrongApi.bind({ ppid: child.pid, cwd: workspace, signal: new AbortController().signal }),
      )
      assert(
        (await listPtySession(identity.sid)).some(
          ({ pid, startTicks }) => pid === identity.pid && startTicks === identity.startTicks,
        ),
      )
      await api.drainBackground()
      await exited
      assert.equal(
        (await api.list({ binding: true })).some(({ pid }) => pid === identity.pid),
        false,
      )
      assert.deepEqual(api.ownedGenerations(), [identity])
    } finally {
      if (child && child.exitCode === null) child.kill('SIGTERM')
      await exited?.catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  'Claude login socket ownership rejects an unrelated loopback client',
  { skip, timeout: 15000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-claude-socket-'), { mode: 0o700 })
    const profile = join(root, 'profile')
    const workspace = join(root, 'workspace')
    const config = join(profile, 'agent-config', 'alpha')
    const executable = join(root, 'node')
    const fixture = join(root, 'fixture.mjs')
    const ready = join(root, 'ready')
    let child
    let exited
    let server
    try {
      await mkdir(workspace)
      await mkdir(config, { recursive: true })
      await copyFile(await realpath(process.execPath), executable)
      server = createServer()
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const port = server.address().port
      await writeFile(fixture, `import net from 'node:net'; import { writeFileSync } from 'node:fs'; const s = net.connect(${port}, '127.0.0.1', () => writeFileSync(${JSON.stringify(ready)}, 'ready')); await new Promise((resolve) => process.stdin.once('data', resolve))\n`)
      const api = await prepareClaudeProcessBinding({ root, executable, profile, config })
      child = spawn('script', ['-q', '-e', '-c', `exec '${executable}' '${fixture}' /login`, '/dev/null'], {
        cwd: workspace,
        env: { PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: config },
        stdio: ['pipe', 'ignore', 'ignore'],
      })
      exited = once(child, 'exit')
      const socket = await new Promise((resolve, reject) => {
        server.once('connection', resolve)
        exited.then(() => reject(new Error('Claude socket fixture exited')))
      })
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          await readFile(ready)
          break
        } catch {
          if (attempt === 99) throw new Error('Claude socket fixture did not become ready')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      }
      const identity = await api.bind({ ppid: child.pid, cwd: workspace, signal: new AbortController().signal })
      assert.equal(await api.verifyLoginSocket(identity, socket), true)
      const unrelatedServer = createServer()
      await new Promise((resolve) => unrelatedServer.listen(0, '127.0.0.1', resolve))
      const unrelatedAccepted = once(unrelatedServer, 'connection')
      const unrelatedClient = createConnection(unrelatedServer.address().port, '127.0.0.1')
      const unrelated = await unrelatedAccepted
      await assert.rejects(api.verifyLoginSocket(identity, unrelated))
      unrelatedClient.destroy()
      unrelated.destroy()
      unrelatedServer.close()
      socket.destroy()
      child.stdin.end('done\n')
      await exited
    } finally {
      if (child && child.exitCode === null) child.kill('SIGTERM')
      await exited?.catch(() => {})
      server?.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  'binding rejects an unidentifiable process without signaling',
  { skip, timeout: 5000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-reject-'), { mode: 0o700 })
    const config = join(root, 'config')
    const script = join(root, 'fixture.mjs')
    await mkdir(config, { mode: 0o700 })
    await writeFile(script, 'setInterval(() => {}, 1000)\n')
    try {
      const api = await preparePiProcessBinding({
        root,
        executable: process.execPath,
        script,
        config,
      })
      await assert.rejects(
        api.bind({
          ppid: -1,
          cwd: root,
          conversation: '046ccca7-e0ce-4a2a-a2c2-1442822fac47',
          signal: new AbortController().signal,
        }),
        /ambiguous|eligible/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  'process proof binds the native executable to its exact script and identity',
  { skip, timeout: 5000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-native-identity-'))
    let child
    try {
      const executable = await realpath(process.execPath)
      const script = join(await realpath(root), 'producer.mjs')
      await writeFile(script, "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)\n")
      const conversation = '046ccca7-e0ce-4a2a-a2c2-1442822fac47'
      child = spawn(executable, [script, '--session-id', conversation], {
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: root,
      })
      const exited = once(child, 'exit')
      try {
        await Promise.race([
          once(child.stdout, 'data'),
          exited.then(() => {
            throw new Error('native identity producer exited before readiness')
          }),
        ])
        const lookup = async () =>
          (await listNativeProcesses({ executable, script }, { binding: true })).find(
            ({ pid }) => pid === child.pid,
          )
        const first = await lookup()
        assert(first)
        assert.equal(first.executable, executable)
        assert.equal(first.ppid, process.pid)
        assert.equal(first.cwd, await realpath(root))
        assert.equal(first.conversation, conversation)
        assert.match(first.startTicks, /^[1-9]\d*$/)
        assert.deepEqual(await lookup(), first)
        assert(
          (await listPtySession(first.sid)).some(
            ({ pid, startTicks }) => pid === first.pid && startTicks === first.startTicks,
          ),
        )
        assert.deepEqual(
          await listNativeProcesses({ executable, script: `${script}.wrong` }, { binding: true }),
          [],
        )
        assert.deepEqual(await listNativeProcesses({ executable: script }, { binding: true }), [])
      } finally {
        child.kill('SIGTERM')
        await exited
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  'Pi RPC binding admits only the pinned no-tools pipe process',
  { skip, timeout: 15000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-rpc-binding-'), { mode: 0o700 })
    const config = join(root, 'config')
    const script = join(root, 'fixture.mjs')
    const executable = await realpath(process.execPath)
    const conversation = '046ccca7-e0ce-4a2a-a2c2-1442822fac47'
    await mkdir(config, { mode: 0o700 })
    await writeFile(
      script,
      "process.stdout.write('ready\\n'); await new Promise((resolve) => process.stdin.once('data', resolve))\n",
    )
    const api = await preparePiProcessBinding({ root, executable, script, config, mode: 'rpc' })
    const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`
    const launcher = join(root, 'pi-launcher')
    const command = [executable, ...api.nodeArgs, script].map(quote).join(' ')
    await writeFile(launcher, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 })
    const child = spawn(
      launcher,
      [
        '--mode',
        'rpc',
        '--no-tools',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-context-files',
        '--no-mcp',
        '--no-approve',
      ],
      {
        cwd: root,
        env: { HOME: root, PATH: '/usr/bin:/bin', PI_CODING_AGENT_DIR: config },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      },
    )
    const exited = once(child, 'exit')
    try {
      await Promise.race([
        once(child.stdout, 'data'),
        exited.then(() => {
          throw new Error('Pi RPC fixture exited before readiness')
        }),
      ])
      const identity = await api.bind({
        ppid: process.pid,
        cwd: root,
        signal: new AbortController().signal,
      })
      assert.equal(identity.pid, child.pid)
      assert.equal(identity.tty, 0)
      assert.match(identity.stdin, /^socket:\[\d+\]$/)
      assert.equal(identity.conversation, undefined)
      assert.equal(identity.proof, 'node-signal-report')
      child.stdin.end('done\n')
      await exited
      assert.equal((await api.list({ binding: true })).length, 0)
    } finally {
      if (child.exitCode === null) child.kill('SIGTERM')
      await exited.catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
  },
)
