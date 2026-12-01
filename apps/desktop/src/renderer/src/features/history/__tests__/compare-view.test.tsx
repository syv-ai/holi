import { beforeEach, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'

const { compareQuery } = vi.hoisted(() => ({ compareQuery: vi.fn() }))
vi.mock('@/lib/trpc', () => ({ trpc: { history: { compareRevisions: { query: compareQuery } } } }))

import { render, screen } from '@/test/render'
import { CompareView } from '../compare-view'
import { activeRemoteAtom } from '@/state/vaults'
import type { FileCommit } from '../use-file-history'

const commits: FileCommit[] = [
  {
    sha: 'a'.repeat(40),
    subject: 'Initial version',
    date: '2026-01-01',
    author: 'Ada',
    added: 2,
    removed: 0,
  },
  {
    sha: 'b'.repeat(40),
    subject: 'Intermediate edit',
    date: '2026-01-02',
    author: 'Ada',
    added: 1,
    removed: 1,
  },
  {
    sha: 'c'.repeat(40),
    subject: 'Selected revision',
    date: '2026-01-03',
    author: 'Ada',
    added: 1,
    removed: 1,
  },
]

beforeEach(() => compareQuery.mockReset())

function renderCompare() {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/repo')
  return render(
    <Provider store={store}>
      <CompareView path="notes/readme.md" after={commits[2]!.sha} commits={commits} />
    </Provider>,
  )
}

it('compares the selected non-adjacent exact endpoints and renders their diff', async () => {
  compareQuery.mockResolvedValue({ kind: 'text', before: 'old line', after: 'new line' })
  const user = userEvent.setup()
  renderCompare()
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))

  expect(await screen.findByText('new line')).toBeTruthy()
  expect(compareQuery).toHaveBeenCalledWith({
    remote: expect.any(String),
    path: 'notes/readme.md',
    before: commits[0]!.sha,
    after: commits[2]!.sha,
  })
})

it('distinguishes unchanged content, unavailable revisions, and retryable failures', async () => {
  const user = userEvent.setup()
  compareQuery.mockResolvedValueOnce({ kind: 'text', before: 'same text', after: 'same text' })
  const view = renderCompare()
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))
  expect(await screen.findByText('These revisions are unchanged')).toBeTruthy()

  compareQuery.mockResolvedValueOnce({ kind: 'unavailable', reason: 'missing' })
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Intermediate edit/ }))
  expect(await screen.findByText('Comparison unavailable')).toBeTruthy()

  compareQuery.mockRejectedValueOnce(new Error('temporary comparison failure'))
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))
  expect(await screen.findByText('temporary comparison failure')).toBeTruthy()
  compareQuery.mockResolvedValueOnce({ kind: 'text', before: 'old', after: 'new' })
  await user.click(screen.getByRole('button', { name: /retry/i }))
  expect(await screen.findByText('new')).toBeTruthy()
  view.unmount()
})
