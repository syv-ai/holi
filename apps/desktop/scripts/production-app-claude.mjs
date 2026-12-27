import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath, writeFile, readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import {
  claudeNativeTuiProvenance,
  CLAUDE_NATIVE_VERSION,
} from '../../../scripts/claude-native-tui-provenance.mjs'
import { listPtySession, prepareClaudeProcessBinding } from './production-native-processes.mjs'
import { prepareProductionModelTransport } from './production-model-transport.mjs'

export async function stageProductionClaude({
  root,
  run,
  signal,
  installation,
  os,
  cpu,
  baselineSha256,
}) {
  signal?.throwIfAborted()
  const base = resolve(root)
  const rootInfo = await lstat(base)
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    rootInfo.uid !== process.getuid() ||
    rootInfo.mode & 0o077
  )
    throw new Error('Claude staging root is not an owned private directory')
  const rootReal = await realpath(base)
  const requested = resolve(installation ?? join(rootReal, 'claude-install'))
  const target = requested.startsWith(base + sep)
    ? resolve(rootReal, relative(base, requested))
    : requested
  if (!target.startsWith(rootReal + sep))
    throw new Error('Claude installation escaped its owned root')
  if (installation === undefined) {
    await lstat(target).then(
      () => {
        throw new Error('Claude staging destination already exists')
      },
      (error) => {
        if (error.code !== 'ENOENT') throw error
      },
    )
    const home = join(base, 'claude-npm-home')
    await mkdir(home, { mode: 0o700 })
    const userConfig = join(home, 'user.npmrc')
    const globalConfig = join(home, 'global.npmrc')
    const npmrc = 'ignore-scripts=true\naudit=false\nfund=false\n'
    await writeFile(userConfig, npmrc, { mode: 0o600, flag: 'wx' })
    await writeFile(globalConfig, npmrc, { mode: 0o600, flag: 'wx' })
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
        `@anthropic-ai/claude-code@${CLAUDE_NATIVE_VERSION}`,
        `@anthropic-ai/claude-code-linux-x64@${CLAUDE_NATIVE_VERSION}`,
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
        label: 'pinned credential-free Claude installation',
      },
    )
  }
  signal?.throwIfAborted()
  const installationPath = target
  for (let path = installationPath; path !== rootReal; path = resolve(path, '..')) {
    const info = await lstat(path)
    if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o022)
      throw new Error('Claude installation is not an owned directory')
  }
  if ((await realpath(installationPath)) !== installationPath)
    throw new Error('Claude installation escaped its owned root')
  const provenance = await claudeNativeTuiProvenance(installationPath, {
    ...(os ? { os } : {}),
    ...(cpu ? { cpu } : {}),
    requireRegistryLock: true,
  })
  const baselinePath = join(rootReal, 'claude-provenance-baseline.json')
  const provenanceBytes = JSON.stringify(provenance)
  const provenanceSha256 = createHash('sha256').update(provenanceBytes).digest('hex')
  if (installation === undefined) {
    await writeFile(baselinePath, provenanceBytes, { flag: 'wx', mode: 0o600 })
    baselineSha256 = provenanceSha256
  } else {
    const baselineInfo = await lstat(baselinePath)
    if (
      !baselineInfo.isFile() ||
      baselineInfo.isSymbolicLink() ||
      baselineInfo.uid !== process.getuid() ||
      (baselineInfo.mode & 0o777) !== 0o600
    )
      throw new Error('Claude provenance baseline is not an owned private file')
    if (!/^[a-f0-9]{64}$/.test(baselineSha256 ?? ''))
      throw new Error('Original Claude provenance digest is required')
    const baselineBytes = await readFile(baselinePath)
    if (createHash('sha256').update(baselineBytes).digest('hex') !== baselineSha256)
      throw new Error('Claude provenance baseline differs from original digest')
    if (provenanceSha256 !== baselineSha256)
      throw new Error('Claude staged provenance differs from original baseline')
  }
  for (
    let path = provenance.executable.path;
    path !== installationPath;
    path = resolve(path, '..')
  ) {
    const info = await lstat(path)
    if (info.uid !== process.getuid() || info.mode & 0o022)
      throw new Error('Claude executable is not owned by the fixture user')
  }
  return {
    installation: installationPath,
    executable: provenance.executable.path,
    provenance,
    baselineSha256: provenanceSha256,
  }
}

export async function prepareProductionClaude({
  root,
  stageRoot = root,
  signal,
  installation,
  baselineSha256,
  port,
  profile,
  completion,
  completionFixture,
}) {
  signal?.throwIfAborted()
  if (!installation) throw new Error('Claude must be staged before preparing the fixture')
  if (!profile?.profile) throw new Error('Claude production profile is required')
  const staged = await stageProductionClaude({
    root: stageRoot,
    signal,
    installation,
    baselineSha256,
  })
  signal?.throwIfAborted()
  const config = join(
    await realpath(profile.profile),
    'agent-config',
    'holi-production-alpha-1741b2e0',
  )
  signal?.throwIfAborted()
  const processBinding = await prepareClaudeProcessBinding({
    root,
    executable: staged.executable,
    profile: profile.profile,
    config,
    ...(completion?.background ? { supervisorHome: join(stageRoot, 'home') } : {}),
  })
  signal?.throwIfAborted()
  const transport = await prepareProductionModelTransport({
    port,
    completion,
    completionFixture,
    signal,
  })
  try {
    signal?.throwIfAborted()
  } catch (error) {
    await transport.close()
    throw error
  }
  const fixtureEnv = {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    ANTHROPIC_BASE_URL: transport.endpoint,
    ...(completion?.provider === 'claude'
      ? { ANTHROPIC_API_KEY: 'synthetic-local-fixture-not-a-credential' }
      : {}),
  }
  return {
    provider: 'claude',
    config,
    executable: staged.executable,
    provenance: staged.provenance,
    installation: staged.installation,
    endpoint: transport.endpoint,
    port: transport.port,
    requests: transport.requests,
    get completedCount() {
      return transport.completedCount
    },
    get validationOutcome() {
      return transport.validationOutcome
    },
    get pendingCompletionCount() {
      return transport.pendingCompletionCount
    },
    releaseNextCompletion: () => transport.releaseNextCompletion(),
    processBinding,
    fixtureEnv,
    get requestLogOverflow() {
      return transport.requestLogOverflow
    },
    async close({ ptySession } = {}) {
      if (process.platform === 'linux') {
        if (completion?.background) await processBinding.drainBackground()
        const native = await processBinding.list({ binding: false })
        const pty = ptySession === undefined ? [] : await listPtySession(ptySession)
        if (native.length || pty.length)
          throw new Error('Refusing to close Claude transport while native or PTY processes remain')
      }
      let verificationError
      try {
        await stageProductionClaude({ root: stageRoot, installation, baselineSha256 })
      } catch (error) {
        verificationError = error
      }
      try {
        await transport.close()
      } catch (error) {
        verificationError ??= error
      }
      if (verificationError) throw verificationError
    },
  }
}
