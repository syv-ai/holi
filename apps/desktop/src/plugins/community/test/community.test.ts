import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rename,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { CapabilityContext } from '../../../main/plugin-api'
import { createCapabilityRegistry } from '../../../main/capabilities/registry'
import { createCapabilityHost } from '../../../main/capabilities/dispatch'
import { noCoreServices } from '../../../main/capabilities/services'
import { installHoliCli } from '../../../main/bridge/cli'
import { publishCliEndpoint } from '../../../main/bridge/cli-endpoint'
import { createBridgeServer } from '../../../main/bridge/server'
import { PLUGIN_COMMANDS_DIR } from '@holi/shared'
import {
  COMMUNITY_NAMESPACES,
  communityCapabilities,
  linkRunningCommands,
  listPlugins,
  runChecks,
  unlinkWhenOff,
} from '../main/capabilities'
import { COMMUNITY_INFO } from '../info'
import { AGENT_INFO } from '../../agent/info'
import { createChecks } from '../main/checks'
import { createConsentStore } from '../main/consent'
import { listVersions } from '../main/fetch'
import { runCheck } from '../main/setup'
import { describeRepo } from '../main/search'
import { createInstallStore } from '../main/store'
import { createSupervisor, type ServerState } from '../main/supervisor'
import { seedApps } from '../main/skills'
import { skillTransactionFs } from '../main/skill-transaction'
import { installCommunityCatalogue } from './catalogue'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const SERVE = `
const http = require('node:http')
const { spawn } = require('node:child_process')
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
if (process.argv.includes('--fail')) { console.error('no deck here'); process.exit(3) }
if (process.argv.includes('--child')) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  require('node:fs').writeFileSync(process.env.GRANDCHILD_PID_FILE, String(child.pid))
}
http.createServer((req, res) => res.end('deck ' + process.env.HOLI_FILE)).listen(port, '127.0.0.1')
console.log('serving on ' + port)
`

let dir: string
let repoDir: string
let vault: string
let userData: string

async function makeRepo(serveArgs: string[] = []) {
  repoDir = join(dir, 'prezzi')
  await mkdir(repoDir, { recursive: true })
  await writeFile(join(repoDir, 'serve.cjs'), SERVE)
  await writeFile(
    join(repoDir, 'setup.cjs'),
    "require('node:fs').writeFileSync('ready', 'yes'); console.log('set up')",
  )
  await writeFile(
    join(repoDir, 'holi-plugin.json'),
    JSON.stringify({
      id: 'prezzi',
      name: 'Prezzi',
      version: '0.1.0',
      opens: ['slides.md'],
      setup: [process.execPath, 'setup.cjs'],
      serve: [process.execPath, 'serve.cjs', '{file}', '--port', '{port}', ...serveArgs],
      ignore: ['slides-export.pdf'],
    }),
  )
  git(repoDir, 'init', '-q', '-b', 'main')
  git(repoDir, 'add', '.')
  git(repoDir, '-c', 'user.name=Ada Holm', '-c', 'user.email=ada@syv.ai', 'commit', '-qm', 'plugin')
  git(repoDir, 'tag', 'v0.1.0')
  return git(repoDir, 'rev-parse', 'HEAD')
}

function setup(firstPort = 3940) {
  const events: { name: string; payload: unknown }[] = []
  const states: ServerState[] = []
  const origins = new Set<string>()
  const store = createInstallStore(userData)
  const consent = createConsentStore(join(userData, 'plugin-consent.json'))
  const supervisor = createSupervisor({
    firstPort,
    readyTimeoutMs: 10_000,
    graceMs: 500,
    onState: (_key, state) => states.push(state),
    frameOrigin: (origin) => {
      origins.add(origin)
      return () => void origins.delete(origin)
    },
  })
  const deps = {
    store,
    consent,
    supervisor,
    git: { url: () => repoDir, token: () => null },
    token: () => null,
    firstPartyIds: () => ['agent', 'pdf'],
    emit: (_remote: string, name: string, payload: unknown) => events.push({ name, payload }),
    bridgeScript: () => null,
    scratch: join(userData, 'plugins', '.staging'),
    checks: createChecks(),
    mutate: async <T>(work: () => Promise<T>) => work(),
    searchPath: () => '',
  }
  const table = communityCapabilities(deps)
  const ctx = { remote: 'syv-ai/decks', root: vault, bundle: null } as unknown as CapabilityContext
  const call = <K extends keyof typeof table>(name: K, params: unknown = {}) => {
    const entry = table[name] as unknown as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, params: unknown): Promise<unknown>
    }
    return entry.run(ctx, entry.params(params)) as ReturnType<(typeof table)[K]['run']>
  }
  return { call, deps, events, states, origins, supervisor }
}

async function pinReady(call: any, commit: string, id = 'prezzi') {
  await turnOn()
  await call('community.consent', { id, commit })
  await call('community.setup', { id })
}

async function turnOn() {
  await mkdir(join(vault, '.holi/settings'), { recursive: true })
  await writeFile(
    join(vault, '.holi/settings/plugins.yaml'),
    'plugins:\n  community: true\n  prezzi: true\n',
  )
}

