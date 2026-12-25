import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { holiWebLink, type VaultEntry } from '@holi/shared'
import { openHoliLink } from '../src/main/holi-link-opener'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-link-'))
  roots.push(root)
  const vault = join(root, 'vault')
  await mkdir(join(vault, 'notes', 'folder'), { recursive: true })
  await writeFile(join(vault, 'notes', 'Topic.md'), '# Heading\n')
  const entry: VaultEntry = {
    remote: 'syv-ai/team-notes',
    path: vault,
    name: 'team-notes',
    lastOpenedAt: '2026-01-01T00:00:00Z',
  }
  const showPath = vi.fn()
  const vaults = async () => [entry]
  const deps = { vaults, showPath }
  return { root, vault, entry, deps, showPath }
}

test('returns the parser failure without opening', async () => {
  const { deps, showPath } = await fixture()
  await expect(openHoliLink('holi://open?bad=true', deps)).resolves.toEqual({
    ok: false,
    message: 'This link cannot be opened.',
    detail: expect.any(String),
  })
  expect(showPath).not.toHaveBeenCalled()
})

test('reports a vault that is not registered', async () => {
  const { showPath } = await fixture()
  await expect(
    openHoliLink('holi://open?vault=other/repo&path=notes/Topic.md', {
      vaults: async () => [],
      showPath,
    }),
  ).resolves.toMatchObject({ ok: false, message: 'other/repo is not on this computer.' })
  expect(showPath).not.toHaveBeenCalled()
})

test('refuses the machine-state directory itself without opening it', async () => {
  const { vault, deps, showPath } = await fixture()
  await mkdir(join(vault, '.holi', 'state'), { recursive: true })
  await expect(
    openHoliLink('holi://open?vault=syv-ai/team-notes&path=.holi/state', deps),
  ).resolves.toMatchObject({ ok: false, message: 'This link cannot be opened.' })
  expect(showPath).not.toHaveBeenCalled()
})

test('reports a missing file', async () => {
  const { deps, showPath } = await fixture()
  await expect(
    openHoliLink('holi://open?vault=syv-ai/team-notes&path=missing.md', deps),
  ).resolves.toMatchObject({ ok: false, message: 'missing.md is not in syv-ai/team-notes.' })
  expect(showPath).not.toHaveBeenCalled()
})

test('opens a directory from legacy and HTTPS Holi links without forwarding headings', async () => {
  const { deps, entry, showPath } = await fixture()
  await expect(
    openHoliLink('holi://open?vault=syv-ai/team-notes&path=notes/folder&heading=ignored', deps),
  ).resolves.toEqual({ ok: true })
  expect(showPath).toHaveBeenLastCalledWith(entry.remote, 'notes/folder', { kind: 'directory' })
  await expect(
    openHoliLink(
      'https://syv-ai.github.io/holi/#vault=syv-ai/team-notes&path=notes%2Ffolder&heading=ignored',
      deps,
    ),
  ).resolves.toEqual({ ok: true })
  expect(showPath).toHaveBeenLastCalledWith(entry.remote, 'notes/folder', { kind: 'directory' })
})

test('opens the HTTPS sharing format through the same authoritative checks', async () => {
  const { deps, entry, showPath } = await fixture()
  await expect(
    openHoliLink(
      'https://syv-ai.github.io/holi/#vault=syv-ai/team-notes&path=notes%2FTopic.md&heading=the-heading',
      deps,
    ),
  ).resolves.toEqual({ ok: true })
  expect(showPath).toHaveBeenCalledWith(entry.remote, 'notes/Topic.md', { heading: 'the-heading' })
})

test('opens a file and a folder whose names are stored decomposed, by the name on disk', async () => {
  const { vault, deps, entry, showPath } = await fixture()
  const folder = 'M\u00f8der p\u00e5 \u00e5en'.normalize('NFD')
  const file = `${folder}/${'\u00c5rsplan.md'.normalize('NFD')}`
  await mkdir(join(vault, folder))
  await writeFile(join(vault, file), '# Plan\n')
  await openHoliLink(holiWebLink({ remote: entry.remote, path: file }), deps)
  expect(showPath).toHaveBeenLastCalledWith(entry.remote, file, {})
  await openHoliLink(holiWebLink({ remote: entry.remote, path: folder }), deps)
  expect(showPath).toHaveBeenLastCalledWith(entry.remote, folder, { kind: 'directory' })
})

test('matches remote case and forwards path and heading to the shared route', async () => {
  const { deps, entry, showPath } = await fixture()
  await expect(
    openHoliLink(
      'holi://open?vault=SYV-AI/TEAM-NOTES&path=notes/Topic.md&heading=the-heading',
      deps,
    ),
  ).resolves.toEqual({ ok: true })
  expect(showPath).toHaveBeenCalledWith(entry.remote, 'notes/Topic.md', { heading: 'the-heading' })
})

test('exactPath rejects a symlink out of the vault', async () => {
  const { root, vault, deps, showPath } = await fixture()
  await writeFile(join(root, 'outside.md'), 'outside')
  await symlink(join(root, 'outside.md'), join(vault, 'escape.md'))
  await expect(
    openHoliLink('holi://open?vault=syv-ai/team-notes&path=escape.md', deps),
  ).resolves.toMatchObject({ ok: false, message: 'escape.md is not in syv-ai/team-notes.' })
  expect(showPath).not.toHaveBeenCalled()
})
