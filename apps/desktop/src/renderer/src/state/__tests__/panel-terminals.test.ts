/**
 * A command run in a new shell of the bottom panel: the shell made first,
 * then the panel opened on it, then the command typed with its Enter.
 */
import { createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { bottomPanelAtom } from '@/state/bottom-panel'
import { activePanelTerminalAtom, runInPanelTerminalAtom } from '@/state/panel-terminals'
import { activeRemoteAtom } from '@/state/vaults'

const create = vi.hoisted(() => vi.fn())
const write = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('@/lib/trpc', () => ({
  trpc: { terminal: { create: { mutate: create }, write: { mutate: write } } },
}))

beforeEach(() => {
  create.mockReset()
  write.mockClear()
})

test('runs a command in a new shell, in front, with the panel open on it', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  create.mockResolvedValue({
    ok: true,
    terminal: { id: 't2', title: 'zsh', exitCode: null, context: null },
  })
  expect(await store.set(runInPanelTerminalAtom, "cd '/w/flows' && claude --resume s1")).toBe(true)
  expect(store.get(activePanelTerminalAtom)).toBe('t2')
  expect(store.get(bottomPanelAtom)).toMatchObject({ open: true, tab: 'terminal' })
  expect(write).toHaveBeenCalledWith({
    remote: 'syv/vault',
    id: 't2',
    data: "cd '/w/flows' && claude --resume s1\r",
  })
})

test('types nothing when no shell could start', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  create.mockResolvedValue({ ok: false, message: 'node-pty did not load' })
  expect(await store.set(runInPanelTerminalAtom, 'claude --resume s1')).toBe(false)
  expect(write).not.toHaveBeenCalled()
})
