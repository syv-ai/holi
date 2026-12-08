import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { claudeNativeTuiProvenance } from '../../../scripts/claude-native-tui-provenance.mjs'

export async function stageProductionClaude({ root, run, signal, installation, os, cpu }) {
  signal?.throwIfAborted()
  const base = resolve(root)
  const target = resolve(installation ?? join(base, 'claude-install'))
  if (!target.startsWith(base + sep)) throw new Error('Claude installation escaped its owned root')
  const rootInfo = await lstat(base)
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    rootInfo.uid !== process.getuid() ||
    rootInfo.mode & 0o077
  )
    throw new Error('Claude staging root is not an owned private directory')
  const rootReal = await realpath(base)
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
        '@anthropic-ai/claude-code@2.1.319',
        '@anthropic-ai/claude-code-linux-x64@2.1.319',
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
  const installationPath = resolve(rootReal, relative(base, target))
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
  for (
    let path = provenance.executable.path;
    path !== installationPath;
    path = resolve(path, '..')
  ) {
    const info = await lstat(path)
    if (info.uid !== process.getuid() || info.mode & 0o022)
      throw new Error('Claude executable is not owned by the fixture user')
  }
  return { installation: installationPath, executable: provenance.executable.path, provenance }
}
