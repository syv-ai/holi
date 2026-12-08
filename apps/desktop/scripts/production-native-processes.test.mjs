import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  listNativeProcesses,
  listPtySession,
  preparePiProcessBinding,
} from './production-native-processes.mjs'

const skip = process.platform !== 'linux' && 'requires Linux procfs and util-linux script'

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
