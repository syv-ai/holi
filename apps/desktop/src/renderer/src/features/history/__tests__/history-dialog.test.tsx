import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openRepo } from '../../../../../main/git'
import { render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '../../../../../main/router'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'
import { HistoryDialog } from '../history-dialog'
import type { FileCommit, FileHistory } from '../use-file-history'

type ComparisonInput = inferRouterInputs<AppRouter>['history']['compareRevisions']
type ComparisonResult = inferRouterOutputs<AppRouter>['history']['compareRevisions']
type CommitInput = inferRouterInputs<AppRouter>['history']['commit']
type CommitResult = inferRouterOutputs<AppRouter>['history']['commit']
type FileDiffInput = inferRouterInputs<AppRouter>['history']['fileDiff']
type FileDiffResult = inferRouterOutputs<AppRouter>['history']['fileDiff']
type ChangedInput = inferRouterInputs<AppRouter>['history']['changed']
type ChangedResult = inferRouterOutputs<AppRouter>['history']['changed']

const { commitQuery, compareQuery, fileDiffQuery, changedQuery } = vi.hoisted(() => ({
  commitQuery: vi.fn<(input: CommitInput) => Promise<CommitResult>>(),
  compareQuery: vi.fn<(input: ComparisonInput) => Promise<ComparisonResult>>(),
  fileDiffQuery: vi.fn<(input: FileDiffInput) => Promise<FileDiffResult>>(),
  changedQuery: vi.fn<(input: ChangedInput) => Promise<ChangedResult>>(),
}))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    history: {
      commit: { query: commitQuery },
      compareRevisions: { query: compareQuery },
      fileDiff: { query: fileDiffQuery },
      changed: { query: changedQuery },
    },
  },
}))

const target: FileCommit = {
  sha: 'a'.repeat(40),
  subject: 'the old target',
  date: '2026-01-01T00:00:00Z',
  author: 'Ada',
  added: 1,
  removed: 0,
}
const history: FileHistory = {
  kind: 'ready',
  commits: Array.from({ length: 200 }, (_, index) => ({
    ...target,
    sha: `${index.toString(16).padStart(2, '0')}${'b'.repeat(38)}`,
    subject: `recent ${index}`,
  })),
}

function dialog(
  path = 'Team/Retro.app',
  open = true,
  sha = target.sha,
  commits: FileHistory = history,
) {
  return (
    <HistoryDialog
      path={path}
      history={commits}
      authors={[]}
      onRetry={vi.fn()}
      open={open}
      onOpenChange={vi.fn()}
      sha={sha}
    />
  )
}

let fixtureRoot: string | null = null

afterEach(async () => {
  if (fixtureRoot !== null) await rm(fixtureRoot, { recursive: true, force: true })
  fixtureRoot = null
})

beforeEach(() => {
  commitQuery.mockReset()
  commitQuery.mockResolvedValue(target)
  compareQuery.mockReset()
  fileDiffQuery.mockReset()
  fileDiffQuery.mockResolvedValue({ before: 'removed line', after: 'kept line\nadded line' })
  changedQuery.mockReset()
  changedQuery.mockResolvedValue(['Team/Retro.app/README.md'])
})

it('renders metadata returned by a real Git lookup through the history query seam', async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), 'holi-history-dialog-'))
  execFileSync('git', ['init', '-b', 'main'], { cwd: fixtureRoot })
  execFileSync('git', ['config', 'user.name', 'History Fixture'], { cwd: fixtureRoot })
  execFileSync('git', ['config', 'user.email', 'history@example.test'], { cwd: fixtureRoot })
  await writeFile(join(fixtureRoot, 'app.md'), 'real commit\n', 'utf8')
  execFileSync('git', ['add', 'app.md'], { cwd: fixtureRoot })
  execFileSync('git', ['commit', '-m', 'real lookup result'], { cwd: fixtureRoot })
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: fixtureRoot,
    encoding: 'utf8',
  }).trim()
  const repo = openRepo(fixtureRoot)
  commitQuery.mockImplementation(({ sha: requested }: { sha: string }) => repo.commit(requested))

  render(dialog('app.md', true, sha))
  expect(await screen.findByRole('heading', { name: 'real lookup result' })).toBeTruthy()
  expect(commitQuery).toHaveBeenCalledWith({ sha })
})

it('loads a named commit outside the recent list and retries a lookup error', async () => {
  let rejectFirst!: (error: Error) => void
  commitQuery.mockReturnValueOnce(
    new Promise<FileCommit>((_resolve, reject) => (rejectFirst = reject)),
  )
  const user = userEvent.setup()
  render(dialog())

  expect(screen.getByRole('status', { name: 'Loading the commit' })).toBeTruthy()
  rejectFirst(new Error('temporary lookup failure'))
  expect(await screen.findByText('temporary lookup failure')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: /retry/i }))
  expect(await screen.findByRole('heading', { name: target.subject })).toBeTruthy()
  expect(commitQuery).toHaveBeenCalledTimes(2)
  expect(commitQuery).toHaveBeenNthCalledWith(1, { sha: target.sha })
})

it('shows unavailable targets with a way back to all commits', async () => {
  commitQuery.mockResolvedValue(null)
  const user = userEvent.setup()
  render(dialog())

  expect(await screen.findByText('This commit is no longer available.')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: /all commits/i }))
  expect(screen.getByRole('heading', { name: 'Commits' })).toBeTruthy()
})

