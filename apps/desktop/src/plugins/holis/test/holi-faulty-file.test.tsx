import { render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { activeRemoteAtom, appModeAtom } from '@/plugin-api'
import { General } from '../renderer/holi-settings-general'
import type { HoliSummary } from '../renderer/state'

const remove = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('../renderer/holis-cap', () => ({ holiCap: { remove } }))

const HOLI: HoliSummary = {
  id: 'proposal',
  path: '.holi/holis/proposal/holi.yaml',
  dir: '.holi/holis/proposal',
  local: false,
  folder: true,
  name: 'proposal',
  status: 'invalid',
  provider: 'claude',
  error: 'it is not YAML',
  unreadFile: '.holi/holis/proposal/holi.yaml',
  runs: [],
}

test('a Holi whose file cannot be read shows the reason in place of its settings, and can be removed', async () => {
  const user = userEvent.setup()
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  render(
    <Provider store={store}>
      <General holi={HOLI} onError={() => {}} />
    </Provider>,
  )

  const notice = screen.getByRole('alert')
  expect(notice).toHaveTextContent('it is not YAML')
  expect(notice).toHaveTextContent(HOLI.unreadFile!)
  expect(screen.queryAllByRole('textbox')).toEqual([])
  expect(screen.queryAllByRole('combobox')).toEqual([])

  await user.click(screen.getByRole('button', { name: 'Remove…' }))
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  expect(remove).toHaveBeenCalledWith('o/vault', { holi: 'proposal', link: false })

  await user.click(within(notice).getByRole('button', { name: 'Open file' }))
  expect(store.get(appModeAtom)).toBe('documents')
})
