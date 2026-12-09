import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginPinPath, type PluginManifest, type PluginPin } from '@holi/shared'
import type { CapabilityContext } from '../../../main/plugin-api'
import { communityCapabilities } from '../main/capabilities'
import { createChecks } from '../main/checks'
import { createConsentStore } from '../main/consent'
import { publishPin } from '../main/pin-publication'
import { assertNoCompetingSkillClaims, createGitReader } from '../main/skill-release'
import { createInstallStore } from '../main/store'
import { createSupervisor } from '../main/supervisor'

const roots: string[] = []
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const gitInput = (cwd: string, input: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, input, encoding: 'utf8' }).trim()
const commitAll = (cwd: string) =>
  git(cwd, '-c', 'user.name=Holi', '-c', 'user.email=holi@example.test', 'commit', '-qm', 'r')

async function tempRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'holi-release-checkout-')))
  roots.push(root)
  return root
}

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

describe('the release verification git reader', () => {
  it('runs system git against a release checkout on this platform', async () => {
    const repo = join(await tempRoot(), 'release')
    await mkdir(repo)
    await writeFile(join(repo, 'holi-plugin.json'), '{}\n')
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '.')
    commitAll(repo)
    const head = git(repo, 'rev-parse', 'HEAD')
    const read = await createGitReader(repo).read(['rev-parse', '--verify', 'HEAD'])
    expect(read.toString('ascii').trim()).toBe(head)
  })

  // Explorer starts a Windows program with its search path under `Path`; only Windows reads
  // that name as PATH, so elsewhere there is nothing to rename.
  it.skipIf(process.platform !== 'win32')(
    'finds git when the environment names its path variable Path',
    async () => {
      const repo = join(await tempRoot(), 'release')
      await mkdir(repo)
      git(repo, 'init', '-q', '-b', 'main')
      const saved = Object.entries(process.env).filter(([key]) => key.toUpperCase() === 'PATH')
      const value = saved[0]![1]
      for (const [key] of saved) delete process.env[key]
      process.env.Path = value
      try {
        expect(Object.keys(process.env)).toContain('Path')
        expect(Object.keys(process.env)).not.toContain('PATH')
        const read = await createGitReader(repo).read(['rev-parse', '--git-dir'])
        expect(read.toString('utf8').trim()).toBe('.git')
      } finally {
        delete process.env.Path
        for (const [key, saved_] of saved) process.env[key] = saved_
      }
    },
  )

  it('gives git an empty global config, not the one in HOME', async () => {
    const root = await tempRoot()
    const home = join(root, 'home')
    await mkdir(home)
    await writeFile(join(home, '.gitconfig'), '[holi]\n\tleaked = yes\n')
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
    process.env.HOME = home
    process.env.USERPROFILE = home
    try {
      // Plain git reads it, so the reader's empty answer means isolation, not a missing file.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
      )
      expect(
        execFileSync('git', ['config', '--global', 'holi.leaked'], { env, encoding: 'utf8' }),
      ).toBe('yes\n')
      const global = await createGitReader(root).read(['config', '--global', '--list'])
      expect(global.toString('utf8')).toBe('')
      // The null device it names: os.devNull on POSIX, `NUL` where git rejects `\\.\nul`.
      const hooks = await createGitReader(root).read(['config', '--get', 'core.hooksPath'])
      expect(hooks.toString('utf8').trim()).toBe(process.platform === 'win32' ? 'NUL' : '/dev/null')
    } finally {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
  })
})