it('ignores a late lookup after the path changes', async () => {
  let resolveOld!: (commit: FileCommit) => void
  const oldRequest = new Promise<FileCommit>((resolve) => (resolveOld = resolve))
  commitQuery
    .mockReturnValueOnce(oldRequest)
    .mockResolvedValueOnce({ ...target, subject: 'new path' })
  const view = render(dialog('Team/Retro.app'))
  view.rerender(dialog('Other/Retro.app'))

  expect(await screen.findByRole('heading', { name: 'new path' })).toBeTruthy()
  resolveOld({ ...target, subject: 'stale path' })
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'stale path' })).toBeNull())
})

it('opens a history entry, preserves its ordinary controls, and compares from a selected revision', async () => {
  const revisions: FileCommit[] = [
    { ...target, sha: 'c'.repeat(40), subject: 'selected revision' },
    { ...target, sha: 'b'.repeat(40), subject: 'earlier revision' },
  ]
  const revisionHistory: FileHistory = { kind: 'ready', commits: revisions }
  compareQuery.mockResolvedValue({ kind: 'text', before: 'old content', after: 'new content' })
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/repo')
  const user = userEvent.setup()
  render(
    <Provider store={store}>
      <HistoryDialog
        path="notes/readme.md"
        history={revisionHistory}
        authors={[]}
        onRetry={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />
    </Provider>,
  )

  await user.click(screen.getByRole('button', { name: /selected revision/ }))
  expect(screen.getByRole('button', { name: 'Changes' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'File at this commit' })).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'File at this commit' }))
  expect(await screen.findByText('kept line')).toBeTruthy()
  expect(screen.getByText('added line')).toBeTruthy()
  expect(screen.queryByText('removed line')).toBeNull()
  expect(fileDiffQuery).toHaveBeenCalledWith({ path: 'notes/readme.md', sha: revisions[0]!.sha })
  await user.click(screen.getByRole('button', { name: 'Changes' }))
  expect(await screen.findByText('removed line')).toBeTruthy()
  expect(screen.getByText('added line')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Compare revisions' }))
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /earlier revision/ }))

  expect(await screen.findByText('new content')).toBeTruthy()
  expect(compareQuery).toHaveBeenCalledWith({
    remote: 'owner/repo',
    path: 'notes/readme.md',
    before: revisions[1]!.sha,
    after: revisions[0]!.sha,
  })
})

it('discards a pending comparison when its history dialog closes', async () => {
  const revisions: FileCommit[] = [
    { ...target, sha: 'c'.repeat(40), subject: 'selected revision' },
    { ...target, sha: 'b'.repeat(40), subject: 'earlier revision' },
  ]
  const revisionHistory: FileHistory = { kind: 'ready', commits: revisions }
  let resolveComparison!: (result: ComparisonResult) => void
  compareQuery.mockReturnValue(new Promise((resolve) => (resolveComparison = resolve)))
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/repo')
  const user = userEvent.setup()
  const view = render(
    <Provider store={store}>
      <HistoryDialog
        path="notes/readme.md"
        history={revisionHistory}
        authors={[]}
        onRetry={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: /selected revision/ }))
  await user.click(screen.getByRole('button', { name: 'Compare revisions' }))
  await user.click(screen.getByRole('combobox', { name: 'From revision' }))
  await user.click(await screen.findByRole('option', { name: /earlier revision/ }))

  view.rerender(
    <Provider store={store}>
      <HistoryDialog
        path="notes/readme.md"
        history={revisionHistory}
        authors={[]}
        onRetry={vi.fn()}
        open={false}
        onOpenChange={vi.fn()}
      />
    </Provider>,
  )
  await act(async () => {
    resolveComparison({ kind: 'text', before: 'late before', after: 'late response content' })
  })
  expect(screen.queryByText('late response content')).toBeNull()
  view.rerender(
    <Provider store={store}>
      <HistoryDialog
        path="notes/readme.md"
        history={revisionHistory}
        authors={[]}
        onRetry={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />
    </Provider>,
  )
  expect(screen.queryByText('late response content')).toBeNull()
})

it('keeps folder commits on the per-file folder presentation', async () => {
  const store = createStore()
  store.set(snapshotAtom, { ...store.get(snapshotAtom), dirs: ['Team/Retro.app'] })
  render(
    <Provider store={store}>
      <HistoryDialog
        path="Team/Retro.app"
        history={history}
        authors={[]}
        onRetry={vi.fn()}
        open
        onOpenChange={vi.fn()}
        sha={target.sha}
      />
    </Provider>,
  )
  expect(await screen.findByText('removed line')).toBeTruthy()
  expect(screen.getByText('added line')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Compare revisions' })).toBeNull()
  expect(fileDiffQuery).toHaveBeenCalledWith({
    path: 'Team/Retro.app/README.md',
    sha: target.sha,
  })
})

it('clears the selected target when closed and reopened', async () => {
  const view = render(dialog())
  expect(await screen.findByRole('heading', { name: target.subject })).toBeTruthy()
  view.rerender(dialog('Team/Retro.app', false))
  view.rerender(dialog('Team/Retro.app', true))
  await waitFor(() => expect(commitQuery).toHaveBeenCalledTimes(2))
  expect(await screen.findByRole('heading', { name: target.subject })).toBeTruthy()
})