beforeEach(async () => {
  installCommunityCatalogue()
  dir = await realpath(await mkdtemp(join(tmpdir(), 'holi-community-')))
  vault = join(dir, 'vault')
  userData = join(dir, 'userData')
  await mkdir(join(vault, 'decks/q4'), { recursive: true })
  await writeFile(join(vault, 'decks/q4/slides.md'), '# Q4\n')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('installing', () => {
  test('lists the released versions, newest first', async () => {
    await makeRepo()
    git(repoDir, 'tag', 'v0.10.0')
    git(repoDir, 'tag', 'v0.2.0-beta.1')
    git(repoDir, 'tag', 'not-a-version')
    const access = { url: () => repoDir, token: () => null }
    expect(await listVersions('syv-ai/prezzi', '', access)).toEqual([
      '0.10.0',
      '0.2.0-beta.1',
      '0.1.0',
    ])
  })

  test('nothing runs before consent, and consent is to one commit', async () => {
    const commit = await makeRepo()
    const { call } = setup()
    const row = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.1.0',
    })
    expect(row.status).toBe('needs-consent')
    expect(row.install).toMatchObject({ kind: 'release', commit })
    await expect(call('community.setup', { id: 'prezzi' })).rejects.toThrow(/agreed/)
    await expect(
      call('community.consent', { id: 'prezzi', commit: 'f'.repeat(40) }),
    ).rejects.toThrow()
    await call('community.consent', { id: 'prezzi', commit })
    expect((await call('community.list'))[0]!.status).toBe('needs-setup')
  })

  test('setup runs in the plugin folder and streams its output', async () => {
    const commit = await makeRepo()
    const { call, deps, events } = setup()
    await call('community.install', { repo: 'syv-ai/prezzi', path: '', version: '0.1.0' })
    await call('community.consent', { id: 'prezzi', commit })
    expect(await call('community.setup', { id: 'prezzi' })).toBe(true)
    const install = (await deps.store.get('prezzi'))!
    expect(existsSync(join(deps.store.codeDir(install), 'ready'))).toBe(true)
    expect(events.some((e) => (e.payload as { line: string }).line === 'set up')).toBe(true)
    expect((await call('community.list'))[0]!.status).toBe('ready')
  })

  test('updating a pinned release advances the current vault pin and bundled skills', async () => {
    await makeRepo()
    await mkdir(join(repoDir, 'skills/prezzi'), { recursive: true })
    await writeFile(join(repoDir, 'skills/prezzi/SKILL.md'), 'old guide\n')
    const initial = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...initial, skills: ['skills/prezzi'] }),
    )
    commitAll('initial guide')
    git(repoDir, 'tag', '-f', 'v0.1.0')
    const { call } = setup()
    const initialInstall = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.1.0',
    })
    await call('community.consent', {
      id: 'prezzi',
      commit: (initialInstall.install as { commit: string }).commit,
    })
    await call('community.setup', { id: 'prezzi' })
    await call('community.pin', { id: 'prezzi' })
    const oldPin = JSON.parse(
      await readFile(join(vault, '.holi/plugins/prezzi/manifest.json'), 'utf8'),
    )

    await writeFile(join(repoDir, 'skills/prezzi/SKILL.md'), 'updated guide\n')
    const updated = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...updated, version: '0.2.0' }),
    )
    commitAll('updated guide')
    git(repoDir, 'tag', 'v0.2.0')
    const updatedInstall = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.2.0',
    })
    await call('community.consent', {
      id: 'prezzi',
      commit: (updatedInstall.install as { commit: string }).commit,
    })
    await call('community.setup', { id: 'prezzi' })
    await call('community.pin', { id: 'prezzi' })

    expect(
      JSON.parse(await readFile(join(vault, '.holi/plugins/prezzi/manifest.json'), 'utf8')).commit,
    ).not.toBe(oldPin.commit)
    expect(await readFile(join(vault, '.claude/skills/prezzi/SKILL.md'), 'utf8')).toBe(
      'updated guide\n',
    )
  })

  test('offers a newer release of what is installed, and nothing once it is', async () => {
    await makeRepo()
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...manifest, version: '0.2.0' }),
    )
    git(
      repoDir,
      '-c',
      'user.name=Ada Holm',
      '-c',
      'user.email=ada@syv.ai',
      'commit',
      '-qam',
      'next',
    )
    git(repoDir, 'tag', 'v0.2.0')
    const { call } = setup()
    await call('community.install', { repo: 'syv-ai/prezzi', path: '', version: '0.1.0' })
    expect(await call('community.updates', {})).toEqual({ prezzi: '0.2.0' })
    await call('community.install', { repo: 'syv-ai/prezzi', path: '', version: '0.2.0' })
    expect(await call('community.updates', {})).toEqual({})
  })

  test('refuses a release that takes a built-in plugin’s name', async () => {
    await makeRepo()
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...manifest, id: 'pdf', version: '0.2.0' }),
    )
    git(repoDir, '-c', 'user.name=Ada Holm', '-c', 'user.email=ada@syv.ai', 'commit', '-qam', 'pdf')
    git(repoDir, 'tag', 'v0.2.0')
    const { call } = setup()
    await expect(
      call('community.install', { repo: 'syv-ai/prezzi', path: '', version: '0.2.0' }),
    ).rejects.toThrow(/built into Holi/)
  })

  test('pin refuses symlinked .holi ancestry even without skills or apps', async () => {
    await makeRepo()
    const external = join(dir, 'external-holi')
    await mkdir(external)
    const { call } = setup()
    const installed = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.1.0',
    })
    await pinReady(call, (installed.install as { commit: string }).commit)
    await rm(join(vault, '.holi'), { recursive: true, force: true })
    await symlink(external, join(vault, '.holi'))
    await expect(call('community.pin', { id: 'prezzi' })).rejects.toThrow(
      /unsafe vault path ancestor/,
    )
    await expect(lstat(join(external, 'plugins'))).rejects.toThrow()
  })

  test('a pin offers the same commit to a machine without it', async () => {
    const commit = await makeRepo()
    const { call } = setup()
    const installed = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.1.0',
    })
    await pinReady(call, (installed.install as { commit: string }).commit)
    await call('community.pin', { id: 'prezzi' })
    const pin = JSON.parse(
      await readFile(join(vault, '.holi/plugins/prezzi/manifest.json'), 'utf8'),
    )
    expect(pin).toMatchObject({ id: 'prezzi', repo: 'syv-ai/prezzi', path: '', commit })
    expect(await readFile(join(vault, '.gitignore'), 'utf8')).toContain('slides-export.pdf')

    await call('community.remove', { id: 'prezzi' })
    const [row] = await listPlugins(vault, setup().deps)
    expect(row).toMatchObject({ status: 'not-installed', pin: { commit } })
  })
})

describe('damaged records', () => {
  const installPrezzi = async (call: ReturnType<typeof setup>['call']) => {
    const row = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.1.0',
    })
    return (row.install as { commit: string }).commit
  }

  test('a plugin stays installed when what it was allowed cannot be forgotten', async () => {
    await makeRepo()
    const { call, deps } = setup()
    const commit = await installPrezzi(call)
    await call('community.consent', { id: 'prezzi', commit })
    const path = join(userData, 'plugin-consent.json')
    const newer = JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), version: 2 })
    await writeFile(path, newer)

    await expect(call('community.remove', { id: 'prezzi' })).rejects.toThrow()

    expect(await deps.consent.has('prezzi', commit)).toBe(false)
    expect(await deps.store.get('prezzi')).not.toBeNull()
    expect(await readFile(path, 'utf8')).toBe(newer)
  })
})

