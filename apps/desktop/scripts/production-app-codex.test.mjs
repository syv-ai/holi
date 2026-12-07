import assert from 'node:assert/strict'
import {
  chmod,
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
import { createServer } from 'node:net'
import test from 'node:test'
import { prepareProductionCodex, stageProductionCodex } from './production-app-codex.mjs'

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

test('production Codex config is trust-free, read-only and points at the fixture endpoint', async (t) => {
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
  await writeFile(executable, binary)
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
  const config = await readFile(join(codex.config, 'config.toml'), 'utf8')
  assert.match(config, /approval_policy = "untrusted"/)
  assert.match(config, /sandbox_mode = "read-only"/)
  assert.match(config, /model_provider = "synthetic"/)
  assert.match(config, new RegExp(`http://127\\.0\\.0\\.1:${port}/v1`))
  assert.equal(codex.executable, await realpath(executable))
  assert.equal(codex.config, join(inner, 'codex-home'))
  const response = await fetch(`${codex.endpoint}/v1/models`, { signal: AbortSignal.timeout(2000) })
  assert.equal(response.status, 503)
  await response.text()
  assert.deepEqual(codex.requests, [{ method: 'GET', path: '/v1/models', bytes: 0 }])
})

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
