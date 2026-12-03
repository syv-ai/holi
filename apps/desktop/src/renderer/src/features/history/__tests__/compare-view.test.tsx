import { act } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '../../../../../main/router'

type ComparisonInput = inferRouterInputs<AppRouter>['history']['compareRevisions']
type ComparisonResult = inferRouterOutputs<AppRouter>['history']['compareRevisions']

const { compareQuery } = vi.hoisted(() => ({
  compareQuery: vi.fn<(input: ComparisonInput) => Promise<ComparisonResult>>(),
}))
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

function renderCompare(path = 'notes/readme.md') {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/repo')
  const view = render(
    <Provider store={store}>
      <CompareView path={path} after={commits[2]!.sha} commits={commits} />
    </Provider>,
  )
  return { ...view, store }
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

it.each([
  { before: 'hello', after: 'hello\n', change: /final newline added/i },
  { before: 'hello\n', after: 'hello', change: /final newline removed/i },
  { before: '', after: '\n', change: /final newline added/i },
  { before: '\n', after: '', change: /final newline removed/i },
])('shows newline termination changes for $before → $after', async ({ before, after, change }) => {
  compareQuery.mockResolvedValue({ kind: 'text', before, after })
  const user = userEvent.setup()
  renderCompare()
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))

  expect(await screen.findByText(change)).toBeVisible()
  expect(screen.queryByText('These revisions are unchanged')).toBeNull()
})

it('keeps a valid empty file distinct from a missing revision', async () => {
  const user = userEvent.setup()
  compareQuery.mockResolvedValueOnce({ kind: 'text', before: '', after: 'restored text' })
  renderCompare()
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))
  expect(await screen.findByText('restored text')).toBeTruthy()
  expect(screen.queryByText('Comparison unavailable')).toBeNull()

  compareQuery.mockResolvedValueOnce({ kind: 'unavailable', reason: 'missing' })
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Intermediate edit/ }))
  expect(await screen.findByText('Comparison unavailable')).toBeTruthy()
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

  compareQuery.mockResolvedValueOnce({ kind: 'unavailable', reason: 'error' })
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))
  expect(await screen.findByText('The revisions could not be read.')).toBeTruthy()
  compareQuery.mockResolvedValueOnce({
    kind: 'text',
    before: 'recovered old',
    after: 'recovered backend read',
  })
  await user.click(screen.getByRole('button', { name: /retry/i }))
  expect(await screen.findByText('recovered backend read')).toBeTruthy()

  compareQuery.mockResolvedValueOnce({ kind: 'unavailable', reason: 'stale' })
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Intermediate edit/ }))
  expect(
    await screen.findByText('The active vault changed before the comparison finished.'),
  ).toBeTruthy()
  compareQuery.mockResolvedValueOnce({
    kind: 'text',
    before: 'recovered old',
    after: 'recovered new',
  })
  await user.click(screen.getByRole('button', { name: /retry/i }))
  expect(await screen.findByText('recovered new')).toBeTruthy()

  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  compareQuery.mockRejectedValueOnce(new Error('temporary comparison failure'))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))
  expect(await screen.findByText('temporary comparison failure')).toBeTruthy()
  compareQuery.mockResolvedValueOnce({ kind: 'text', before: 'old', after: 'new' })
  await user.click(screen.getByRole('button', { name: /retry/i }))
  expect(await screen.findByText('new')).toBeTruthy()
  view.unmount()
})

it('ignores a prior endpoint response when the selected revision changes', async () => {
  let resolveFirst!: (result: ComparisonResult) => void
  compareQuery
    .mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
    .mockResolvedValueOnce({ kind: 'text', before: 'current before', after: 'current after' })
  const user = userEvent.setup()
  renderCompare()
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Intermediate edit/ }))
  expect(await screen.findByText('current after')).toBeTruthy()

  await act(async () => {
    resolveFirst({ kind: 'text', before: 'stale before', after: 'stale after' })
  })
  expect(screen.queryByText('stale after')).toBeNull()
  expect(screen.getByText('current after')).toBeTruthy()
})

it('rejects responses from an old path and an A-to-B-to-A vault transition', async () => {
  let resolvePath!: (result: ComparisonResult) => void
  let resolveVault!: (result: ComparisonResult) => void
  compareQuery
    .mockReturnValueOnce(new Promise((resolve) => (resolvePath = resolve)))
    .mockResolvedValueOnce({ kind: 'text', before: 'new path', after: 'path result' })
  const user = userEvent.setup()
  const view = renderCompare()
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Initial version/ }))

  view.rerender(
    <Provider store={view.store}>
      <CompareView path="notes/renamed.md" after={commits[2]!.sha} commits={commits} />
    </Provider>,
  )
  expect(await screen.findByText('path result')).toBeTruthy()
  await act(async () => {
    resolvePath({ kind: 'text', before: 'stale path', after: 'stale path result' })
  })
  expect(screen.queryByText('stale path result')).toBeNull()

  compareQuery
    .mockReturnValueOnce(new Promise((resolve) => (resolveVault = resolve)))
    .mockResolvedValueOnce({ kind: 'text', before: 'current vault', after: 'vault result' })
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /Intermediate edit/ }))
  view.store.set(activeRemoteAtom, 'other/repo')
  view.store.set(activeRemoteAtom, 'owner/repo')
  expect(await screen.findByText('vault result')).toBeTruthy()
  await act(async () => {
    resolveVault({ kind: 'text', before: 'stale vault', after: 'stale vault result' })
  })
  expect(screen.queryByText('stale vault result')).toBeNull()
})
