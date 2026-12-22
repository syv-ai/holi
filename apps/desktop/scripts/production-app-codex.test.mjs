import assert from 'node:assert/strict'
import fs, {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createConnection, createServer } from 'node:net'
import { once } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { prepareProductionCodex, stageProductionCodex } from './production-app-codex.mjs'
import { createOwnedProcesses } from './owned-processes.mjs'

const roots = []
test.afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

async function root() {
  const path = await mkdtemp(join(tmpdir(), 'holi-codex-stage-'))
  roots.push(path)
  return path
}

test('installer is pinned to isolated public npm configuration and failure leaves removable owned files', async () => {
  const directory = await root()
  let options
  await assert.rejects(
    stageProductionCodex({
      root: directory,
      run: async (_command, _args, opts) => {
        options = opts
        throw new Error('synthetic installer failure')
      },
    }),
    /synthetic installer failure/,
  )
  assert.equal(options.env.npm_config_registry, 'https://registry.npmjs.org/')
  assert.equal(options.env.npm_config_userconfig.startsWith(directory), true)
  assert.equal(options.env.npm_config_globalconfig.startsWith(directory), true)
  assert.equal(options.env.npm_config_ignore_scripts, 'true')
  assert.equal(
    await readFile(options.env.npm_config_userconfig, 'utf8'),
    'ignore-scripts=true\naudit=false\nfund=false\n',
  )
  assert.deepEqual((await readdir(directory)).sort(), ['codex-npm-home'])
})

async function prepareFixture(t, { simulateNative = false } = {}) {
  const directory = await root()
  const installation = join(directory, 'codex-install')
  const platform = process.platform
  const arch = process.arch
  const platformName = `@openai/codex-${platform}-${arch}`
  const triple =
    platform === 'darwin'
      ? arch === 'arm64'
        ? 'aarch64-apple-darwin'
        : 'x86_64-apple-darwin'
      : arch === 'arm64'
        ? 'aarch64-unknown-linux-musl'
        : 'x86_64-unknown-linux-musl'
  const packageRoot = join(installation, 'node_modules/@openai/codex')
  const nativeRoot = join(installation, 'node_modules', platformName)
  const executable = join(nativeRoot, 'vendor', triple, 'bin/codex')
  await mkdir(join(packageRoot, 'bin'), { recursive: true })
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(
    join(packageRoot, 'package.json'),
    JSON.stringify({
      name: '@openai/codex',
      version: '0.166.0',
      optionalDependencies: { [platformName]: `npm:@openai/codex@0.166.0-${platform}-${arch}` },
    }),
  )
  await writeFile(join(packageRoot, 'bin/codex.js'), 'launcher')
  await writeFile(
    join(nativeRoot, 'package.json'),
    JSON.stringify({ name: '@openai/codex', version: `0.166.0-${platform}-${arch}` }),
  )
  const binary = Buffer.alloc(64)
  if (platform === 'darwin') Buffer.from('cffaedfe', 'hex').copy(binary)
  else {
    Buffer.from('7f454c46', 'hex').copy(binary)
    binary[4] = 2
    binary[5] = 1
    binary.writeUInt16LE(2, 16)
    binary.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
  }
  if (simulateNative) await copyFile(process.execPath, executable)
  else await writeFile(executable, binary)
  await chmod(executable, 0o700)
  const server = createServer()
  t.after(() => new Promise((resolve) => server.close(() => resolve())))
  await new Promise((resolve, reject) =>
    server.listen(0, '127.0.0.1', resolve).once('error', reject),
  )
  const { port } = server.address()
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  const inner = join(directory, 'worker', 'runtime')
  await mkdir(inner, { recursive: true, mode: 0o700 })
  const codex = await prepareProductionCodex({
    root: inner,
    stageRoot: directory,
    installation,
    port,
  })
  t.after(() => codex.close())
  return { codex, inner, executable, port }
}

test('production Codex config is trust-free, read-only and points at the fixture endpoint', async (t) => {
  const { codex, inner, executable, port } = await prepareFixture(t)
  const config = await readFile(join(codex.config, 'config.toml'), 'utf8')
  assert.doesNotMatch(config, /approval_policy\s*=/)
  assert.match(config, /sandbox_mode = "read-only"/)
  assert.match(config, /model_provider = "synthetic"/)
  assert.match(config, new RegExp(`http://127\\.0\\.0\\.1:${port}/v1`))
  assert.equal(codex.executable, await realpath(executable))
  assert.equal(codex.config, join(inner, 'codex-home'))
  const response = await fetch(`${codex.endpoint}/v1/models`, { signal: AbortSignal.timeout(2000) })
  assert.equal(response.status, 503)
  await response.text()
  assert.deepEqual(codex.requests, [
    {
      method: 'GET',
      path: '/v1/models',
      bytes: 0,
      completion: 'complete',
      admitted: false,
      responseId: null,
    },
  ])
})

