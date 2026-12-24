import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { ensureSeeded } from '../../../main/vault/seed/seed'
import { claudeSeed } from '../main/claude/seed'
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

  it('leaves malformed settings as they are, and says so once', async () => {
    const root = await vault('{ broken')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await reconcileMemoryOverviewHook(root, true)
    await reconcileMemoryOverviewHook(root, false)
    expect(await readFile(join(root, '.claude', 'settings.json'), 'utf8')).toBe('{ broken')
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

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
