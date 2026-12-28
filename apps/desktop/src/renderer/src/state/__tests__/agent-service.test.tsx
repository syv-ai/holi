import { VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { atom, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { toast } from '@/lib/toast'
import { mergeSkillsConflictsAtom, skillsNoticeAtom, updateSkillsAtom } from '@/state/skills'

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      run: {
        mutate: async ({ name }: { name: string }) =>
          name === 'skills.update'
            ? {
                summary: 'Updated',
                changed: [],
                conflicts: { prompt: 'Merge', summary: 'Started' },
              }
            : { pending: [], linked: [], release: null, autoUpdate: false },
      },
    },
  },
}))
import type { RendererPlugin } from '@/plugin-api/types'
import { agentSourceAtom, installedPluginsAtom } from '@/state/plugins'
import { vaultSettingsAtom } from '@/state/settings'
import { activeRemoteAtom } from '@/state/vaults'

const STAND_IN: RendererPlugin = {
  info: { id: 'stand-in', label: 'Stand-in', default: true },
  agent: {
    name: 'Helper',
    sessions: atom([]),
    targets: atom({ sessions: [], default: 'new' }),
    ask: atom(null, async () => ({ ok: true as const })),
    start: atom(null, async () => ({ ok: true as const })),
    startOnce: atom(null, async () => ({ ok: true as const })),
    show: atom(null, async () => ({ ok: true as const })),
    runs: {
      files: atom({}),
      reviewed: atom({}),
      load: atom(null, async () => {}),
      review: atom(null, () => {}),
      keep: atom(null, () => {}),
      revert: atom(null, async () => ({ ok: true as const })),
    },
  },
}

test('a refused skills merge reports why and leaves a retry that clears on success', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  let attempts = 0
  const start = atom(null, async () => {
    attempts++
    if (attempts === 1) return { ok: false as const, message: 'Sign in first' }
    if (attempts === 2) throw new Error('Offline')
    return { ok: true as const }
  })
  store.set(installedPluginsAtom, [{ ...STAND_IN, agent: { ...STAND_IN.agent!, start } }])
  await store.set(updateSkillsAtom)
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Sign in first'))
  expect(store.get(skillsNoticeAtom)?.conflicts).not.toBeNull()
  await store.set(mergeSkillsConflictsAtom)
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Offline'))
  await store.set(mergeSkillsConflictsAtom)
  expect(store.get(skillsNoticeAtom)).toBeNull()
  expect(attempts).toBe(3)
})

test('there is no agent service while the plugin providing it is off', () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  store.set(installedPluginsAtom, [STAND_IN])
  expect(store.get(agentSourceAtom)).toBe(STAND_IN.agent)

  store.set(vaultSettingsAtom, {
    remote: 'o/vault',
    settings: {
      ...VAULT_SETTING_DEFAULTS,
      plugins: { vault: { 'stand-in': false }, localOff: [] },
      warnings: [],
    },
  })
  expect(store.get(agentSourceAtom)).toBeNull()
})
