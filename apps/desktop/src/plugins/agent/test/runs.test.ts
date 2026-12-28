import { createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import {
  runFilesAtom,
  loadRunChangesAtom,
  revertRunAtom,
  reviewRunAtom,
} from '../renderer/state/runs'
import { reviewTurnAtom } from '../renderer/state/turns'

const turns = vi.fn()
const files = vi.fn()
const diff = vi.fn()
const revert = vi.fn()
vi.mock('../renderer/agent-cap', () => ({
  agentCap: {
    turns: (...args: unknown[]) => turns(...args),
    turnFiles: (...args: unknown[]) => files(...args),
    turnDiff: (...args: unknown[]) => diff(...args),
    revert: (...args: unknown[]) => revert(...args),
  },
}))

const remote = 'git@github.com:syv-ai/runs.git'

beforeEach(() => {
  turns.mockReset()
  files.mockReset()
  diff.mockReset()
  revert.mockReset()
  turns.mockResolvedValue([
    { base: 'a'.repeat(40), end: 'b'.repeat(40), at: '2026-01-01T00:00:00Z', sessionId: 'job' },
  ])
  files.mockRejectedValue(new Error('historical read exceeded its time limit'))
})

test('takes back a binary addition only against the exact bytes created', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  files.mockResolvedValue([{ path: 'new.png', status: 'A', added: 0, removed: 0 }])
  diff.mockResolvedValue({ binary: true, before: null, after: 'iVBORw==' })
  await store.set(loadRunChangesAtom, ['job'])
  await expect(store.set(revertRunAtom, 'job')).resolves.toEqual({ ok: true })
  expect(revert).toHaveBeenCalledWith(remote, {
    path: 'new.png',
    binary: true,
    base: 'iVBORw==',
    restore: null,
  })
})

test('undoes a text placeholder replaced by a picture in one retryable step', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  turns.mockResolvedValue([
    { base: 'c', end: 'd', sessionId: 'job' },
    { base: 'a', end: 'b', sessionId: 'job' },
  ])
  files.mockImplementation(async (_remote, { base }) => [
    { path: 'cover.png', status: base === 'a' ? 'A' : 'M', added: 0, removed: 0 },
  ])
  diff
    .mockResolvedValueOnce({ binary: true, before: 'w6k=', after: 'iVBORw==' })
    .mockResolvedValueOnce({ before: '', after: 'é' })
  await store.set(loadRunChangesAtom, ['job'])
  await expect(store.set(revertRunAtom, 'job')).resolves.toEqual({ ok: true })
  expect(revert.mock.calls.map(([, change]) => change)).toEqual([
    { path: 'cover.png', binary: true, base: 'iVBORw==', restore: null },
  ])
})

test('refuses a renamed binary before removing any files', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  files.mockResolvedValue([
    { path: 'added.png', status: 'A' },
    { path: 'moved.png', status: 'R100' },
  ])
  diff.mockResolvedValue({ binary: true, before: null, after: 'iVBORw==' })
  await store.set(loadRunChangesAtom, ['job'])
  await expect(store.set(revertRunAtom, 'job')).resolves.toMatchObject({ ok: false })
  expect(revert).not.toHaveBeenCalled()
})

test('consumes the run file failure and settles the run file state', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  await expect(store.set(loadRunChangesAtom, ['job'])).resolves.toBeUndefined()
  expect(store.get(runFilesAtom)).toEqual({ job: [] })
})

test('does not apply an in-flight result after the vault changes', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  let release!: (value: never[]) => void
  files.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
  const pending = store.set(loadRunChangesAtom, ['job'])
  await Promise.resolve()
  store.set(activeRemoteAtom, 'git@github.com:syv-ai/other.git')
  release([])
  await pending
  expect(store.get(runFilesAtom)).toEqual({})
})

test('takes back each turn of a run and leaves what came in between them', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  turns.mockResolvedValue([
    { base: 'c', end: 'd', at: '2026-01-01T00:02:00Z', sessionId: 'job' },
    { base: 'a', end: 'b', at: '2026-01-01T00:00:00Z', sessionId: 'job' },
  ])
  const changed: Record<string, { path: string; status: string }[]> = {
    'a..b': [{ path: 'first.md', status: 'M' }],
    'c..d': [{ path: 'second.md', status: 'A' }],
    'a..d': [
      { path: 'first.md', status: 'M' },
      { path: 'colleague.md', status: 'A' },
      { path: 'second.md', status: 'A' },
    ],
  }
  files.mockImplementation(async (_remote, { base, end }) =>
    changed[`${base}..${end}`]!.map((file) => ({ ...file, added: 1, removed: 0 })),
  )
  diff.mockResolvedValue({ before: 'old', after: 'new' })
  await store.set(loadRunChangesAtom, ['job'])
  expect(store.get(runFilesAtom)['job']!.map((file) => file.path)).toEqual([
    'first.md',
    'second.md',
  ])
  store.set(reviewRunAtom, 'job')
  expect(store.get(reviewTurnAtom)).toMatchObject({ base: 'c', end: 'd' })
  await expect(store.set(revertRunAtom, 'job')).resolves.toEqual({ ok: true })
  expect(revert.mock.calls.map(([, change]) => change)).toEqual([
    { path: 'second.md', delete: true, base: 'new' },
    { path: 'first.md', text: 'old', base: 'new' },
  ])
})

test('takes back a file in one step when nothing came in between its parts', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  turns.mockResolvedValue([
    { base: 'c', end: 'd', at: '2026-01-01T00:02:00Z', sessionId: 'job' },
    { base: 'a', end: 'b', at: '2026-01-01T00:00:00Z', sessionId: 'job' },
  ])
  const text: Record<string, Record<string, string>> = {
    'made.md': { b: '1', c: '1', d: '2' },
    'edited.md': { a: '0', b: '1', c: '1', d: '2' },
    'shared.md': { a: '0', b: '1', c: 'theirs', d: '2' },
  }
  files.mockImplementation(async (_remote, { base }) =>
    Object.keys(text).map((path) => ({
      path,
      status: text[path]![base] === undefined ? 'A' : 'M',
      added: 1,
      removed: 1,
    })),
  )
  diff.mockImplementation(async (_remote, { base, end, path }) => ({
    before: text[path]![base] ?? '',
    after: text[path]![end],
  }))
  await store.set(loadRunChangesAtom, ['job'])
  await expect(store.set(revertRunAtom, 'job')).resolves.toEqual({ ok: true })
  expect(revert.mock.calls.map(([, change]) => change)).toEqual([
    { path: 'made.md', delete: true, base: '2' },
    { path: 'edited.md', text: '0', base: '2' },
    { path: 'shared.md', text: 'theirs', base: '2' },
    { path: 'shared.md', text: '0', base: '1' },
  ])
})

test('reviews turns with nothing between them as one range', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  turns.mockResolvedValue([
    { base: 'b', end: 'c', at: '2026-01-01T00:02:00Z', sessionId: 'job' },
    { base: 'a', end: 'b', at: '2026-01-01T00:00:00Z', sessionId: 'job', overlapped: true },
  ])
  files.mockResolvedValue([])
  await store.set(loadRunChangesAtom, ['job'])
  store.set(reviewRunAtom, 'job')
  expect(store.get(reviewTurnAtom)).toMatchObject({ base: 'a', end: 'c', overlapped: true })
})
