import { createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import {
  latestTurnsAtom,
  loadLatestTurnsAtom,
  loadTurnCountAtom,
  loadTurnDiffAtom,
  loadTurnFilesAtom,
  resetTurnReviewAtom,
  reviewTurnAtom,
  revertFileAtom,
  selectedTurnPathAtom,
  turnCountsAtom,
  turnDiffAtom,
  turnFilesAtom,
} from '../renderer/state/turns'
import { activeRemoteAtom } from '@/plugin-api'

const list = vi.fn()
const files = vi.fn()
const fileDiff = vi.fn()
const revert = vi.fn()

vi.mock('../renderer/agent-cap', () => ({
  agentCap: {
    turns: () => list(),
    turnFiles: (_remote: string, i: unknown) => files(i),
    turnDiff: (_remote: string, i: unknown) => fileDiff(i),
    revert: (remote: string, i: object) => revert({ remote, ...i }),
  },
}))

const flushed = vi.hoisted(() => vi.fn())
const saved = vi.hoisted(() => vi.fn())
vi.mock('@/lib/buffer-registry', async (importOriginal) => {
  const real = await importOriginal<Record<string, () => Promise<void>>>()
  return {
    ...real,
    flushAllBuffers: () => (flushed(), real.flushAllBuffers!()),
    saveAllBuffers: () => (saved(), real.saveAllBuffers!()),
  }
})

const TURN = { base: 'aaa', end: 'bbb', at: '2026-09-09T10:00:00Z', sessionId: 'sess-a' }
const REMOTE = 'git@github.com:syv-ai/vault.git'

beforeEach(() => {
  for (const fn of [list, files, fileDiff, revert, flushed, saved]) fn.mockReset()
  list.mockResolvedValue([TURN])
  files.mockResolvedValue([{ path: 'a.md', status: 'M', added: 2, removed: 1 }])
  fileDiff.mockResolvedValue({ before: 'old\n', after: 'new\n' })
  revert.mockResolvedValue({ ok: true })
})

function store() {
  const s = createStore()
  s.set(activeRemoteAtom, REMOTE)
  return s
}

test('takes the newest turn PER SESSION, which is the one each tab shows', async () => {
  const s = store()
  const older = { base: 'x', end: 'y', at: '2026-09-08T10:00:00Z', sessionId: 'sess-a' }
  const other = { base: 'p', end: 'q', at: '2026-09-08T11:00:00Z', sessionId: 'sess-b' }
  list.mockResolvedValue([TURN, other, older])
  await s.set(loadLatestTurnsAtom)
  expect(s.get(latestTurnsAtom)).toEqual({ 'sess-a': TURN, 'sess-b': other })
})

test('skips a record from before a vault could run two sessions', async () => {
  const s = store()
  list.mockResolvedValue([{ base: 'x', end: 'y', at: '2026-09-08T10:00:00Z' }])
  await s.set(loadLatestTurnsAtom)
  expect(s.get(latestTurnsAtom)).toEqual({})
})

test('groups split records from the same logical turn without including another turn', async () => {
  const s = store()
  const last = {
    base: 'incoming-base',
    end: 'settled',
    at: '2026-09-09T12:00:00Z',
    sessionId: 'sess-a',
    logicalTurnId: 'turn-a',
    incoming: { base: 'prior-end', end: 'incoming-base', at: '2026-09-09T11:00:00Z' },
  }
  const first = {
    base: 'start',
    end: 'prior-end',
    at: '2026-09-09T10:00:00Z',
    sessionId: 'sess-a',
    logicalTurnId: 'turn-a',
  }
  const unrelated = { ...TURN, logicalTurnId: 'turn-b' }
  list.mockResolvedValue([last, unrelated, first])
  await s.set(loadLatestTurnsAtom)
  expect(s.get(latestTurnsAtom)['sess-a']).toMatchObject({
    base: 'start',
    end: 'settled',
    parts: [first, last],
  })
})

test('a pull before the first edit does not absorb an independent legacy turn', async () => {
  const s = store()
  const incoming = { base: TURN.end, end: 'pulled', at: '2026-09-09T10:10:00Z' }
  const last = { ...TURN, base: incoming.end, end: 'done', incoming, at: '2026-09-09T10:12:00Z' }
  list.mockResolvedValue([last, TURN])
  await s.set(loadLatestTurnsAtom)
  expect(s.get(latestTurnsAtom)['sess-a']).toEqual(last)
  list.mockResolvedValue([last, { ...TURN, at: incoming.at }])
  await s.set(loadLatestTurnsAtom)
  expect(s.get(latestTurnsAtom)['sess-a']?.parts).toHaveLength(2)
})

test('switching reviews clears the previous files and selected change before loading', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  await s.set(loadTurnFilesAtom)
  await s.set(loadTurnDiffAtom, 'a.md')
  s.set(reviewTurnAtom, { ...TURN, end: 'new' })
  expect(s.get(turnFilesAtom)).toEqual([])
  expect(s.get(selectedTurnPathAtom)).toBeNull()
  expect(s.get(turnDiffAtom)).toBeNull()
})

test('looks past a turn that changed nothing to the last one that did', async () => {
  const s = store()
  list.mockResolvedValue([
    { base: 'z', end: 'z', at: '2026-09-09T11:00:00Z', sessionId: 'sess-a' },
    TURN,
  ])
  await s.set(loadLatestTurnsAtom)
  expect(s.get(latestTurnsAtom)).toEqual({ 'sess-a': TURN })
})

test('leaves the map empty for a vault that has never run a turn', async () => {
  const s = store()
  list.mockResolvedValue([])
  await s.set(loadLatestTurnsAtom)
  expect(s.get(latestTurnsAtom)).toEqual({})
})

