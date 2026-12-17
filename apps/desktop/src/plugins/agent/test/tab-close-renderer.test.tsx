import { atom, createStore } from 'jotai'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeRemoteAtom, type TabDescriptor } from '@/plugin-api'
import { agentCap } from '../renderer/agent-cap'
import { closeAgentWindowTabs, observeAgentTabCloses } from '../renderer/state/tab-close'

vi.mock('../renderer/agent-cap', () => ({ agentCap: { closeTabs: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/plugin-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/plugin-api')>()),
  openTabDescriptorsAtom: (remote: string) => inventory(remote),
}))

const inventories = new Map<string, ReturnType<typeof makeInventory>>()
function makeInventory() {
  return atom<readonly TabDescriptor[]>([])
}
function inventory(remote: string) {
  let value = inventories.get(remote)
  if (!value) {
    value = makeInventory()
    inventories.set(remote, value)
  }
  return value
}
const off: Array<() => void> = []
beforeEach(() => {
  inventories.clear()
  vi.mocked(agentCap.closeTabs).mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => off.splice(0).forEach((stop) => stop()))
const session = (id: string): TabDescriptor => ({
  kind: 'session',
  owner: 'agent',
  id: `session:${id}`,
})
const terminal = (id: string): TabDescriptor => ({ kind: 'surface', surface: 'agent', id })

it('closes both representations and bulk removals from the remote-specific inventory', async () => {
  const store = createStore()
  const tabs = inventory('owner/one')
  store.set(tabs, [session('s1'), terminal('t1'), session('s2')])
  off.push(observeAgentTabCloses('owner/one', store))
  store.set(tabs, [terminal('t1'), session('s2')])
  await vi.waitFor(() =>
    expect(agentCap.closeTabs).toHaveBeenCalledWith('owner/one', {
      targets: [{ kind: 'session', id: 's1' }],
    }),
  )
  store.set(tabs, [])
  await vi.waitFor(() =>
    expect(agentCap.closeTabs).toHaveBeenCalledWith('owner/one', {
      targets: [
        { kind: 'terminal', id: 't1' },
        { kind: 'session', id: 's2' },
      ],
    }),
  )
})

it('does not stop for unchanged membership, another vault or disposal', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/one')
  const tabs = inventory('owner/one')
  store.set(tabs, [session('s1'), session('s2')])
  const stop = observeAgentTabCloses('owner/one', store)
  off.push(stop)
  store.set(tabs, [session('s2'), session('s1')])
  store.set(activeRemoteAtom, 'owner/two')
  store.set(inventory('owner/two'), [session('other')])
  store.set(inventory('owner/two'), [])
  stop()
  store.set(tabs, [])
  await Promise.resolve()
  expect(agentCap.closeTabs).not.toHaveBeenCalled()
})

it('window close submits agent descriptors but no overview or foreign tabs', async () => {
  await closeAgentWindowTabs('owner/one', [
    session('s1'),
    terminal('t1'),
    { kind: 'agents-home' },
    { kind: 'surface', surface: 'agent' },
    { kind: 'session', owner: 'community', id: 'other' },
    { kind: 'doc', path: 'note.md' },
  ])
  expect(agentCap.closeTabs).toHaveBeenCalledWith('owner/one', {
    targets: [
      { kind: 'session', id: 's1' },
      { kind: 'terminal', id: 't1' },
    ],
  })
  vi.mocked(agentCap.closeTabs).mockResolvedValue({ ok: false, message: 'cleanup unconfirmed' })
  await expect(closeAgentWindowTabs('owner/one', [session('s1')])).rejects.toThrow(
    'cleanup unconfirmed',
  )
})

it('window preparation still evaluates the policy with no tabbed sessions', async () => {
  await closeAgentWindowTabs('owner/one', [{ kind: 'doc', path: 'note.md' }])
  expect(agentCap.closeTabs).toHaveBeenCalledWith('owner/one', { targets: [] })
})
