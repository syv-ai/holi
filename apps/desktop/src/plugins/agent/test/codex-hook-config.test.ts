import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { reconcileCodexSessionStart, SESSION_START_COMMAND } from '../main/codex/hook-config'

async function vault(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'holi-codex-hooks-'))
  await mkdir(join(root, '.holi'), { recursive: true })
  await writeFile(join(root, '.holi', 'vault'), 'vault\n')
  return root
}

describe('vault-local Codex SessionStart hook reconciliation', () => {
  it('preserves unrelated config and is idempotent', async () => {
    const root = await vault()
    try {
      const configPath = join(root, '.codex', 'hooks.json')
      await mkdir(join(root, '.codex'), { recursive: true })
      const initial = {
        custom: { retained: true },
        hooks: {
          OtherEvent: [{ hooks: [{ type: 'command', command: 'echo other' }] }],
          SessionStart: [
            { matcher: 'startup', hooks: [{ type: 'command', command: 'echo user' }] },
          ],
        },
      }
      await writeFile(configPath, JSON.stringify(initial))
      await reconcileCodexSessionStart(root)
      const first = await readFile(configPath, 'utf8')
      await reconcileCodexSessionStart(root)
      expect(await readFile(configPath, 'utf8')).toBe(first)
      const parsed = JSON.parse(first)
      expect(parsed.custom).toEqual(initial.custom)
      expect(parsed.hooks.OtherEvent).toEqual(initial.hooks.OtherEvent)
      expect(parsed.hooks.SessionStart[0]).toEqual(initial.hooks.SessionStart[0])
      expect(parsed.hooks.SessionStart[1].hooks).toEqual([
        { type: 'command', command: SESSION_START_COMMAND },
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses malformed config without overwriting it', async () => {
    const root = await vault()
    try {
      await mkdir(join(root, '.codex'), { recursive: true })
      const path = join(root, '.codex', 'hooks.json')
      await writeFile(path, '{broken')
      await expect(reconcileCodexSessionStart(root)).rejects.toThrow(/Malformed Codex hooks config/)
      expect(await readFile(path, 'utf8')).toBe('{broken')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses a config path that escapes through a symlink', async () => {
    const root = await vault()
    const outside = await mkdtemp(join(tmpdir(), 'holi-codex-outside-'))
    try {
      await symlink(outside, join(root, '.codex'))
      await expect(reconcileCodexSessionStart(root)).rejects.toThrow(/not owned by vault/)
      expect(await readFile(join(outside, 'hooks.json'), 'utf8').catch(() => null)).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })
})
