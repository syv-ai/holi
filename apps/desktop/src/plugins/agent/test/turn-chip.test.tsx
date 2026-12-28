import { act, render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { TurnChip } from '../renderer/turn-chip'
import { agentSessionsAtom, type AgentSession } from '../renderer/state/sessions'
import { activeRemoteAtom } from '@/plugin-api'
import {
  latestTurnsAtom,
  reviewTurnAtom,
  turnCountsAtom,
  turnReviewOpenAtom,
  type Turn,
} from '../renderer/state/turns'

const list = vi.fn()
const files = vi.fn()

vi.mock('../renderer/agent-cap', () => ({
  agentCap: {
    turns: () => list(),
    turnFiles: (_remote: string, i: unknown) => files(i),
    turnDiff: () => Promise.resolve({ before: '', after: '' }),
    revert: () => Promise.resolve({ ok: true }),
  },
}))

const TURN: Turn = { base: 'aaa', end: 'bbb', at: '2026-09-09T10:00:00Z', sessionId: 'sess-a' }
const OTHER: Turn = { base: 'ccc', end: 'ddd', at: '2026-09-09T11:00:00Z', sessionId: 'sess-b' }
const file = (path: string) => ({ path, status: 'M', added: 1, removed: 0 })

const session = (id: string, state: 'working' | 'idle' = 'idle'): AgentSession => ({
  provider: 'claude',
  id,
  name: 'New session',
  state,
})

beforeEach(() => {
  list.mockReset()
  files.mockReset()
  list.mockResolvedValue([TURN])
  files.mockResolvedValue([file('a.md'), file('b.md')])
})

function setup(
  seed: {
    sessionId?: string
    turns?: Record<string, Turn>
    counts?: Record<string, number>
    sessions?: AgentSession[]
  } = {},
) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  store.set(agentSessionsAtom, seed.sessions ?? [session('sess-a')])
  store.set(latestTurnsAtom, seed.turns ?? { 'sess-a': TURN })
  store.set(turnCountsAtom, seed.counts ?? { 'aaa..bbb': 2 })
  return {
    store,
    ...render(
      <Provider store={store}>
        <TurnChip sessionId={seed.sessionId ?? 'sess-a'} />
      </Provider>,
    ),
  }
}

test('says how many files the turn changed', async () => {
  setup()
  expect(await screen.findByRole('button', { name: /Claude changed 2 files/ })).toBeInTheDocument()
})

test('counts one file as a file', async () => {
  setup({ counts: { 'aaa..bbb': 1 } })
  expect(await screen.findByRole('button', { name: /Claude changed 1 file/ })).toBeInTheDocument()
})

test('shows its OWN session’s turn, not the newest in the vault', async () => {
  setup({
    sessionId: 'sess-b',
    sessions: [session('sess-a'), session('sess-b')],
    turns: { 'sess-a': TURN, 'sess-b': OTHER },
    counts: { 'aaa..bbb': 2, 'ccc..ddd': 5 },
  })
  expect(await screen.findByRole('button', { name: /Claude changed 5 files/ })).toBeInTheDocument()
})

test('says when the turn overlapped another session', async () => {
  setup({
    turns: { 'sess-a': { ...TURN, overlapped: true } },
  })
  expect(await screen.findByText(/overlapped another session/)).toBeInTheDocument()
})

test('an old record without the field does not claim an overlap', async () => {
  setup()
  await screen.findByRole('button', { name: /Claude changed/ })
  expect(screen.queryByText(/overlapped/)).not.toBeInTheDocument()
})

test('shows nothing when this session has recorded no turn', () => {
  const { container } = setup({ turns: {} })
  expect(container).toBeEmptyDOMElement()
})

test('shows nothing for a turn with no reachable files', () => {
  const { container } = setup({ counts: { 'aaa..bbb': 0 } })
  expect(container).toBeEmptyDOMElement()
})

test('opens the review on ITS turn', async () => {
  list.mockResolvedValue([OTHER, TURN])
  const { store } = setup({
    sessionId: 'sess-b',
    sessions: [session('sess-a'), session('sess-b')],
    turns: { 'sess-a': TURN, 'sess-b': OTHER },
    counts: { 'aaa..bbb': 2, 'ccc..ddd': 5 },
  })
  await userEvent.click(await screen.findByRole('button', { name: /Claude changed/ }))

  expect(store.get(reviewTurnAtom)).toEqual(OTHER)
  expect(store.get(turnReviewOpenAtom)).toBe(true)
})

test('opens the settled turn even when the chip was last updated during a wait', async () => {
  const { store } = setup()
  const last = { ...OTHER, sessionId: 'sess-a', logicalTurnId: 'split' }
  list.mockResolvedValue([last, { ...TURN, logicalTurnId: 'split' }])
  await userEvent.click(await screen.findByRole('button', { name: /Claude changed/ }))
  await waitFor(() => expect(store.get(reviewTurnAtom)?.parts).toHaveLength(2))
  expect(await screen.findByText('Claude changed 2 files')).toBeInTheDocument()
})

test('re-asks for the records when its own session’s turn ends', async () => {
  const { store } = setup()
  await screen.findByRole('button', { name: /Claude changed/ })
  expect(list).not.toHaveBeenCalled()

  await act(async () => {
    store.set(agentSessionsAtom, [session('sess-a', 'working')])
  })
  expect(list).not.toHaveBeenCalled()

  await act(async () => {
    store.set(agentSessionsAtom, [session('sess-a', 'idle')])
  })
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
})

test('ignores another session’s turn ending', async () => {
  const { store } = setup({
    sessions: [session('sess-a'), session('sess-b', 'working')],
  })
  await screen.findByRole('button', { name: /Claude changed/ })
  list.mockClear()

  await act(async () => {
    store.set(agentSessionsAtom, [session('sess-a'), session('sess-b', 'idle')])
  })
  expect(list).not.toHaveBeenCalled()
})

test('asks for a record on mount when it has none', async () => {
  setup({ turns: {} })
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
})