test('counts a turn’s files once per range, however often it is asked', async () => {
  const s = store()
  await s.set(loadTurnCountAtom, TURN)
  await s.set(loadTurnCountAtom, TURN)
  expect(files).toHaveBeenCalledTimes(1)
  expect(s.get(turnCountsAtom)).toEqual({ 'aaa..bbb': 1 })
})

test('lists what the turn changed', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  await s.set(loadTurnFilesAtom)
  expect(files).toHaveBeenCalledWith({ base: 'aaa', end: 'bbb' })
  expect(s.get(turnFilesAtom)).toHaveLength(1)
})

test('loads each split range separately while preserving repeated paths as separate edits', async () => {
  const s = store()
  const first = { base: 'start', end: 'incoming', at: '2026-09-09T09:00:00Z' }
  const last = { base: 'incoming', end: 'settled', at: '2026-09-09T11:00:00Z' }
  const turn = { ...TURN, base: 'start', end: 'settled', parts: [first, last] }
  files.mockImplementation(async ({ base }: { base: string }) => [
    { path: 'a.md', status: 'M', added: base === 'start' ? 1 : 2, removed: 0 },
  ])
  s.set(reviewTurnAtom, turn)
  await s.set(loadTurnFilesAtom)
  expect(files).toHaveBeenCalledWith({ base: 'start', end: 'incoming' })
  expect(files).toHaveBeenCalledWith({ base: 'incoming', end: 'settled' })
  expect(s.get(turnFilesAtom)).toMatchObject([
    { path: 'a.md', added: 1, part: 1 },
    { path: 'a.md', added: 2, part: 2 },
  ])
})

test('asks nothing when there is no turn to ask about', async () => {
  const s = store()
  await s.set(loadTurnFilesAtom)
  expect(files).not.toHaveBeenCalled()
  expect(s.get(turnFilesAtom)).toEqual([])
})

test('consumes a turn-file resource failure and reports it without an unhandled rejection', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  files.mockRejectedValueOnce(new Error('historical read exceeded its time limit'))
  await expect(s.set(loadTurnFilesAtom)).resolves.toBeUndefined()
  expect(s.get(turnFilesAtom)).toEqual([])
})

test('consumes a diff resource failure and leaves the loading state', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  fileDiff.mockRejectedValueOnce(new Error('historical read exceeded its output limit'))
  await expect(s.set(loadTurnDiffAtom, 'a.md')).resolves.toBeUndefined()
  expect(s.get(selectedTurnPathAtom)).toBeNull()
  expect(s.get(turnDiffAtom)).toBeNull()
})

test('an unreachable range is an empty file list, not a throw', async () => {
  const s = store()
  files.mockResolvedValue([])
  s.set(reviewTurnAtom, TURN)
  await s.set(loadTurnFilesAtom)
  expect(s.get(turnFilesAtom)).toEqual([])
})

test('loads the diff for the file that was picked', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  await s.set(loadTurnDiffAtom, 'a.md')
  expect(fileDiff).toHaveBeenCalledWith({ base: 'aaa', end: 'bbb', path: 'a.md' })
  expect(s.get(selectedTurnPathAtom)).toBe('a.md')
  expect(s.get(turnDiffAtom)).toEqual({ before: 'old\n', after: 'new\n' })
})

test('does not stamp one file’s diff over another’s', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  let releaseSlow: (v: unknown) => void = () => {}
  fileDiff.mockImplementationOnce(() => new Promise((r) => (releaseSlow = r)))
  const slow = s.set(loadTurnDiffAtom, 'slow.md')
  fileDiff.mockResolvedValue({ before: '', after: 'fast\n' })
  await s.set(loadTurnDiffAtom, 'fast.md')
  releaseSlow({ before: '', after: 'slow\n' })
  await slow
  expect(s.get(selectedTurnPathAtom)).toBe('fast.md')
  expect(s.get(turnDiffAtom)).toEqual({ before: '', after: 'fast\n' })
})

test('reverting writes the resolved text and re-asks what is left', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  await s.set(loadTurnFilesAtom)
  files.mockClear()
  await s.set(revertFileAtom, { path: 'a.md', text: 'mine\n', base: 'agent\n' })
  expect(revert).toHaveBeenCalledWith({
    remote: REMOTE,
    path: 'a.md',
    text: 'mine\n',
    base: 'agent\n',
  })
  expect(files).toHaveBeenCalled()
})

test('reverting does nothing without a vault', async () => {
  const s = createStore()
  await s.set(revertFileAtom, { path: 'a.md', text: 'mine\n', base: 'agent\n' })
  expect(revert).not.toHaveBeenCalled()
})

test('a reset clears the last turn off the screen', async () => {
  const s = store()
  s.set(reviewTurnAtom, TURN)
  await s.set(loadTurnFilesAtom)
  await s.set(loadTurnDiffAtom, 'a.md')
  await s.set(loadLatestTurnsAtom)
  await s.set(loadTurnCountAtom, TURN)
  s.set(resetTurnReviewAtom)
  expect(s.get(reviewTurnAtom)).toBeNull()
  expect(s.get(latestTurnsAtom)).toEqual({})
  expect(s.get(turnCountsAtom)).toEqual({})
  expect(s.get(turnFilesAtom)).toEqual([])
  expect(s.get(selectedTurnPathAtom)).toBeNull()
  expect(s.get(turnDiffAtom)).toBeNull()
})

test('does not flush the open buffer before reverting', async () => {
  await store().set(revertFileAtom, { path: 'a.md', text: 'mine\n', base: 'agent\n' })
  expect(revert).toHaveBeenCalled()
  expect(flushed).not.toHaveBeenCalled()
  expect(saved).not.toHaveBeenCalled()
})
