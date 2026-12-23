import { mkdir, lstat, realpath, writeFile } from 'node:fs/promises'
import { prepareProductionModelTransport } from './production-model-transport.mjs'
import {
  reviewedPiRelease,
  verifyPiProvenance,
} from '../../../scripts/pi-native-tui-provenance.mjs'
import { listPtySession, preparePiProcessBinding } from './production-native-processes.mjs'
import { readCompletedHistory } from './production-native-history.mjs'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const version = '1.5.2'

export async function stageProductionPi({ root, run, signal, installation }) {
  signal?.throwIfAborted()
  const base = resolve(root)
  const target = resolve(installation ?? join(base, 'pi-install'))
  if (!target.startsWith(base + sep)) throw new Error('Pi installation escaped its owned root')
  const rootInfo = await lstat(base)
  if (!rootInfo.isDirectory() || rootInfo.uid !== process.getuid() || rootInfo.mode & 0o077)
    throw new Error('Pi staging root is not an owned private directory')
  if (installation === undefined) {
    await lstat(target).then(
      () => {
        throw new Error('Pi staging destination already exists')
      },
      (error) => {
        if (error.code !== 'ENOENT') throw error
      },
    )
    const home = join(base, 'pi-npm-home')
    await mkdir(home, { mode: 0o700 })
    const userConfig = join(home, 'user.npmrc')
    const globalConfig = join(home, 'global.npmrc')
    await writeFile(userConfig, 'ignore-scripts=true\naudit=false\nfund=false\n', {
      mode: 0o600,
      flag: 'wx',
    })
    await writeFile(globalConfig, 'ignore-scripts=true\naudit=false\nfund=false\n', {
      mode: 0o600,
      flag: 'wx',
    })
    await run(
      'npm',
      [
        'install',
        '--prefix',
        target,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--registry',
        'https://registry.npmjs.org/',
        `@earendil-works/pi-coding-agent@${version}`,
      ],
      {
        cwd: base,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          USERPROFILE: home,
          TMPDIR: home,
          npm_config_userconfig: userConfig,
          npm_config_globalconfig: globalConfig,
          npm_config_cache: join(home, 'cache'),
          npm_config_ignore_scripts: 'true',
          npm_config_registry: 'https://registry.npmjs.org/',
        },
        signal,
        timeoutMs: 120000,
        failOnOutputLimit: true,
        label: 'pinned credential-free Pi installation',
      },
    )
  }
  signal?.throwIfAborted()
  const rootReal = await realpath(base)
  const targetReal = await realpath(target)
  if (!targetReal.startsWith(rootReal + sep))
    throw new Error('Pi installation escaped its owned root')
  const provenance = await verifyPiProvenance({
    bin: join(targetReal, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'),
    expectedVersion: version,
  })
  if (
    provenance.version !== reviewedPiRelease.supportedVersion ||
    provenance.packageDigest !== reviewedPiRelease.reviewedBundleDigest
  )
    throw new Error('Pi package does not match the reviewed release')
  for (let path = provenance.executable; path !== rootReal; path = resolve(path, '..')) {
    const info = await lstat(path)
    if (info.uid !== process.getuid() || info.mode & 0o022)
      throw new Error('Pi executable is not owned by the fixture user')
  }
  return { installation: targetReal, provenance }
}

export async function prepareProductionPi({
  root,
  stageRoot = root,
  signal,
  installation,
  port,
  completion,
  rpc = false,
}) {
  signal?.throwIfAborted()
  if (!installation) throw new Error('Pi must be staged before preparing the fixture')
  const staged = await stageProductionPi({ root: stageRoot, signal, installation })
  signal?.throwIfAborted()
  const config = join(root, 'pi-config')
  await mkdir(config, { mode: 0o700 })
  if (completion)
    await mkdir(join(config, 'sessions', 'completed', 'archive'), { recursive: true, mode: 0o700 })
  await writeFile(
    join(config, 'models.json'),
    `${JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions', apiKey: 'fixture', models: [{ id: 'fixture-model', name: 'Synthetic local fixture', contextWindow: 8192, maxTokens: 1024 }] } } }, null, 2)}\n`,
    { mode: 0o600, flag: 'wx' },
  )
  await writeFile(
    join(config, 'settings.json'),
    `${JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture-model', theme: 'dark', quietStartup: true }, null, 2)}\n`,
    { mode: 0o600, flag: 'wx' },
  )
  const processBinding = await preparePiProcessBinding({
    root,
    executable: process.execPath,
    script: staged.provenance.executable,
    config,
    mode: rpc ? 'rpc' : 'pty',
  })
  const transport = await prepareProductionModelTransport({ port, completion })
  return {
    processBinding,
    provider: 'pi',
    provenance: staged.provenance,
    executable: process.execPath,
    script: staged.provenance.executable,
    config,
    sessionDir: completion ? pathToFileURL(join(config, 'sessions', 'completed')).href : undefined,
    installation: staged.installation,
    endpoint: transport.endpoint,
    port: transport.port,
    requests: transport.requests,
    readCompletedHistory({ cwd, conversationId, markers }) {
      return readCompletedHistory({ provider: 'pi', config, cwd, conversationId, markers })
    },
    get pendingCompletionCount() {
      return transport.pendingCompletionCount
    },
    releaseNextCompletion: () => transport.releaseNextCompletion(),
    get completedCount() {
      return transport.completedCount
    },
    get validationOutcome() {
      return transport.validationOutcome
    },
    get requestLogOverflow() {
      return transport.requestLogOverflow
    },
    async close({ ptySession } = {}) {
      if (process.platform === 'linux') {
        const native = await processBinding.list({ binding: false })
        const pty = ptySession === undefined ? [] : await listPtySession(ptySession)
        if (native.length || pty.length)
          throw new Error('Refusing to close Pi transport while native or PTY processes remain')
      }
      await transport.close()
    },
  }
}