describe('skills', () => {
  test('pinning rejects exact pin bytes changed during guide publication', async () => {
    await makeRepo()
    await mkdir(join(repoDir, 'skills/prezzi'), { recursive: true })
    await writeFile(join(repoDir, 'skills/prezzi/SKILL.md'), 'authenticated guide\\n')
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...manifest, skills: ['skills/prezzi'] }),
    )
    commitAll('guide')
    git(repoDir, 'tag', '-f', 'v0.1.0')
    const { call } = setup()
    const installed = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.1.0',
    })
    await pinReady(call, (installed.install as { commit: string }).commit)
    await call('community.pin', { id: 'prezzi' })
    const pinPath = join(vault, '.holi/plugins/prezzi/manifest.json')
    await writeFile(join(vault, '.claude/skills/prezzi/SKILL.md'), 'local edit\\n')
    const originalRename = skillTransactionFs.rename
    let raced = false
    skillTransactionFs.rename = async (from, to) => {
      if (!raced && String(to).endsWith('.original')) {
        raced = true
        await writeFile(pinPath, `${await readFile(pinPath, 'utf8')} `)
      }
      return originalRename(from, to)
    }
    try {
      await expect(call('community.pin', { id: 'prezzi' })).rejects.toThrow(/pin changed/)
    } finally {
      skillTransactionFs.rename = originalRename
    }
    expect(raced).toBe(true)
    expect(await readFile(join(vault, '.claude/skills/prezzi/SKILL.md'), 'utf8')).toBe(
      'local edit\\n',
    )
    expect((await readFile(pinPath, 'utf8')).endsWith(' ')).toBe(true)
  })

  test('pinning rejects guide bytes changed after the release was fetched', async () => {
    await makeRepo()
    await mkdir(join(repoDir, 'skills/prezzi'), { recursive: true })
    await writeFile(join(repoDir, 'skills/prezzi/SKILL.md'), 'authenticated guide\n')
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...manifest, skills: ['skills/prezzi'] }),
    )
    commitAll('guide')
    git(repoDir, 'tag', '-f', 'v0.1.0')
    const { call, deps } = setup()
    await call('community.install', { repo: 'syv-ai/prezzi', path: '', version: '0.1.0' })
    const install = (await deps.store.get('prezzi'))!
    await pinReady(call, (install.source as { commit: string }).commit)
    await writeFile(
      join(deps.store.codeDir(install), 'skills/prezzi/SKILL.md'),
      'modified checkout\n',
    )
    await expect(call('community.pin', { id: 'prezzi' })).rejects.toThrow(
      /pinned|snapshot|source|authenticated/i,
    )
    await expect(readFile(join(vault, '.claude/skills/prezzi/SKILL.md'), 'utf8')).rejects.toThrow()
  })

  test('pinning never follows a vault .gitignore symlink', async () => {
    await makeRepo()
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...manifest, ignore: ['private-output'] }),
    )
    commitAll('ignore')
    git(repoDir, 'tag', '-f', 'v0.1.0')
    const external = join(dir, 'external-ignore')
    await writeFile(external, 'external data\n')
    await symlink(external, join(vault, '.gitignore'))
    const { call } = setup()
    const installed = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.1.0',
    })
    await pinReady(call, (installed.install as { commit: string }).commit)
    await expect(call('community.pin', { id: 'prezzi' })).rejects.toThrow(
      /regular file|ELOOP|symbolic/i,
    )
    expect(await readFile(external, 'utf8')).toBe('external data\n')
    await expect(
      readFile(join(vault, '.holi/plugins/prezzi/manifest.json'), 'utf8'),
    ).rejects.toThrow()
  })

  test('pinning writes the plugin’s skills, following links inside it, refusing links out', async () => {
    const commit = await makeRepo()
    await mkdir(join(repoDir, 'docs/blocks'), { recursive: true })
    await writeFile(join(repoDir, 'docs/blocks/cover.md'), '# cover\n')
    await mkdir(join(repoDir, 'skills/prezzi'), { recursive: true })
    await writeFile(join(repoDir, 'skills/prezzi/SKILL.md'), '---\nname: prezzi\n---\n')
    await symlink('../../docs/blocks', join(repoDir, 'skills/prezzi/references'))
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...manifest, version: '0.2.0', skills: ['skills/prezzi'] }),
    )
    git(repoDir, 'add', '.')
    git(
      repoDir,
      '-c',
      'user.name=Ada Holm',
      '-c',
      'user.email=ada@syv.ai',
      'commit',
      '-qm',
      'skills',
    )
    git(repoDir, 'tag', 'v0.2.0')
    void commit
    const { call } = setup()
    const installed = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.2.0',
    })
    await pinReady(call, (installed.install as { commit: string }).commit)
    await call('community.pin', { id: 'prezzi' })
    expect(await readFile(join(vault, '.claude/skills/prezzi/references/cover.md'), 'utf8')).toBe(
      '# cover\n',
    )

    await rm(join(repoDir, 'skills/prezzi/references'))
    await symlink(dir, join(repoDir, 'skills/prezzi/references'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ ...manifest, version: '0.3.0', skills: ['skills/prezzi'] }),
    )
    git(repoDir, 'add', '-A')
    git(repoDir, '-c', 'user.name=Ada Holm', '-c', 'user.email=ada@syv.ai', 'commit', '-qm', 'out')
    git(repoDir, 'tag', 'v0.3.0')
    const escapedInstall = await call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.3.0',
    })
    await pinReady(call, (escapedInstall.install as { commit: string }).commit)
    await expect(call('community.pin', { id: 'prezzi' })).rejects.toThrow(
      /(unsafe skill symlink|outside the plugin|escapes plugin)/,
    )
  })
})

const commitAll = (message: string) => {
  git(repoDir, 'add', '-A')
  git(repoDir, '-c', 'user.name=Ada Holm', '-c', 'user.email=ada@syv.ai', 'commit', '-qm', message)
}

async function makePluginsRepo() {
  repoDir = join(dir, 'holi-plugins')
  for (const [id, app] of [
    ['notes', 'Notes.app'],
    ['board', 'Board.app'],
  ] as const) {
    await mkdir(join(repoDir, id, app), { recursive: true })
    await writeFile(join(repoDir, id, app, 'index.html'), `<p>${id}</p>`)
    await writeFile(join(repoDir, id, app, 'app.yaml'), `name: ${id}\n`)
    await writeFile(
      join(repoDir, id, 'setup.cjs'),
      "require('node:fs').writeFileSync('ready', 'yes')",
    )
    await writeFile(
      join(repoDir, id, 'holi-plugin.json'),
      JSON.stringify({
        id,
        name: id,
        version: '0.1.0',
        apps: [app],
        setup: [process.execPath, 'setup.cjs'],
      }),
    )
  }
  git(repoDir, 'init', '-q', '-b', 'main')
  commitAll('plugins')
  git(repoDir, 'tag', 'notes-v0.1.0')
  git(repoDir, 'tag', 'board-v0.1.0')
  const manifest = JSON.parse(await readFile(join(repoDir, 'notes/holi-plugin.json'), 'utf8'))
  await writeFile(
    join(repoDir, 'notes/holi-plugin.json'),
    JSON.stringify({ ...manifest, version: '0.2.0' }),
  )
  commitAll('notes 0.2.0')
  git(repoDir, 'tag', 'notes-v0.2.0')
}