const FILES: Record<string, string> = {
  'skills/demo/SKILL.md': 'pinned\nsecond line\n',
  'skills/demo/sub/note.md': 'note\n',
  'shared/refs/a.md': 'a\n',
  'shared/inner/c.md': 'c\n',
  'shared/template.md': 'template\nline\n',
  'shared/run.sh': '#!/bin/sh\ntrue\n',
}
// Git symlinks (mode 120000), as Prezzi's skills hold them: to a directory, to a file, one
// nested inside the linked directory, one inside a real subdirectory, and one to a 100755 file.
const LINKS: Record<string, string> = {
  'skills/demo/references': '../../shared/refs',
  'skills/demo/template.md': '../../shared/template.md',
  'shared/refs/inner': '../inner',
  'skills/demo/sub/linked.md': '../../../shared/template.md',
  'skills/demo/run.sh': '../../shared/run.sh',
}
// What the vault's agent gets: every link read through to the release's own bytes.
const PUBLISHED: Record<string, string> = {
  'SKILL.md': 'pinned\nsecond line\n',
  'sub/note.md': 'note\n',
  'sub/linked.md': 'template\nline\n',
  'template.md': 'template\nline\n',
  'references/a.md': 'a\n',
  'references/inner/c.md': 'c\n',
  'run.sh': '#!/bin/sh\ntrue\n',
}

/**
 * A release whose skill holds Git symlinks, installed as a clone with `core.symlinks=false`:
 * what Git for Windows checks out, so each link is a plain file holding its target's path.
 * Built with plumbing, so it needs no symlink permission on any platform. `path` puts the plugin
 * in that folder of its repository (named after its id), as a repository of several plugins does;
 * `extra` adds files and links at the repository's root.
 */
async function symlinkRelease(
  autocrlf: boolean,
  path = '',
  extra: { files?: Record<string, string>; links?: Record<string, string> } = {},
  symlinks = false,
) {
  const root = await tempRoot()
  const source = join(root, 'source')
  const vault = join(root, 'vault')
  const userData = join(root, 'user')
  await mkdir(source, { recursive: true })
  await mkdir(join(vault, '.holi/settings'), { recursive: true })
  await writeFile(join(vault, '.holi/settings/plugins.yaml'), 'plugins:\n  demo: true\n')
  const manifest: PluginManifest = {
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    opens: [],
    skills: ['skills/demo'],
  }
  const { id, name, version, skills } = manifest
  const files = { ...FILES, 'holi-plugin.json': JSON.stringify({ id, name, version, skills }) }
  const inPlugin = (entries: Record<string, string>) =>
    Object.entries(entries).map(([at, value]) => [path ? `${path}/${at}` : at, value] as const)
  for (const [at, text] of [...inPlugin(files), ...Object.entries(extra.files ?? {})]) {
    await mkdir(dirname(join(source, at)), { recursive: true })
    await writeFile(join(source, at), text)
  }
  git(source, 'init', '-q', '-b', 'main')
  git(source, '-c', 'core.autocrlf=false', 'add', '.')
  for (const [at, target] of [...inPlugin(LINKS), ...inPlugin(extra.links ?? {})]) {
    const blob = gitInput(source, target, 'hash-object', '-w', '--stdin')
    git(source, 'update-index', '--add', '--cacheinfo', `120000,${blob},${at}`)
  }
  git(source, 'update-index', '--chmod=+x', path ? `${path}/shared/run.sh` : 'shared/run.sh')
  commitAll(source)
  const commit = git(source, 'rev-parse', 'HEAD')
  const releaseDir = join(userData, 'plugins', 'demo', commit)
  await mkdir(dirname(releaseDir), { recursive: true })
  git(
    root,
    'clone',
    '-q',
    '-c',
    `core.symlinks=${symlinks}`,
    '-c',
    `core.autocrlf=${autocrlf}`,
    source,
    releaseDir,
  )
  const origin = git(releaseDir, 'config', '--get', 'remote.origin.url')
  const store = createInstallStore(userData)
  const install = {
    id: 'demo',
    source: {
      kind: 'release' as const,
      repo: 'local/demo',
      path,
      tag: path ? `${path}-v1.0.0` : 'v1.0.0',
      commit,
    },
    manifest,
    setup: 'ok' as const,
  }
  await store.put(install)
  const pin: PluginPin = { ...manifest, repo: 'local/demo', path, commit }
  const access = { url: () => origin, token: () => null }
  const pinPublication = () =>
    publishPin({
      root: vault,
      install,
      pin,
      originalPinText: null,
      store,
      git: access,
      guard: async () => {},
    })
  const refresh = async () => {
    await mkdir(join(vault, '.holi/plugins/demo'), { recursive: true })
    await writeFile(join(vault, pluginPinPath('demo')), JSON.stringify(pin))
    const consent = createConsentStore(join(userData, 'consent.json'))
    await consent.grant('demo', commit)
    const table = communityCapabilities({
      store,
      live: () => true,
      consent,
      supervisor: createSupervisor({ firstPort: 45700, onState() {}, frameOrigin: () => () => {} }),
      git: access,
      token: () => null,
      firstPartyIds: () => [],
      emit() {},
      bridgeScript: () => null,
      scratch: join(root, 'scratch'),
      checks: createChecks(),
      mutate: async (work) => work(),
    })
    const capability = table['community.refresh-skills'] as unknown as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, params: unknown): Promise<string[]>
    }
    const context = {
      root: vault,
      remote: 'owner/vault',
      bundle: null,
    } as unknown as CapabilityContext
    return capability.run(context, capability.params({ id: 'demo', force: true }))
  }
  return { root, vault, releaseDir, pluginDir: join(releaseDir, path), pinPublication, refresh }
}

