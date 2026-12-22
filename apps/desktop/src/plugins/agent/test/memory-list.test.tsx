import { render, screen, within } from '@/test/render'
import { Provider, createStore } from 'jotai'
import { emptyVaultSnapshot } from '@holi/shared'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom, snapshotAtom } from '@/plugin-api'
import { MemoryList } from '../renderer/agents/memory-list'

const read = vi.hoisted(() => vi.fn())

vi.mock('@/plugin-api', async (original) => {
  const real = await original<typeof import('@/plugin-api')>()
  return {
    ...real,
    trpc: { notes: { read: { query: read } } },
  }
})

const REMOTE = 'syv/vault'
const SHARED_PATH = '.holi/memory/shared.md'
const PERSONAL_PATH = '.holi/memory/new-files-start-local.local.md'

beforeEach(() => {
  read.mockImplementation(({ path }: { path: string }) =>
    Promise.resolve(
      path === SHARED_PATH
        ? `---\ntype: convention\ndescription: Shared practice\n---\nUse shared notes.`
        : `---\ntype: convention\ndescription: Personal preference\n---\nStart new notes locally.`,
    ),
  )
})

test('shows shared and personal memories from their respective snapshot entries', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [{ path: SHARED_PATH, kind: 'note', updatedAt: 'shared-update' }],
    files: [{ path: PERSONAL_PATH, updatedAt: 'personal-update' }],
    claimed: {},
  })

  render(
    <Provider store={store}>
      <MemoryList />
    </Provider>,
  )

  const group = await screen.findByRole('region', { name: 'convention' })
  expect(within(group).getByText('Shared practice')).toBeInTheDocument()
  const personal = within(group).getByText('Personal preference').closest('li')
  expect(personal).toBeInTheDocument()
  expect(within(personal!).getByText('personal')).toBeInTheDocument()
})