describe('several plugins in one repository', () => {
  const repo = 'syv-ai/holi-plugins'

  test('each plugin has its own releases', async () => {
    await makePluginsRepo()
    const access = { url: () => repoDir, token: () => null }
    expect(await listVersions(repo, 'notes', access)).toEqual(['0.2.0', '0.1.0'])
    expect(await listVersions(repo, 'board', access)).toEqual(['0.1.0'])
    expect(await listVersions(repo, '', access)).toEqual([])
  })

  test('installs, sets up and updates each in its own folder, and pins where it came from', async () => {
    await makePluginsRepo()
    const { call, deps } = setup()
    for (const id of ['notes', 'board']) {
      const row = await call('community.install', { repo, path: id, version: '0.1.0' })
      await call('community.consent', { id, commit: (row.install as { commit: string }).commit })
      await call('community.setup', { id })
      const install = (await deps.store.get(id))!
      expect(deps.store.codeDir(install).endsWith(join(id))).toBe(true)
      expect(existsSync(join(deps.store.codeDir(install), 'ready'))).toBe(true)
    }
    expect(await call('community.updates', { fresh: true })).toEqual({ notes: '0.2.0' })

    await call('community.pin', { id: 'board' })
    const pin = JSON.parse(await readFile(join(vault, '.holi/plugins/board/manifest.json'), 'utf8'))
    expect(pin).toMatchObject({ id: 'board', repo, path: 'board' })
    expect(await readFile(join(vault, 'Board.app/index.html'), 'utf8')).toBe('<p>board</p>')
    const [row] = (await call('community.list')).filter((r) => r.id === 'board')
    expect(row?.pin).toMatchObject({ repo, path: 'board' })
  })

  test("a plugin's folder is its boundary: a link to a sibling plugin is refused", async () => {
    await makePluginsRepo()
    await mkdir(join(repoDir, 'notes/skills/notes'), { recursive: true })
    await writeFile(join(repoDir, 'notes/skills/notes/SKILL.md'), '---\nname: notes\n---\n')
    await symlink('../../../board', join(repoDir, 'notes/skills/notes/board'))
    const manifest = JSON.parse(await readFile(join(repoDir, 'notes/holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'notes/holi-plugin.json'),
      JSON.stringify({ ...manifest, version: '0.3.0', skills: ['skills/notes'] }),
    )
    commitAll('notes skill')
    git(repoDir, 'tag', 'notes-v0.3.0')
    const { call } = setup()
    const installed = await call('community.install', { repo, path: 'notes', version: '0.3.0' })
    await pinReady(call, (installed.install as { commit: string }).commit, 'notes')
    await expect(call('community.pin', { id: 'notes' })).rejects.toThrow(
      /(outside the plugin|escapes plugin)/,
    )
  })

  test('a folder whose manifest names another plugin is refused', async () => {
    await makePluginsRepo()
    await rename(join(repoDir, 'board'), join(repoDir, 'tasks'))
    commitAll('board moved')
    git(repoDir, 'tag', 'tasks-v0.1.0')
    const { call } = setup()
    await expect(
      call('community.install', { repo, path: 'tasks', version: '0.1.0' }),
    ).rejects.toThrow(/must have the id tasks/)
  })

  test('search lists each plugin in the repository with its own newest release', async () => {
    const files: Record<string, unknown> = {
      [`/repos/${repo}/contents`]: [
        { name: 'notes', type: 'dir' },
        { name: 'board', type: 'dir' },
        { name: 'docs', type: 'dir' },
        { name: 'README.md', type: 'file' },
      ],
      [`/repos/${repo}/contents/notes/holi-plugin.json`]: {
        id: 'notes',
        name: 'Notes',
        version: '0.2.0',
        apps: ['Notes.app'],
      },
      [`/repos/${repo}/contents/board/holi-plugin.json`]: {
        id: 'board',
        name: 'Board',
        version: '0.1.0',
        apps: ['Board.app'],
      },
      [`/repos/${repo}/tags?per_page=100`]: [
        { name: 'notes-v0.1.0' },
        { name: 'notes-v0.2.0' },
        { name: 'v9.9.9' },
      ],
    }
    const get = async (path: string) =>
      path in files
        ? new Response(JSON.stringify(files[path]), { status: 200 })
        : new Response('', { status: 404 })
    expect(await describeRepo(repo, '', get)).toEqual([
      expect.objectContaining({ path: 'notes', latest: '0.2.0', problem: null }),
      expect.objectContaining({
        path: 'board',
        latest: null,
        problem: 'no release yet: tag board-v0.1.0 to publish it',
      }),
    ])
  })
})

describe('apps', () => {
  test('rejects case-folded destination collisions before publishing either app', async () => {
    const appRoot = join(dir, 'app-collision')
    await mkdir(join(appRoot, 'apps/Notes.app'), { recursive: true })
    await mkdir(join(appRoot, 'other/notes.app'), { recursive: true })
    await writeFile(join(appRoot, 'apps/Notes.app/index.html'), '<p>one</p>')
    await writeFile(join(appRoot, 'other/notes.app/index.html'), '<p>two</p>')
    await expect(
      seedApps({ apps: ['apps/Notes.app', 'other/notes.app'] }, appRoot, vault),
    ).rejects.toThrow(/colliding destination names/)
    expect(existsSync(join(vault, 'Notes.app'))).toBe(false)
  })

  test('stages every new app before publishing any, so failed copy retries cleanly', async () => {
    const appRoot = join(dir, 'app-plugin')
    await mkdir(join(appRoot, 'apps/First.app'), { recursive: true })
    await writeFile(join(appRoot, 'apps/First.app/index.html'), '<p>first</p>')
    await mkdir(join(appRoot, 'apps/Second.app'), { recursive: true })
    await expect(
      seedApps({ apps: ['apps/First.app', 'apps/Second.app'] }, appRoot, vault),
    ).rejects.toThrow(/no index.html/)
    expect(existsSync(join(vault, 'First.app'))).toBe(false)
    await writeFile(join(appRoot, 'apps/Second.app/index.html'), '<p>second</p>')
    await expect(
      seedApps({ apps: ['apps/First.app', 'apps/Second.app'] }, appRoot, vault),
    ).resolves.toEqual(['First.app', 'Second.app'])
  })
  test('a plugin that only ships an app needs no server, and its app is copied in once', async () => {
    await makeRepo()
    await mkdir(join(repoDir, 'apps/Notes.app'), { recursive: true })
    await writeFile(join(repoDir, 'apps/Notes.app/index.html'), '<p>notes</p>')
    await writeFile(join(repoDir, 'apps/Notes.app/app.yaml'), 'name: Notes\n')
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({ id: 'notes', name: 'Notes', version: '1.0.0', apps: ['apps/Notes.app'] }),
    )
    git(repoDir, 'add', '.')
    git(
      repoDir,
      '-c',
      'user.name=Ada Holm',
      '-c',
      'user.email=ada@syv.ai',
      'commit',
      '-qm',
      'notes',
    )
    git(repoDir, 'tag', 'v1.0.0')
    const { call } = setup()
    await mkdir(join(vault, '.holi/settings'), { recursive: true })
    await writeFile(
      join(vault, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  notes: true\n',
    )
    const row = await call('community.install', {
      repo: 'syv-ai/notes',
      path: '',
      version: '1.0.0',
    })
    expect(row).toMatchObject({ serve: null, apps: ['apps/Notes.app'], status: 'needs-consent' })
    await call('community.consent', {
      id: 'notes',
      commit: (row.install as { commit: string }).commit,
    })
    expect(await call('community.setup', { id: 'notes' })).toBe(true)
    expect(await readFile(join(vault, 'Notes.app/index.html'), 'utf8')).toBe('<p>notes</p>')

    await writeFile(join(vault, 'Notes.app/index.html'), '<p>mine</p>')
    await call('community.pin', { id: 'notes' })
    expect(await readFile(join(vault, 'Notes.app/index.html'), 'utf8')).toBe('<p>mine</p>')
  })
})

describe('folder creation', () => {
  async function installFolderCreator() {
    repoDir = join(dir, 'creator')
    await mkdir(join(repoDir, 'templates'), { recursive: true })
    await writeFile(join(repoDir, 'templates/entry.md'), '# New deck\n')
    await writeFile(join(repoDir, 'serve.cjs'), '')
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({
        id: 'creator',
        name: 'Creator',
        version: '0.1.0',
        opens: [],
        serve: [process.execPath, 'serve.cjs', '{port}'],
        folder: {
          suffix: '.deck',
          entry: 'slides.md',
          create: { label: 'New deck', template: 'templates/entry.md' },
        },
      }),
    )
    const { call } = setup()
    await mkdir(join(vault, '.holi/settings'), { recursive: true })
    await writeFile(
      join(vault, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  creator: true\n',
    )
    await call('community.installFolder', { folder: repoDir })
    return call
  }

  test('creates an entry at root or in an existing folder and picks an unused name', async () => {
    const call = await installFolderCreator()
    expect((await call('community.list'))[0]!.folder).toEqual({
      suffix: '.deck',
      entry: 'slides.md',
      create: { label: 'New deck' },
    })
    expect(await call('community.createFolder', { id: 'creator', parent: '' })).toBe(
      'Untitled.deck/slides.md',
    )
    expect(await readFile(join(vault, 'Untitled.deck/slides.md'), 'utf8')).toBe('# New deck\n')
    await mkdir(join(vault, 'decks/2026'), { recursive: true })
    await mkdir(join(vault, 'decks/2026/Untitled.deck'))
    await writeFile(join(vault, 'decks/2026/Untitled.deck/keep.txt'), 'keep')
    expect(await call('community.createFolder', { id: 'creator', parent: 'decks/2026' })).toBe(
      'decks/2026/Untitled (2).deck/slides.md',
    )
    expect(await readFile(join(vault, 'decks/2026/Untitled.deck/keep.txt'), 'utf8')).toBe('keep')
  })

  test('only the plugin that would serve the new folder offers and accepts creation', async () => {
    const call = await installFolderCreator()
    const other = join(dir, 'alternate')
    await mkdir(other)
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(other, 'holi-plugin.json'),
      JSON.stringify({
        ...manifest,
        id: 'alternate',
        folder: { suffix: '.deck', entry: 'other.md' },
      }),
    )
    await call('community.installFolder', { folder: other })
    await writeFile(
      join(vault, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  creator: true\n  alternate: true\n',
    )
    expect(
      (await call('community.list')).find((row) => row.id === 'creator')?.folder?.create,
    ).toBeUndefined()
    await expect(call('community.createFolder', { id: 'creator', parent: '' })).rejects.toThrow()
    await expect(readFile(join(vault, 'Untitled.deck/slides.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  test('refuses disabled plugins, protected locations and linked template ancestors', async () => {
    const call = await installFolderCreator()
    await writeFile(
      join(vault, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  creator: false\n',
    )
    await expect(call('community.createFolder', { id: 'creator', parent: '' })).rejects.toThrow()
    await writeFile(
      join(vault, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  creator: true\n',
    )
    await mkdir(join(vault, '.holi/memory'), { recursive: true })
    await expect(
      call('community.createFolder', { id: 'creator', parent: '.holi/memory' }),
    ).rejects.toThrow()
    await mkdir(join(dir, 'outside-parent'))
    await symlink(join(dir, 'outside-parent'), join(vault, 'linked-parent'))
    await expect(
      call('community.createFolder', { id: 'creator', parent: 'linked-parent' }),
    ).rejects.toThrow()
    await mkdir(join(dir, 'outside-template'))
    await writeFile(join(dir, 'outside-template/entry.md'), '# unsafe\n')
    await symlink(join(dir, 'outside-template'), join(repoDir, 'linked-template'))
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    manifest.folder.create.template = 'linked-template/entry.md'
    await writeFile(join(repoDir, 'holi-plugin.json'), JSON.stringify(manifest))
    await call('community.installFolder', { folder: repoDir })
    await expect(call('community.createFolder', { id: 'creator', parent: '' })).rejects.toThrow()
  })
})

describe('commands', () => {
  test("a running plugin's commands are linked for the agent, and go when it stops running", async () => {
    repoDir = join(dir, 'dash')
    await mkdir(join(repoDir, 'bin'), { recursive: true })
    await writeFile(join(repoDir, 'bin/dashctl'), '#!/bin/sh\necho "dash $*"\n')
    await chmod(join(repoDir, 'bin/dashctl'), 0o755)
    await mkdir(join(repoDir, 'skills/dash'), { recursive: true })
    await writeFile(join(repoDir, 'skills/dash/SKILL.md'), '---\nname: dash\n---\n')
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({
        id: 'dash',
        name: 'Dash',
        version: '0.1.0',
        skills: ['skills/dash'],
        bin: { dashctl: 'bin/dashctl' },
      }),
    )
    git(repoDir, 'init', '-q', '-b', 'main')
    commitAll('dash')
    git(repoDir, 'tag', 'v0.1.0')
    const { call, deps } = setup()
    const plugins = (on: boolean) =>
      writeFile(
        join(vault, '.holi/settings/plugins.yaml'),
        `plugins:\n  community: true\n  dash: ${on}\n`,
      )
    await mkdir(join(vault, '.holi/settings'), { recursive: true })
    await plugins(true)
    const row = await call('community.install', { repo: 'syv-ai/dash', path: '', version: '0.1.0' })
    expect(row).toMatchObject({ bin: ['dashctl'], serve: null })
    const link = join(vault, PLUGIN_COMMANDS_DIR, 'dashctl')

    expect(await linkRunningCommands(vault, deps)).toEqual({ linked: [], refused: [] })
    expect(existsSync(link)).toBe(false)
    await call('community.consent', {
      id: 'dash',
      commit: (row.install as { commit: string }).commit,
    })
    expect(await call('community.setup', { id: 'dash' })).toBe(true)
    await call('community.pin', { id: 'dash' })
    expect(await readlink(link)).toContain(join('plugins', 'dash'))
    expect(execFileSync(link, ['tasks', 'list'], { encoding: 'utf8' })).toBe('dash tasks list\n')

    await plugins(false)
    expect(await linkRunningCommands(vault, deps)).toEqual({ linked: [], refused: [] })
    expect(existsSync(link)).toBe(false)
  })

  test('the community plugin stopping takes the commands away only when it is off', async () => {
    const folder = join(vault, PLUGIN_COMMANDS_DIR)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'dashctl'), '')
    await mkdir(join(vault, '.holi/settings'), { recursive: true })
    const settings = (on: boolean) =>
      writeFile(join(vault, '.holi/settings/plugins.yaml'), `plugins:\n  community: ${on}\n`)
    await settings(true)
    await unlinkWhenOff(vault, [AGENT_INFO, COMMUNITY_INFO])
    expect(existsSync(join(folder, 'dashctl'))).toBe(true)
    await settings(false)
    await unlinkWhenOff(vault, [AGENT_INFO, COMMUNITY_INFO])
    expect(existsSync(join(folder, 'dashctl'))).toBe(false)
  })

  test('a rebuild that fails never fails the pin or removal that asked for it', async () => {
    repoDir = join(dir, 'dash')
    await mkdir(join(repoDir, 'bin'), { recursive: true })
    await writeFile(join(repoDir, 'bin/dashctl'), '#!/bin/sh\n')
    await chmod(join(repoDir, 'bin/dashctl'), 0o755)
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({
        id: 'dash',
        name: 'Dash',
        version: '0.1.0',
        bin: { dashctl: 'bin/dashctl' },
      }),
    )
    git(repoDir, 'init', '-q', '-b', 'main')
    commitAll('dash')
    git(repoDir, 'tag', 'v0.1.0')
    const { call, deps } = setup()
    await mkdir(join(vault, '.holi/settings'), { recursive: true })
    await writeFile(
      join(vault, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  dash: true\n',
    )
    const row = await call('community.install', { repo: 'syv-ai/dash', path: '', version: '0.1.0' })
    await call('community.consent', {
      id: 'dash',
      commit: (row.install as { commit: string }).commit,
    })
    expect(await call('community.setup', { id: 'dash' })).toBe(true)
    await rm(join(vault, '.holi/state'), { recursive: true, force: true })
    await writeFile(join(vault, '.holi/state'), '')
    await expect(call('community.pin', { id: 'dash' })).resolves.toBeUndefined()
    expect((await linkRunningCommands(vault, deps)).error).toBeTruthy()
    const [listed] = await call('community.list')
    expect(listed!.commandsNote).toMatch(/^Its commands could not be linked/)
    await expect(call('community.remove', { id: 'dash' })).resolves.not.toThrow()
  })
})

describe('readiness check', () => {
  test('a running plugin’s check says why it cannot work yet, and is asked again on request', async () => {
    await makeRepo()
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({
        ...manifest,
        check: {
          run: [
            process.execPath,
            '-e',
            "process.exit(require('node:fs').existsSync(process.argv[1]) ? 0 : 1)",
            '{vault}/switched-on',
          ],
          hint: 'Switch it on',
        },
      }),
    )
    const { call, deps } = setup()
    await call('community.installFolder', { folder: repoDir })
    expect(await runChecks(vault, deps)).toBe(false)
    await turnOn()
    expect(await runChecks(vault, deps)).toBe(true)
    const [row] = await call('community.list')
    expect(row).toMatchObject({ running: true, check: { ok: false, hint: 'Switch it on' } })
    expect(await runChecks(vault, deps)).toBe(false)
    await writeFile(join(vault, 'switched-on'), '')
    expect((await call('community.check', { id: 'prezzi' })).check).toEqual({ ok: true })
  })

  test.skipIf(process.platform === 'win32')(
    'a fresh POSIX ask does not join a forgotten check',
    async () => {
      const answers: ((ok: boolean) => void)[] = []
      const checks = createChecks(() => new Promise<boolean>((resolve) => answers.push(resolve)))
      const check = { run: ['x'], hint: 'Switch it on' }
      const stale = checks.run(vault, 'dash', check, dir)
      expect(checks.run(vault, 'dash', check, dir)).toBe(stale)
      checks.forget(vault, 'dash')
      const fresh = checks.run(vault, 'dash', check, dir)
      expect(answers).toHaveLength(2)
      answers[0]!(true)
      await stale
      expect(checks.get(vault, 'dash')).toBeNull()
      answers[1]!(false)
      await fresh
      expect(checks.get(vault, 'dash')).toEqual({ ok: false, hint: 'Switch it on' })
    },
  )

  test('a check that does not finish in time fails', async () => {
    const started = Date.now()
    expect(
      await runCheck({
        argv: [process.execPath, '-e', 'setInterval(() => 0, 1000)'],
        cwd: dir,
        timeoutMs: 300,
      }),
    ).toBe(false)
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe('verbs through holi plugin', () => {
  test('uses the install snapshot whose consent and running state were checked', async () => {
    const pluginDir = join(dir, 'snapshot-plugin')
    await mkdir(pluginDir, { recursive: true })
    await writeFile(join(pluginDir, 'cli.cjs'), 'process.exit(0)')
    await writeFile(
      join(pluginDir, 'holi-plugin.json'),
      JSON.stringify({
        id: 'snapshot-plugin',
        name: 'Snapshot',
        version: '0.1.0',
        cli: { run: [process.execPath, 'cli.cjs'], verbs: { run: 'Run' } },
      }),
    )
    await turnOn()
    const { call, deps } = setup()
    await call('community.installFolder', { folder: pluginDir })
    await writeFile(
      join(vault, '.holi/settings/plugins.yaml'),
      'plugins:\n  community: true\n  snapshot-plugin: true\n',
    )
    const originalGet = deps.store.get.bind(deps.store)
    const replacement = {
      ...(await originalGet('snapshot-plugin'))!,
      source: { kind: 'dev' as const, folder: dir },
      manifest: {
        ...(await originalGet('snapshot-plugin'))!.manifest,
        name: 'Replacement',
        cli: { run: [process.execPath, 'replacement.cjs'], verbs: { run: 'Run' } },
      },
    }
    deps.store.get = async (id) => (id === 'snapshot-plugin' ? replacement : originalGet(id))
    const answer = await call('plugin.run', { argv: ['snapshot-plugin', 'run'] })
    expect(answer).toMatchObject({
      kind: 'run',
      run: { cwd: pluginDir, argv: [process.execPath, 'cli.cjs', 'run'] },
    })
  })

  const VERB = `
const input = require('node:fs').readFileSync(0, 'utf8')
console.log(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), root: process.env.HOLI_VAULT_ROOT, input }))
console.error('booked')
process.exit(process.argv.includes('--taken') ? 3 : 0)
`

  const holi = (bin: string, args: string[], input: string) =>
    new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
      const child = execFile(
        bin,
        args,
        { cwd: vault, env: { PATH: process.env.PATH } },
        (err, stdout, stderr) =>
          resolve({ stdout, stderr, code: err === null ? 0 : Number(err.code ?? 1) }),
      )
      child.stdin?.end(input)
    })

  test('a running plugin books with named flags, its stdin, output and exit code its own', async () => {
    const pluginDir = join(dir, 'modelokale')
    await mkdir(pluginDir, { recursive: true })
    await writeFile(join(pluginDir, 'cli.cjs'), VERB)
    await writeFile(
      join(pluginDir, 'holi-plugin.json'),
      JSON.stringify({
        id: 'modelokale',
        name: 'Møde\u202elokale\n Nord\u2028',
        version: '0.1.0',
        cli: { run: [process.execPath, 'cli.cjs'], verbs: { book: 'Book a room' } },
      }),
    )
    const { call, deps } = setup()
    await call('community.installFolder', { folder: pluginDir })
    const registry = createCapabilityRegistry()
    registry.register(COMMUNITY_NAMESPACES, communityCapabilities(deps))
    let endpoint: Awaited<ReturnType<typeof publishCliEndpoint>> | undefined
    const server = createBridgeServer({
      log: () => {},
      cli: {
        dispatch: createCapabilityHost({
          registry,
          rootFor: async () => vault,
          get: (_remote) => null,
          core: noCoreServices,
          pluginEnabled: async () => true,
          claims: async () => [],
        }).dispatch,
        commands: () => registry.commands(),
        rootFor: async () => vault,
        machine: {
          token: () => endpoint?.token ?? '',
          resolveTarget: async (selector, cwd) => {
            const physicalCwd = cwd === null ? null : await realpath(cwd).catch(() => cwd)
            const physicalVault = await realpath(vault)
            const selected = selector?.toLowerCase() === 'syv-ai/decks'
            const insideVault =
              physicalCwd === physicalVault || physicalCwd?.startsWith(`${physicalVault}/`)
            return selected || (selector === null && insideVault)
              ? { remote: 'syv-ai/decks', root: physicalVault, live: true }
              : null
          },
        },
      },
    })
    await server.start()
    try {
      endpoint = await publishCliEndpoint(join(userData, 'cli-endpoint.json'), server.port()!)
      const bin = await installHoliCli(userData)
      const book = ['plugin', 'modelokale', 'book', '--room', "Garage 2's", '--start', '10:00']

      const off = await holi(bin, book, '')
      expect(off).toMatchObject({ code: 1, stdout: '' })
      expect(off.stderr).toContain('modelokale does not run in this vault here')

      await mkdir(join(vault, '.holi/settings'), { recursive: true })
      await writeFile(
        join(vault, '.holi/settings/plugins.yaml'),
        'plugins:\n  community: true\n  modelokale: true\n',
      )
      const booked = await holi(bin, book, 'a note\n')
      expect(booked.code).toBe(0)
      expect(booked.stderr).toBe('booked\n')
      expect(JSON.parse(booked.stdout)).toEqual({
        argv: ['book', '--room', "Garage 2's", '--start', '10:00'],
        cwd: await realpath(pluginDir),
        root: vault,
        input: 'a note\n',
      })
      expect((await holi(bin, [...book, '--taken'], '')).code).toBe(3)

      const listed = await holi(bin, ['plugin'], '')
      expect(listed.code).toBe(0)
      expect(listed.stdout).toContain('modelokale (Mødelokale Nord)')
      expect((await call('community.list'))[0]?.name).toBe('Mødelokale Nord')
      expect(listed.stdout).toMatch(/holi plugin modelokale book +Book a room/)
      const unknown = await holi(bin, ['plugin', 'modelokale', 'cancel'], '')
      expect(unknown.code).toBe(1)
      expect(unknown.stderr).toContain('next: run holi plugin modelokale for its verbs')
    } finally {
      await endpoint?.dispose()
      await server.stop()
    }
  })
})

describe('serving', () => {
  async function ready(serveArgs: string[] = [], firstPort?: number) {
    const commit = await makeRepo(serveArgs)
    const s = setup(firstPort)
    await turnOn()
    await s.call('community.install', { repo: 'syv-ai/prezzi', path: '', version: '0.1.0' })
    await s.call('community.consent', { id: 'prezzi', commit })
    await s.call('community.setup', { id: 'prezzi' })
    return s
  }

  test('a pending capability acquire cannot outlive activation disposal', async () => {
    const s = await ready([], 3950)
    const registry = createCapabilityRegistry()
    const unregister = registry.register(COMMUNITY_NAMESPACES, communityCapabilities(s.deps))
    let releaseLookup!: () => void
    let lookupStarted!: () => void
    const lookup = new Promise<void>((resolve) => (lookupStarted = resolve))
    const originalList = s.deps.store.list.bind(s.deps.store)
    let block = false
    s.deps.store.list = async () => {
      if (block) {
        lookupStarted()
        await new Promise<void>((resolve) => (releaseLookup = resolve))
      }
      return originalList()
    }
    const ctx = {
      remote: 'syv-ai/decks',
      root: vault,
      bundle: null,
    } as unknown as CapabilityContext
    block = true
    const pending = registry.run('community.acquire', 'ui', ctx, { path: 'decks/q4/slides.md' })
    await lookup
    const shutdown = s.supervisor.dispose()
    expect(s.supervisor.dispose()).toBe(shutdown)
    await shutdown
    unregister()
    block = false
    releaseLookup()
    await expect(pending).rejects.toThrow(/disposed/)
    expect(s.origins.size).toBe(0)
    expect(s.states).toEqual([])
    expect(registry.has('community.acquire')).toBe(false)
  })

  test('disposal cancels a pending startup', async () => {
    await makeRepo()
    const { supervisor, states, origins } = setup(3945)
    const pending = supervisor.acquire('pending', {
      cwd: repoDir,
      argv: (port) => [process.execPath, 'serve.cjs', 'x', '--port', String(port)],
      env: () => ({ ...process.env, HOLI_FILE: 'x' }),
    })
    await supervisor.dispose()
    await expect(pending).rejects.toThrow(/stopped before it started/)
    expect(states).not.toContainEqual(expect.objectContaining({ state: 'running' }))
    expect(origins.size).toBe(0)
    await supervisor.dispose()
  })

  test('a file the plugin opens gets one server, shared, framed while up', async () => {
    const { call, origins } = await ready()
    const a = await call('community.acquire', { path: 'decks/q4/slides.md' })
    const b = await call('community.acquire', { path: 'decks/q4/slides.md' })
    expect(b.port).toBe(a.port)
    const body = await (await fetch(`http://127.0.0.1:${a.port}/`)).text()
    expect(body).toContain(join('decks', 'q4', 'slides.md'))
    expect(origins).toEqual(new Set([`http://localhost:${a.port}`]))

    await call('community.release', { lease: a.lease })
    await call('community.release', { lease: a.lease })
    expect(await canConnect(a.port)).toBe(true)
    await call('community.release', { lease: b.lease })
    expect(await canConnect(a.port)).toBe(false)
    expect(origins.size).toBe(0)
  })

  test('stopping a server stops what it started', async () => {
    const pidFile = join(dir, 'grandchild.pid')
    process.env.GRANDCHILD_PID_FILE = pidFile
    try {
      const { call } = await ready(['--child'], 3960)
      const { lease } = await call('community.acquire', { path: 'decks/q4/slides.md' })
      const grandchild = Number(await readFile(pidFile, 'utf8'))
      expect(alive(grandchild)).toBe(true)
      await call('community.release', { lease })
      await waitFor(() => !alive(grandchild))
    } finally {
      delete process.env.GRANDCHILD_PID_FILE
    }
  })

  test('a server that exits before it is ready fails with its log', async () => {
    const { call, states } = await ready(['--fail'], 3980)
    await expect(call('community.acquire', { path: 'decks/q4/slides.md' })).rejects.toThrow(
      /before it was ready/,
    )
    expect(states.at(-1)).toMatchObject({ state: 'failed', log: ['no deck here'] })
  })

  test('two files starting at once get their own ports', async () => {
    const { call } = await ready([], 4000)
    await writeFile(join(vault, 'decks/slides.md'), '# Other\n')
    const [a, b] = await Promise.all([
      call('community.acquire', { path: 'decks/q4/slides.md' }),
      call('community.acquire', { path: 'decks/slides.md' }),
    ])
    expect(a.port).not.toBe(b.port)
    expect(await (await fetch(`http://127.0.0.1:${b.port}/`)).text()).not.toMatch(/[\\/]q4[\\/]/)
    await call('community.release', { lease: a.lease })
    await call('community.release', { lease: b.lease })
  })

  test('removing a plugin stops its servers', async () => {
    const { call } = await ready([], 4020)
    const { port } = await call('community.acquire', { path: 'decks/q4/slides.md' })
    await call('community.remove', { id: 'prezzi' })
    expect(await canConnect(port)).toBe(false)
  })

  test('a release and a fresh acquire while starting leave one server, and no orphan', async () => {
    await makeRepo()
    const { supervisor } = setup(4040)
    const pids: number[] = []
    const spec = {
      cwd: repoDir,
      argv: (port: number) => [process.execPath, 'serve.cjs', 'x', '--port', String(port)],
      env: () => ({ ...process.env, HOLI_FILE: 'x' }),
    }
    const first = supervisor.acquire('k', spec)
    await supervisor.release('k')
    const second = supervisor.acquire('k', spec)
    await first.catch(() => undefined)
    const { port } = await second
    expect(await canConnect(port)).toBe(true)
    const listening = execFileSync('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
    })
    pids.push(...listening.trim().split('\n').map(Number))
    await supervisor.release('k')
    expect(await canConnect(port)).toBe(false)
    await waitFor(() => pids.every((pid) => !alive(pid)))
    expect(spawnSync('pgrep', ['-f', repoDir]).status).toBe(1)
  })

  test("a folder document's server is given its entry file", async () => {
    await makeRepo()
    const manifest = JSON.parse(await readFile(join(repoDir, 'holi-plugin.json'), 'utf8'))
    await writeFile(
      join(repoDir, 'holi-plugin.json'),
      JSON.stringify({
        ...manifest,
        version: '0.2.0',
        opens: [],
        folder: { suffix: '.deck', entry: 'slides.md' },
      }),
    )
    git(
      repoDir,
      '-c',
      'user.name=Ada Holm',
      '-c',
      'user.email=ada@syv.ai',
      'commit',
      '-qam',
      'deck',
    )
    git(repoDir, 'tag', 'v0.2.0')
    await mkdir(join(vault, 'prezzis/q4.deck'), { recursive: true })
    await writeFile(join(vault, 'prezzis/q4.deck/slides.md'), '# Q4\n')
    const s = setup(4060)
    await turnOn()
    const row = await s.call('community.install', {
      repo: 'syv-ai/prezzi',
      path: '',
      version: '0.2.0',
    })
    await s.call('community.consent', {
      id: 'prezzi',
      commit: (row.install as { commit: string }).commit,
    })
    await s.call('community.setup', { id: 'prezzi' })
    const { port, lease } = await s.call('community.acquire', { path: 'prezzis/q4.deck' })
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toContain(
      join('q4.deck', 'slides.md'),
    )
    await s.call('community.release', { lease })
    await expect(s.call('community.acquire', { path: 'decks/q4/slides.md' })).rejects.toThrow(
      /no plugin opens/,
    )
  })

  test('a plugin the vault has off serves nothing', async () => {
    const { call } = await ready()
    await writeFile(join(vault, '.holi/settings/plugins.yaml'), 'plugins:\n  community: true\n')
    await expect(call('community.acquire', { path: 'decks/q4/slides.md' })).rejects.toThrow(
      /no plugin opens/,
    )
  })
})

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(check: () => boolean, ms = 5_000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}