async function published(vault: string) {
  const result: Record<string, string> = {}
  for (const path of Object.keys(PUBLISHED))
    result[path] = await readFile(join(vault, '.claude/skills/demo', path), 'utf8')
  return result
}

describe('a release checkout without symlinks (Windows by default, or core.symlinks=false)', () => {
  it.each([false, true])(
    'checks the links out as placeholder files (core.autocrlf=%s)',
    async (autocrlf) => {
      const f = await symlinkRelease(autocrlf)
      const placeholder = join(f.releaseDir, 'skills/demo/references')
      expect((await lstat(placeholder)).isFile()).toBe(true)
      expect(await readFile(placeholder, 'utf8')).toBe('../../shared/refs')
      const crlf = (await readFile(join(f.releaseDir, 'skills/demo/SKILL.md'), 'utf8')).includes(
        '\r\n',
      )
      expect(crlf).toBe(autocrlf)
    },
  )

  it.each([false, true])(
    'pins the release and publishes its skill from the authenticated tree (core.autocrlf=%s)',
    async (autocrlf) => {
      const f = await symlinkRelease(autocrlf)
      await f.pinPublication()
      expect(await published(f.vault)).toEqual(PUBLISHED)
      // The 100755 target stays executable where the file system records the bit.
      const runMode = (await stat(join(f.vault, '.claude/skills/demo/run.sh'))).mode
      if (process.platform !== 'win32') expect(runMode & 0o111).not.toBe(0)
      expect(JSON.parse(await readFile(join(f.vault, pluginPinPath('demo')), 'utf8')).id).toBe(
        'demo',
      )
    },
  )

  it.each([false, true])(
    'refreshes the pinned skill the same way (core.autocrlf=%s)',
    async (autocrlf) => {
      const f = await symlinkRelease(autocrlf)
      await expect(f.refresh()).resolves.toContain('.claude/skills/demo')
      expect(await published(f.vault)).toEqual(PUBLISHED)
    },
  )

  it('refuses a placeholder that does not hold its link target and leaves no pin behind', async () => {
    const f = await symlinkRelease(false)
    await writeFile(join(f.releaseDir, 'skills/demo/references'), '../../shared/elsewhere')
    await expect(f.pinPublication()).rejects.toThrow(
      'undeclared file in skill source: skills/demo/references',
    )
    await expect(lstat(join(f.vault, pluginPinPath('demo')))).rejects.toThrow()
    await expect(lstat(join(f.vault, '.claude/skills/demo'))).rejects.toThrow()
  })

  it('refuses a file-link placeholder whose text was edited', async () => {
    const f = await symlinkRelease(false)
    await writeFile(join(f.releaseDir, 'skills/demo/template.md'), '../../shared/template.mx')
    await expect(f.pinPublication()).rejects.toThrow(
      /differs from authenticated metadata: .*template\.md$/,
    )
    await expect(lstat(join(f.vault, pluginPinPath('demo')))).rejects.toThrow()
  })

  // What a link points to in the checkout is checked against the release, as a real symlink's
  // target is: an edit there is refused rather than hidden behind the release's own bytes.
  it.each([
    {
      change: 'a file under a linked directory edited',
      edit: (dir: string) => writeFile(join(dir, 'shared/refs/a.md'), 'b\n'),
      refusal: /differs from authenticated metadata: skills\/demo\/references\/a\.md/,
    },
    {
      change: 'a linked file edited',
      edit: (dir: string) => writeFile(join(dir, 'shared/template.md'), 'template\nlinf\n'),
      // Two links reach it; the walk meets sub/linked.md first.
      refusal: /differs from authenticated metadata: skills\/demo\/sub\/linked\.md/,
    },
    {
      change: 'a file under a nested link edited',
      edit: (dir: string) => writeFile(join(dir, 'shared/inner/c.md'), 'd\n'),
      refusal: /differs from authenticated metadata: skills\/demo\/references\/inner\/c\.md/,
    },
    {
      change: 'a file added under a linked directory',
      edit: (dir: string) => writeFile(join(dir, 'shared/refs/extra.md'), 'extra\n'),
      refusal: 'undeclared file in skill source: skills/demo/references/extra.md',
    },
    {
      change: 'a linked file removed',
      edit: (dir: string) => rm(join(dir, 'shared/template.md')),
      refusal: /ENOENT/,
    },
  ])('refuses a checkout with $change, on pin and on refresh', async ({ edit, refusal }) => {
    const f = await symlinkRelease(false)
    await edit(f.releaseDir)
    await expect(f.pinPublication()).rejects.toThrow(refusal)
    await expect(lstat(join(f.vault, pluginPinPath('demo')))).rejects.toThrow()
    await expect(lstat(join(f.vault, '.claude/skills/demo'))).rejects.toThrow()
    await expect(f.refresh()).rejects.toThrow(refusal)
    await expect(lstat(join(f.vault, '.claude/skills/demo'))).rejects.toThrow()
  })

  // A link whose target runs through another link, whose own rest is a third: each is followed.
  const chain = {
    'skills/demo/references': '../../alias/refs2',
    alias: 'shared',
    'shared/refs2': 'refs',
  }
  it('follows every link along a chain, on pin and on refresh', async () => {
    const pinned = await symlinkRelease(false, '', { links: chain })
    await pinned.pinPublication()
    expect(await published(pinned.vault)).toEqual(PUBLISHED)
    const refreshed = await symlinkRelease(false, '', { links: chain })
    await expect(refreshed.refresh()).resolves.toContain('.claude/skills/demo')
    expect(await published(refreshed.vault)).toEqual(PUBLISHED)
  })

  it('refuses a chain of links that comes back to itself, on pin and on refresh', async () => {
    const f = await symlinkRelease(false, '', {
      links: { ...chain, 'shared/refs2': '../alias/refs2' },
    })
    await expect(f.pinPublication()).rejects.toThrow(/cyclic skill symlink/)
    await expect(lstat(join(f.vault, pluginPinPath('demo')))).rejects.toThrow()
    await expect(f.refresh()).rejects.toThrow(/cyclic skill symlink/)
    await expect(lstat(join(f.vault, '.claude/skills/demo'))).rejects.toThrow()
  })

  it('refuses a link target that a junction in the checkout carries out of the plugin', async () => {
    const f = await symlinkRelease(false)
    // The same bytes, so only where they live can refuse them.
    const outside = join(f.root, 'outside-refs')
    await mkdir(outside)
    await writeFile(join(outside, 'a.md'), 'a\n')
    await writeFile(join(outside, 'inner'), '../inner')
    await rm(join(f.pluginDir, 'shared/refs'), { recursive: true })
    // A junction needs no privilege on Windows; elsewhere this is a directory symlink.
    await symlink(outside, join(f.pluginDir, 'shared/refs'), 'junction')
    await expect(f.pinPublication()).rejects.toThrow(
      'skill source escapes plugin: skills/demo/references',
    )
    await expect(lstat(join(f.vault, pluginPinPath('demo')))).rejects.toThrow()
    await expect(lstat(join(f.vault, '.claude/skills/demo'))).rejects.toThrow()
  })
})

