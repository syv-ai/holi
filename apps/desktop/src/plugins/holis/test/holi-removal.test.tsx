import { act, render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { HoliSettingsDialog } from '../renderer/holi-settings-dialog'
import { holisAtom, holiSettingsAtom, type HoliSummary } from '../renderer/state'

const run = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/lib/trpc', () => ({
  trpc: { cap: { run: { mutate: (input: unknown) => run(input) } } },
}))

const holi = (id: string): HoliSummary => ({
  path: `.holi/holis/${id}/holi.yaml`,
  dir: `.holi/holis/${id}`,
  id,
  local: false,
  folder: true,
  name: id,
  status: 'approved',
  provider: 'claude',
  runs: [],
  jobs: [],
})

let settle: { resolve: () => void; reject: (error: Error) => void }

beforeEach(() => {
  toastError.mockReset()
  run.mockReset().mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        settle = { resolve: () => resolve({ ok: true }), reject }
      }),
  )
})

async function removing() {
  const user = userEvent.setup()
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  store.set(holisAtom, [holi('scout'), holi('other')])
  store.set(holiSettingsAtom, { id: 'scout', section: 'general' })
  render(
    <Provider store={store}>
      <HoliSettingsDialog />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: /^Remov/ }))
  await user.click(screen.getByRole('button', { name: /^Remov/ }))
  expect(run).toHaveBeenCalledTimes(1)
  return store
}

test('a removal under way can be neither confirmed again nor cancelled, and closes its own settings', async () => {
  const store = await removing()
  expect(screen.getByRole('button', { name: /^Remov/ })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  await act(async () => settle.resolve())
  expect(store.get(holiSettingsAtom)).toBeNull()
})

test("a removal that ends leaves another Holi's settings open", async () => {
  const store = await removing()
  const other = { id: 'other', section: 'general' as const }
  act(() => store.set(holiSettingsAtom, other))
  await act(async () => settle.resolve())
  expect(store.get(holiSettingsAtom)).toEqual(other)
})

test('a refused removal is told where the person is', async () => {
  await removing()
  await act(async () => settle.reject(new Error('It may still be going.')))
  expect(screen.getByText('It may still be going.')).toBeInTheDocument()
  expect(toastError).not.toHaveBeenCalled()
})

test('a refused removal reaches a person who closed the settings', async () => {
  const store = await removing()
  act(() => store.set(holiSettingsAtom, null))
  await act(async () => settle.reject(new Error('It may still be going.')))
  expect(toastError).toHaveBeenCalledTimes(1)
})
