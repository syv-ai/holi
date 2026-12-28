import { appendFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { ensureSeeded } from '../../../main/vault/seed/seed'
import { claudeSeed } from '../main/claude/seed'
import { hookCommand, LOCAL_SETTINGS, SETTINGS } from '../main/claude/settings'
import { reconcileMemoryOverviewHook } from '../main/memory/overview-hook'

const roots: string[] = []
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

async function vault(settings: string) {
  const root = await mkdtemp(join(tmpdir(), 'holi-overview-reconcile-'))
  roots.push(root)
  await mkdir(join(root, '.claude', 'hooks'), { recursive: true })
  await writeFile(join(root, '.claude', 'settings.json'), settings)
  await writeFile(join(root, '.claude', 'hooks', 'memory-overview.mjs'), 'keep bytes\n')
  return root
}

describe('reconcileMemoryOverviewHook', () => {
  it('disables and re-enables only its hook, idempotently', async () => {
    const initial = JSON.stringify({
      hooks: {
        SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'custom' }] }],
      },
      permissions: { allow: ['Read(*)'] },
      other: true,
    })
    const root = await vault(initial)
    const script = join(root, '.claude', 'hooks', 'memory-overview.mjs')
    await reconcileMemoryOverviewHook(root, true)
    const enabled = await readFile(join(root, '.claude', 'settings.json'), 'utf8')
    const managed = (settings: {
      hooks: { SessionStart: { matcher?: string; hooks: { command: string }[] }[] }
    }) =>
      settings.hooks.SessionStart.filter((g) =>
        g.hooks.some((h) => h.command.includes('.claude/hooks/memory-overview.mjs')),
      )
    expect(managed(JSON.parse(enabled))).toHaveLength(1)
    expect(managed(JSON.parse(enabled))[0]!.matcher).toBeUndefined()
    await reconcileMemoryOverviewHook(root, true)
    expect(await readFile(join(root, '.claude', 'settings.json'), 'utf8')).toBe(enabled)
    await reconcileMemoryOverviewHook(root, false)
    await reconcileMemoryOverviewHook(root, false)
    const disabled = JSON.parse(await readFile(join(root, '.claude', 'settings.json'), 'utf8'))
    expect(managed(disabled)).toHaveLength(0)
    await reconcileMemoryOverviewHook(root, true)
    expect(
      managed(JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8'))),
    ).toHaveLength(1)
    expect(disabled.permissions).toEqual({ allow: ['Read(*)'] })
    expect(disabled.hooks.SessionStart[0]).toEqual({
      matcher: 'startup',
      hooks: [{ type: 'command', command: 'custom' }],
    })
    expect(await readFile(script, 'utf8')).toBe('keep bytes\n')
  })

  describe('when memory is off', () => {
    afterEach(() => vi.restoreAllMocks())

    const MANAGED = { type: 'command', command: hookCommand('memory-overview') }
    const OWN = { type: 'command', command: 'custom' }
    const wired = JSON.stringify({ hooks: { SessionStart: [{ hooks: [MANAGED, OWN] }] } })
    const groupsIn = async (root: string, rel: string) =>
      JSON.parse(await readFile(join(root, rel), 'utf8')).hooks.SessionStart

    it("keeps the person's hooks in the same group", async () => {
      const root = await vault(wired)
      await reconcileMemoryOverviewHook(root, false)
      expect(await groupsIn(root, SETTINGS)).toEqual([{ hooks: [OWN] }])
    })

    it('writes nothing once the hook is gone', async () => {
      const root = await vault(wired)
      await writeFile(join(root, LOCAL_SETTINGS), wired)
      const written = () =>
        Promise.all(
          [SETTINGS, LOCAL_SETTINGS].map(async (rel) => {
            const { ino, mtimeMs } = await stat(join(root, rel))
            return { ino, mtimeMs }
          }),
        )
      await reconcileMemoryOverviewHook(root, false)
      const once = await written()
      await reconcileMemoryOverviewHook(root, false)
      expect(await written()).toEqual(once)
    })

    it('updates the settings beside a local file it cannot read, and says so once', async () => {
      const root = await vault(wired)
      const latin1 = Buffer.from('{"name":"\xe6"}', 'latin1')
      await writeFile(join(root, LOCAL_SETTINGS), latin1)
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      for (let i = 0; i < 2; i++) await reconcileMemoryOverviewHook(root, false)
      expect(await groupsIn(root, SETTINGS)).toEqual([{ hooks: [OWN] }])
      expect(await readFile(join(root, LOCAL_SETTINGS))).toEqual(latin1)
      expect(log).toHaveBeenCalledTimes(1)
    })

    it('updates the local file when the settings change under it, and reports that', async () => {
      const root = await vault(wired)
      await writeFile(join(root, LOCAL_SETTINGS), wired)
      const savedMeanwhile = () => {
        appendFileSync(join(root, SETTINGS), '\n')
        return true
      }
      await expect(reconcileMemoryOverviewHook(root, false, savedMeanwhile)).rejects.toThrow()
      expect(await groupsIn(root, LOCAL_SETTINGS)).toEqual([{ hooks: [OWN] }])
      expect((await readFile(join(root, SETTINGS), 'utf8')).trim()).toBe(wired)
    })
  })

  it.each(['{ broken', '{"permissions":[]}', '{"hooks":{"SessionStart":null}}'])(
    'leaves malformed settings %s alone and warns once',
    async (original) => {
      const root = await vault(original)
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      await reconcileMemoryOverviewHook(root, true)
      await reconcileMemoryOverviewHook(root, false)
      expect(await readFile(join(root, '.claude', 'settings.json'), 'utf8')).toBe(original)
      expect(log).toHaveBeenCalledTimes(1)
      log.mockRestore()
    },
  )

  describe.skipIf(process.platform === 'win32')('when settings.json is a link', () => {
    const COMMAND = 'memory-overview.mjs'
    const textOf = (root: string, name: string) => readFile(join(root, '.claude', name), 'utf8')
    let log: MockInstance
    beforeEach(() => {
      log = vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => log.mockRestore())

    async function linkedOut() {
      const root = await vault('{}')
      const outside = await mkdtemp(join(tmpdir(), 'holi-outside-'))
      roots.push(outside)
      const target = join(outside, 'settings.json')
      await writeFile(target, '{"permissions":{}}')
      await rm(join(root, '.claude', 'settings.json'))
      await symlink(target, join(root, '.claude', 'settings.json'))
      await ensureSeeded(root, [claudeSeed])
      return { root, target }
    }

    it('turns the overview off and on in the file seeding wrote', async () => {
      const { root, target } = await linkedOut()
      expect(await textOf(root, 'settings.local.json')).toContain(COMMAND)

      for (let i = 0; i < 2; i++) await reconcileMemoryOverviewHook(root, false)
      expect(await textOf(root, 'settings.local.json')).not.toContain(COMMAND)

      await reconcileMemoryOverviewHook(root, true)
      expect(await textOf(root, 'settings.local.json')).toContain(COMMAND)
      expect(await readFile(target, 'utf8')).toBe('{"permissions":{}}')
      expect(log).toHaveBeenCalledTimes(1)
    })

    it('turns it off in both files once the link is gone', async () => {
      const { root } = await linkedOut()
      await rm(join(root, '.claude', 'settings.json'))
      await ensureSeeded(root, [claudeSeed])
      for (const name of ['settings.json', 'settings.local.json'])
        expect(await textOf(root, name)).toContain(COMMAND)

      await reconcileMemoryOverviewHook(root, false)

      for (const name of ['settings.json', 'settings.local.json'])
        expect(await textOf(root, name)).not.toContain(COMMAND)
    })
  })
})