describe('a release checkout with real symlinks', () => {
  // Git writes a plain file where it may not create a link; CI's runners may, so there it fails.
  it('publishes the links through the symlinks themselves, never as placeholders', async (context) => {
    const f = await symlinkRelease(false, '', {}, true)
    const link = await lstat(join(f.releaseDir, 'skills/demo/references'))
    if (!link.isSymbolicLink()) {
      if (process.env.CI) throw new Error('git could not create a symlink in CI')
      return context.skip('this machine may not create symlinks')
    }
    await f.pinPublication()
    expect(await published(f.vault)).toEqual(PUBLISHED)
    await expect(f.refresh()).resolves.toEqual([])
  })
})

describe('a plugin in a folder of its repository, checked out without symlinks', () => {
  it('pins its skill', async () => {
    const f = await symlinkRelease(false, 'demo')
    expect(await readFile(join(f.pluginDir, 'skills/demo/references'), 'utf8')).toBe(
      '../../shared/refs',
    )
    await f.pinPublication()
    expect(await published(f.vault)).toEqual(PUBLISHED)
  })

  it('refreshes its skill', async () => {
    const f = await symlinkRelease(false, 'demo')
    await expect(f.refresh()).resolves.toContain('.claude/skills/demo')
    expect(await published(f.vault)).toEqual(PUBLISHED)
  })

  it('refuses an edited link target there, on pin and on refresh', async () => {
    const f = await symlinkRelease(false, 'demo')
    await writeFile(join(f.pluginDir, 'shared/refs/a.md'), 'b\n')
    const refusal = /differs from authenticated metadata: skills\/demo\/references\/a\.md/
    await expect(f.pinPublication()).rejects.toThrow(refusal)
    await expect(lstat(join(f.vault, pluginPinPath('demo')))).rejects.toThrow()
    await expect(f.refresh()).rejects.toThrow(refusal)
    await expect(lstat(join(f.vault, '.claude/skills/demo'))).rejects.toThrow()
  })

  it('refuses a link out of the plugin folder into the rest of its repository', async () => {
    const f = await symlinkRelease(false, 'demo', {
      files: { 'outside.md': 'not the plugin\n' },
      links: { 'skills/demo/escape.md': '../../../outside.md' },
    })
    await expect(f.pinPublication()).rejects.toThrow('skill symlink escapes plugin')
    await expect(lstat(join(f.vault, pluginPinPath('demo')))).rejects.toThrow()
    await expect(lstat(join(f.vault, '.claude/skills/demo'))).rejects.toThrow()
  })
})

describe('competing skill claims', () => {
  it('reads the pins a vault already holds on this platform', async () => {
    const vault = await tempRoot()
    const other: PluginPin = {
      id: 'other',
      name: 'Other',
      version: '1.0.0',
      opens: [],
      skills: ['skills/other'],
      repo: 'local/other',
      path: '',
      commit: 'a'.repeat(40),
    }
    await mkdir(dirname(join(vault, pluginPinPath('other'))), { recursive: true })
    await writeFile(join(vault, pluginPinPath('other')), JSON.stringify(other))
    await expect(assertNoCompetingSkillClaims(vault, 'demo', ['skills/demo'])).resolves.toBe(
      undefined,
    )
    await expect(assertNoCompetingSkillClaims(vault, 'demo', ['guides/other'])).rejects.toThrow(
      'skill destination claimed by other',
    )
  })
})
