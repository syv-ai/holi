import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { VAULT_PLUGIN_COMMANDS_DIR } from '../../../main/plugin-api'
import {
  linkCommands,
  removeVaultCommands,
  unlinkCommands,
  type PluginCommands,
} from '../main/commands'

let dir: string
let vault: string
let commands: string

async function plugin(id: string, files: Record<string, number>): Promise<string> {
  const codeDir = join(dir, 'plugins', id)
  for (const [file, mode] of Object.entries(files)) {
    await mkdir(join(codeDir, file, '..'), { recursive: true })
    await writeFile(join(codeDir, file), '#!/bin/sh\n')
    await chmod(join(codeDir, file), mode)
  }
  return codeDir
}

const linked = () => readdir(commands).then((names) => names.sort())

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-commands-'))
  vault = join(dir, 'vault')
  commands = join(dir, 'data of ada', 'plugin-commands')
  await mkdir(vault)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('linkCommands', () => {
  test('links each command and replaces what was linked before', async () => {
    const dash = await plugin('dash', { 'bin/dashctl': 0o755 })
    const gh = await plugin('gh', { 'tool.sh': 0o755 })
    expect(
      await linkCommands(
        vault,
        commands,
        [
          { id: 'dash', bin: { dashctl: 'bin/dashctl' }, codeDir: dash },
          { id: 'gh', bin: { ghx: 'tool.sh' }, codeDir: gh },
        ],
        '',
      ),
    ).toEqual({ linked: ['dashctl', 'ghx'], refused: [] })
    expect(await linked()).toEqual(['dashctl', 'ghx'])

    await linkCommands(vault, commands, [{ id: 'gh', bin: { ghx: 'tool.sh' }, codeDir: gh }], '')
    expect(await linked()).toEqual(['ghx'])
    await linkCommands(vault, commands, [], '')
    expect(await linked()).toEqual([])
    expect(existsSync(`${commands}.next`)).toBe(false)
  })

  test('refuses a name the machine already has on PATH, not shadowing it', async () => {
    const machineBin = join(dir, 'usr-bin')
    await mkdir(machineBin)
    await writeFile(join(machineBin, 'dashctl'), '#!/bin/sh\n')
    await chmod(join(machineBin, 'dashctl'), 0o755)
    const dash = await plugin('dash', { 'bin/dashctl': 0o755 })
    const result = await linkCommands(
      vault,
      commands,
      [{ id: 'dash', bin: { dashctl: 'bin/dashctl' }, codeDir: dash }],
      `/nowhere:${machineBin}`,
    )
    expect(result.linked).toEqual([])
    expect(result.refused).toEqual([
      {
        id: 'dash',
        name: 'dashctl',
        reason: `${join(machineBin, 'dashctl')} already answers to dashctl`,
      },
    ])
  })

  test('gives a name to the first plugin by id, and says so to the other', async () => {
    const a = await plugin('alpha', { x: 0o755 })
    const b = await plugin('beta', { x: 0o755 })
    const result = await linkCommands(
      vault,
      commands,
      [
        { id: 'beta', bin: { tool: 'x' }, codeDir: b },
        { id: 'alpha', bin: { tool: 'x' }, codeDir: a },
      ],
      '',
    )
    expect(result).toEqual({
      linked: ['tool'],
      refused: [{ id: 'beta', name: 'tool', reason: 'alpha already adds tool' }],
    })
  })

  test('refuses a missing file, one that is not executable, and a link out of the plugin', async () => {
    const codeDir = await plugin('dash', { 'bin/plain': 0o644 })
    await writeFile(join(dir, 'outside'), '#!/bin/sh\n')
    await chmod(join(dir, 'outside'), 0o755)
    await symlink(join(dir, 'outside'), join(codeDir, 'bin/escape'))
    const result = await linkCommands(
      vault,
      commands,
      [
        {
          id: 'dash',
          bin: { gone: 'bin/gone', plain: 'bin/plain', escape: 'bin/escape' },
          codeDir,
        },
      ],
      '',
    )
    expect(result.linked).toEqual([])
    expect(result.refused.map((r) => r.reason)).toEqual([
      'bin/gone is not in the plugin',
      'bin/plain is not an executable file',
      'bin/escape points outside the plugin',
    ])
  })

  test("refuses a plugin whose folder can't be read, and links the others", async () => {
    const gh = await plugin('gh', { 'tool.sh': 0o755 })
    const gone = join(dir, 'plugins', 'gone')
    const result = await linkCommands(
      vault,
      commands,
      [
        { id: 'gone', bin: { dashctl: 'bin/dashctl' }, codeDir: gone },
        { id: 'gh', bin: { ghx: 'tool.sh' }, codeDir: gh },
      ],
      '',
    )
    expect(result).toEqual({
      linked: ['ghx'],
      refused: [
        { id: 'gone', name: 'dashctl', reason: `the plugin's folder ${gone} can't be read` },
      ],
    })
  })

  test('runs rebuilds of a vault one at a time, the last one winning', async () => {
    const a = await plugin('alpha', { x: 0o755 })
    const b = await plugin('beta', { x: 0o755 })
    const sets: PluginCommands[][] = [
      [{ id: 'alpha', bin: { one: 'x' }, codeDir: a }],
      [{ id: 'beta', bin: { two: 'x' }, codeDir: b }],
      [],
      [
        { id: 'alpha', bin: { one: 'x' }, codeDir: a },
        { id: 'beta', bin: { two: 'x' }, codeDir: b },
      ],
    ]
    const results = await Promise.all(
      [...sets, ...sets].map((plugins) => linkCommands(vault, commands, plugins, '')),
    )
    expect(results.at(-1)).toEqual({ linked: ['one', 'two'], refused: [] })
    expect(await linked()).toEqual(['one', 'two'])
    expect(existsSync(`${commands}.next`)).toBe(false)
  })

  test('reads what runs when its turn comes', async () => {
    const a = await plugin('alpha', { x: 0o755 })
    let running = [{ id: 'alpha', bin: { one: 'x' }, codeDir: a }]
    const first = linkCommands(vault, commands, running, '')
    const second = linkCommands(vault, commands, async () => running, '')
    running = []
    await first
    expect(await second).toEqual({ linked: [], refused: [] })
  })

  test('takes every command away when the community plugin is off', async () => {
    const a = await plugin('alpha', { x: 0o755 })
    await linkCommands(vault, commands, [{ id: 'alpha', bin: { one: 'x' }, codeDir: a }], '')
    await unlinkCommands(vault, commands)
    expect(await linked()).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('removeVaultCommands', () => {
  const old = (name = '') => join(vault, VAULT_PLUGIN_COMMANDS_DIR, name)
  const store = () => join(dir, 'plugins')

  test('removes the links Holi made, and the folder once it is empty', async () => {
    const release = await plugin('dash/abc', { 'bin/dashctl': 0o755 })
    const folder = join(dir, 'my checkout')
    const next = `${old()}.next`
    await mkdir(folder)
    await writeFile(join(folder, 'tool.sh'), '#!/bin/sh\n', { mode: 0o755 })
    await mkdir(old(), { recursive: true })
    await symlink(join(release, 'bin/dashctl'), old('dashctl'))
    await symlink(join(store(), 'gone/abc/x'), old('gone'))
    await symlink(await realpath(join(folder, 'tool.sh')), old('ghx'))
    await mkdir(next)
    await symlink(join(release, 'bin/dashctl'), join(next, 'dashctl'))
    await removeVaultCommands(vault, store(), async () => [
      { id: 'gh', bin: { ghx: 'tool.sh' }, codeDir: folder },
    ])
    expect(existsSync(old())).toBe(false)
    expect(existsSync(next)).toBe(false)
    expect(existsSync(join(release, 'bin/dashctl'))).toBe(true)
    expect(existsSync(join(folder, 'tool.sh'))).toBe(true)
  })

  test('leaves everything it does not recognise', async () => {
    const release = await plugin('dash/abc', { 'bin/dashctl': 0o755 })
    const folder = await plugin('../checkout', { 'tool.sh': 0o755 })
    await mkdir(old('folder'), { recursive: true })
    await writeFile(old('script'), 'mine')
    await symlink(join(folder, 'tool.sh'), old('renamed'))
    await symlink(join(store(), '../checkout/tool.sh'), old('elsewhere'))
    await symlink(`${store()}/../checkout/tool.sh`, old('dotted'))
    await symlink(join(release, 'bin/dashctl'), old('dashctl'))
    await writeFile(join(dir, 'my-tool'), '#!/bin/sh\n', { mode: 0o755 })
    await symlink(join(dir, 'my-tool'), old('ghx'))
    await removeVaultCommands(vault, store(), async () => [
      { id: 'gh', bin: { ghx: 'tool.sh' }, codeDir: folder },
    ])
    expect((await readdir(old())).sort()).toEqual([
      'dotted',
      'elsewhere',
      'folder',
      'ghx',
      'renamed',
      'script',
    ])
  })

  test('goes on after a link it cannot remove', async () => {
    const release = await plugin('dash/abc', { 'bin/dashctl': 0o755 })
    const next = `${old()}.next`
    for (const folder of [old(), next]) {
      await mkdir(folder, { recursive: true })
      await symlink(join(release, 'bin/dashctl'), join(folder, 'dashctl'))
    }
    await chmod(old(), 0o555)
    try {
      await expect(removeVaultCommands(vault, store(), async () => [])).rejects.toThrow()
      expect(await readdir(old())).toEqual(['dashctl'])
      expect(existsSync(next)).toBe(false)
    } finally {
      await chmod(old(), 0o755)
    }
  })

  test.each(['file', 'link', 'nothing'] as const)(
    'stays in the vault when its state folder becomes a link meanwhile (%s there)',
    async (there) => {
      const folder = await plugin('../checkout', { 'tool.sh': 0o755 })
      const target = await realpath(join(folder, 'tool.sh'))
      const elsewhere = join(dir, 'elsewhere')
      const commandsThere = join(elsewhere, basename(VAULT_PLUGIN_COMMANDS_DIR))
      await mkdir(commandsThere, { recursive: true })
      if (there === 'file') await writeFile(join(commandsThere, 'ghx'), 'mine')
      if (there === 'link') await symlink(target, join(commandsThere, 'ghx'))
      await mkdir(old(), { recursive: true })
      await symlink(target, old('ghx'))
      const state = dirname(join(vault, VAULT_PLUGIN_COMMANDS_DIR))
      await removeVaultCommands(vault, store(), async () => {
        await rename(state, `${state}-moved`)
        await symlink(elsewhere, state)
        return [{ id: 'gh', bin: { ghx: 'tool.sh' }, codeDir: folder }]
      })
      expect(await readdir(commandsThere)).toEqual(there === 'nothing' ? [] : ['ghx'])
    },
  )

  test('leaves an entry that is no longer the link it read', async () => {
    const folder = await plugin('../checkout', { 'tool.sh': 0o755 })
    await mkdir(old(), { recursive: true })
    await symlink(await realpath(join(folder, 'tool.sh')), old('ghx'))
    await removeVaultCommands(vault, store(), async () => {
      await rm(old('ghx'))
      await writeFile(old('ghx'), 'mine')
      return [{ id: 'gh', bin: { ghx: 'tool.sh' }, codeDir: folder }]
    })
    expect(await readdir(old())).toEqual(['ghx'])
  })

  test.each([
    VAULT_PLUGIN_COMMANDS_DIR,
    dirname(VAULT_PLUGIN_COMMANDS_DIR),
    dirname(dirname(VAULT_PLUGIN_COMMANDS_DIR)),
  ])('leaves a linked %s and what it leads to', async (linkedFolder) => {
    const release = await plugin('dash/abc', { 'bin/dashctl': 0o755 })
    const elsewhere = join(dir, 'elsewhere')
    const target = join(elsewhere, VAULT_PLUGIN_COMMANDS_DIR.slice(linkedFolder.length))
    await mkdir(target, { recursive: true })
    await symlink(join(release, 'bin/dashctl'), join(target, 'dashctl'))
    await mkdir(dirname(join(vault, linkedFolder)), { recursive: true })
    await symlink(elsewhere, join(vault, linkedFolder))
    await removeVaultCommands(vault, store(), async () => [])
    expect(await readdir(target)).toEqual(['dashctl'])
    expect((await lstat(join(vault, linkedFolder))).isSymbolicLink()).toBe(true)
  })
})