test('system configuration or an unreadable system path refuses staging before any writes or installer', async (t) => {
  const directory = await root()
  const system = await root()
  const lstat = fs.lstat
  let unreadable = false
  const lookup = t.mock.method(fs, 'lstat', async (path, ...args) => {
    if (path !== '/etc/codex') return lstat(path, ...args)
    if (unreadable) throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    return lstat(system, ...args)
  })
  syncBuiltinESMExports()
  try {
    let installations = 0
    const options = {
      root: directory,
      run: () => {
        installations++
      },
    }
    await assert.rejects(stageProductionCodex(options), /refuses system configuration/)
    await assert.rejects(
      prepareProductionCodex({ root: directory, installation: join(directory, 'codex-install') }),
      /refuses system configuration/,
    )
    unreadable = true
    await assert.rejects(stageProductionCodex(options), /cannot verify absence/i)
    assert.equal(installations, 0)
    assert.deepEqual(await readdir(directory), [])
  } finally {
    lookup.mock.restore()
    syncBuiltinESMExports()
  }
})

test('logs generation at headers without storing secrets, including interrupted and oversized posts', async (t) => {
  const { codex, port } = await prepareFixture(t)
  const signal = AbortSignal.timeout(3000)
  const connect = async () => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    t.after(() => socket.destroy())
    await once(socket, 'connect', { signal })
    socket.on('error', () => {})
    return socket
  }
  const interrupted = await connect()
  interrupted.write(
    'POST /v1/responses?token=synthetic-secret HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer synthetic-secret\r\nContent-Length: 100\r\n\r\n',
  )
  while (codex.requests.length === 0) await sleep(10, undefined, { signal })
  assert.deepEqual(codex.requests, [
    {
      method: 'POST',
      path: '/v1/responses',
      bytes: 0,
      completion: 'incomplete',
      admitted: false,
      responseId: null,
    },
  ])
  const interruptedClose = once(interrupted, 'close', { signal })
  interrupted.destroy()
  await interruptedClose

  const oversized = await connect()
  const oversizedClose = new Promise((resolve) => oversized.once('close', resolve))
  oversized.setTimeout(3000, () => oversized.destroy())
  oversized.write(
    'POST /v1/responses HTTP/1.1\r\nHost: localhost\r\nContent-Length: 131072\r\n\r\n',
  )
  oversized.write(Buffer.alloc(131072, 'x'))
  await oversizedClose
  assert.deepEqual(codex.requests, [
    {
      method: 'POST',
      path: '/v1/responses',
      bytes: 0,
      completion: 'incomplete',
      admitted: false,
      responseId: null,
    },
    {
      method: 'POST',
      path: '/v1/responses',
      bytes: 65536,
      completion: 'oversized',
      admitted: false,
      responseId: null,
    },
  ])
})

test(
  'refuses to close transport until the synthetic native executable and known PTY session drain',
  {
    skip: process.platform !== 'linux' && 'requires Linux procfs',
  },
  async (t) => {
    const { codex } = await prepareFixture(t, { simulateNative: true })
    const owned = createOwnedProcesses()
    const launch = async (executable) => {
      const record = owned.start(
        executable,
        ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000)'],
        { env: {} },
      )
      await once(record.child.stdout, 'data', { signal: AbortSignal.timeout(3000) })
      return record
    }
    try {
      const native = await launch(codex.executable)
      await assert.rejects(codex.close(), /native or PTY processes remain/)
      const response = await fetch(`${codex.endpoint}/v1/models`, {
        signal: AbortSignal.timeout(2000),
      })
      assert.equal(response.status, 503)
      await response.text()
      await owned.stop(native)

      const session = await launch(process.execPath)
      await assert.rejects(
        codex.close({ ptySession: session.child.pid }),
        /native or PTY processes remain/,
      )
      await owned.stop(session)
    } finally {
      await owned.stopAll()
    }
  },
)

test('staging rejects installation paths outside its owned root before invoking npm', async () => {
  const directory = await root()
  let invoked = false
  await assert.rejects(
    stageProductionCodex({
      root: directory,
      installation: join(directory, '..', 'foreign-install'),
      run: async () => {
        invoked = true
      },
    }),
    /escaped its owned root/,
  )
  assert.equal(invoked, false)
})

test('preparing the worker fixture refuses a symlinked stage without creating provider state', async () => {
  const directory = await root()
  const foreign = await root()
  const worker = await root()
  const installation = join(directory, 'codex-install')
  await symlink(foreign, installation)
  await assert.rejects(
    prepareProductionCodex({ root: worker, stageRoot: directory, installation, port: 0 }),
    /not an owned directory/,
  )
  assert.deepEqual(await readdir(worker), [])
  assert.deepEqual(await readdir(foreign), [])
})
