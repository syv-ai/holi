import { render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { TurnReview } from '../renderer/turn-review'
import {
  reviewTurnAtom,
  turnFilesAtom,
  turnReviewOpenAtom,
  type Turn,
  type TurnFile,
} from '../renderer/state/turns'
import { activeRemoteAtom } from '@/plugin-api'

const files = vi.fn()
const fileDiff = vi.fn()
const revert = vi.fn()
const list = vi.fn()

vi.mock('../renderer/agent-cap', () => ({
  agentCap: {
    turns: () => list(),
    turnFiles: (_remote: string, i: unknown) => files(i),
    turnDiff: (_remote: string, i: unknown) => fileDiff(i),
    revert: (remote: string, i: object) => revert({ remote, ...i }),
  },
}))

const TURN: Turn = { base: 'aaa', end: 'bbb', at: '2026-09-09T10:00:00Z' }
const TWO: TurnFile[] = [
  { path: 'notes/plan.md', status: 'M', added: 4, removed: 2 },
  { path: 'notes/new.md', status: 'A', added: 9, removed: 0 },
]

beforeEach(() => {
  for (const fn of [files, fileDiff, revert, list]) fn.mockReset()
  list.mockResolvedValue([TURN])
  files.mockResolvedValue(TWO)
  fileDiff.mockResolvedValue({ before: 'one\ntwo\n', after: 'one\nCHANGED\n' })
  revert.mockResolvedValue({ ok: true })
})

function setup(over: { turn?: Turn | null; files?: TurnFile[] } = {}) {
  const store = createStore()
  store.set(activeRemoteAtom, 'git@github.com:syv-ai/vault.git')
  store.set(turnReviewOpenAtom, true)
  store.set(reviewTurnAtom, over.turn === undefined ? TURN : over.turn)
  store.set(turnFilesAtom, over.files ?? TWO)
  return {
    store,
    ...render(
      <Provider store={store}>
        <TurnReview />
      </Provider>,
    ),
  }
}

test('offers whole-file restore instead of text hunks for a picture', async () => {
  files.mockResolvedValue([{ path: 'cover.png', status: 'M', added: 0, removed: 0 }])
  fileDiff.mockResolvedValue({ binary: true, before: 'iVBORw==', after: '/wA=' })
  setup()
  await userEvent.click(await screen.findByRole('button', { name: /cover.png/ }))
  const restore = await screen.findByRole('button', { name: 'Restore previous file' })
  expect(document.querySelector('.cm-content')).toBeNull()
  await userEvent.click(restore)
  await waitFor(() =>
    expect(revert).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'cover.png',
        binary: true,
        restore: 'iVBORw==',
        base: '/wA=',
      }),
    ),
  )
})

test('does not offer to remove a renamed picture', async () => {
  files.mockResolvedValue([{ path: 'moved.png', status: 'R100', added: 0, removed: 0 }])
  fileDiff.mockResolvedValue({ binary: true, before: null, after: 'iVBORw==' })
  setup()
  await userEvent.click(await screen.findByRole('button', { name: /moved.png/ }))
  expect(await screen.findByText(/renamed file/i)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remove added file' })).toBeNull()
})

test('lists each file the turn changed, with its counts', async () => {
  setup()
  const plan = await screen.findByRole('button', { name: /notes\/plan\.md/ })
  expect(plan.closest('[data-drawer="turn-review"]')).toHaveAttribute('data-glass-ground', '')
  expect(within(plan).getByText('+4')).toBeInTheDocument()
  expect(within(plan).getByText('−2')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /notes\/new\.md/ })).toBeInTheDocument()
})

test('renders nothing when there is no turn to review', () => {
  const { container } = setup({ turn: null })
  expect(container).toBeEmptyDOMElement()
})

test('says a turn’s history is gone rather than that it changed nothing', async () => {
  files.mockResolvedValue([])
  setup({ files: [] })
  expect(await screen.findByText(/history is gone/i)).toBeInTheDocument()
})

test('picking a file shows what the turn did to it', async () => {
  setup()
  await userEvent.click(await screen.findByRole('button', { name: /notes\/plan\.md/ }))
  await waitFor(() =>
    expect(fileDiff).toHaveBeenCalledWith({ base: 'aaa', end: 'bbb', path: 'notes/plan.md' }),
  )
  await waitFor(() => expect(document.querySelector('.cm-content')).not.toBeNull())
})

test('a resolution is not written until the reviewer says so', async () => {
  setup()
  await userEvent.click(await screen.findByRole('button', { name: /notes\/plan\.md/ }))
  await waitFor(() => expect(document.querySelector('.cm-content')).not.toBeNull())

  const reject = document.querySelector<HTMLButtonElement>('button[name="reject"]')
  expect(reject, 'the diff offered no reject control').not.toBeNull()
  reject!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  expect(revert).not.toHaveBeenCalled()

  const keep = await screen.findByRole('button', { name: /keep this resolution/i })
  await userEvent.click(keep)
  await waitFor(() => expect(revert).toHaveBeenCalled())
  expect(revert.mock.calls[0]![0]).toMatchObject({ path: 'notes/plan.md', text: 'one\ntwo\n' })
})

test('labels and selects repeated paths by sync part', async () => {
  const split: Turn = {
    ...TURN,
    base: 'start',
    end: 'settled',
    parts: [
      { ...TURN, base: 'start', end: 'incoming' },
      { ...TURN, base: 'incoming', end: 'settled' },
    ],
  }
  const repeated = [
    { path: 'notes/plan.md', status: 'M', added: 2, removed: 1, part: 1 },
    { path: 'notes/plan.md', status: 'M', added: 3, removed: 0, part: 2 },
  ]
  files.mockImplementation(async ({ base }: { base: string }) => [
    repeated[base === 'start' ? 0 : 1],
  ])
  setup({ turn: split, files: repeated })
  await userEvent.click(await screen.findByRole('button', { name: /notes\/plan\.md, part 2/ }))
  await waitFor(() =>
    expect(fileDiff).toHaveBeenCalledWith({
      base: 'incoming',
      end: 'settled',
      path: 'notes/plan.md',
    }),
  )
  expect(screen.getByRole('button', { name: /notes\/plan\.md, part 1/ })).toBeInTheDocument()
})

test('the control is dead until something has actually been resolved', async () => {
  setup()
  await userEvent.click(await screen.findByRole('button', { name: /notes\/plan\.md/ }))
  await waitFor(() => expect(document.querySelector('.cm-content')).not.toBeNull())
  expect(await screen.findByRole('button', { name: /keep this resolution/i })).toBeDisabled()
})
