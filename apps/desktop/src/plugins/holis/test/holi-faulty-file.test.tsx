import { act, render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore, useAtomValue } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom, appModeAtom, openTabDescriptorsAtom } from '@/plugin-api'
import { HoliSettingsDialog } from '../renderer/holi-settings-dialog'
import { General } from '../renderer/holi-settings-general'
import { Memory } from '../renderer/holi-settings-memory'
import { Soul } from '../renderer/holi-settings-soul'
import { HoliView } from '../renderer/holi-view'
import { holiEvents, holisAtom, holiSettingsAtom, type HoliSummary } from '../renderer/state'

const cap = vi.hoisted(() => ({
  list: vi.fn(),
  dreamState: async () => ({ enabled: false, blocked: false, proposal: null }),
  files: vi.fn(),
  update: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../renderer/holis-cap', () => ({ holiCap: cap }))

const REMOTE = 'o/vault'
const READ: HoliSummary = {
  id: 'proposal',
  path: '.holi/holis/proposal/holi.yaml',
  revision: 'revision-a',
  dir: '.holi/holis/proposal',
  local: false,
  folder: true,
  name: 'Proposal',
  status: 'new',
  provider: 'claude',
  accepts: ['kunder/**'],
  allow: ['Read'],
  soul: '',
  unknownKeys: [],
  fingerprint: 'f',
  runs: [],
}
const UNREAD: HoliSummary = {
  id: READ.id,
  path: READ.path,
  dir: READ.dir,
  local: false,
  folder: true,
  name: READ.id,
  status: 'invalid',
  provider: 'claude',
  error: 'it is not YAML',
  unread: { path: READ.path, fix: 'text' },
  runs: [],
}
const FILES = { soul: 'Be brief.', soulHash: 's', memory: '', memoryHash: 'm', topics: [] }

beforeEach(() => {
  vi.clearAllMocks()
  cap.files.mockResolvedValue(FILES)
})

function Shown({ page: Page }: { page: typeof Soul }): React.JSX.Element | null {
  const holi = useAtomValue(holisAtom)[0]
  return holi === undefined ? null : <Page holi={holi} onError={() => {}} />
}

function open(first: HoliSummary, page: typeof Soul = General) {
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  store.set(holisAtom, [first])
  render(
    <Provider store={store}>
      <Shown page={page} />
    </Provider>,
  )
  const readAgain = async (holi: HoliSummary) => {
    cap.list.mockResolvedValue(structuredClone([holi]))
    await act(async () => {
      holiEvents['holis']!({ remote: REMOTE, payload: null }, store)
    })
  }
  return { store, readAgain }
}

const field = (name: string) => screen.getByRole('textbox', { name })
const opened = (store: ReturnType<typeof createStore>) => store.get(openTabDescriptorsAtom(REMOTE))

test('a Holi whose file cannot be read shows the reason in place of its settings, and can be removed', async () => {
  const user = userEvent.setup()
  const { store } = open(UNREAD)

  const notice = screen.getByRole('alert')
  expect(notice).toHaveTextContent('it is not YAML')
  expect(notice).toHaveTextContent(READ.path)
  expect(screen.queryAllByRole('textbox')).toEqual([])
  expect(screen.queryAllByRole('combobox')).toEqual([])

  await user.click(screen.getByRole('button', { name: 'Remove…' }))
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  expect(cap.remove).toHaveBeenCalledWith(REMOTE, { holi: READ.path, link: false })

  await user.click(within(notice).getByRole('button', { name: 'Open file' }))
  expect(store.get(appModeAtom)).toBe('documents')
  expect(opened(store)).toEqual([expect.objectContaining({ path: READ.path })])
})

test('a fault in the file itself offers no text to correct', () => {
  open({ ...UNREAD, unread: { path: READ.path, fix: 'file' } })
  expect(within(screen.getByRole('alert')).queryAllByRole('button')).toEqual([])
  expect(screen.getByRole('button', { name: 'Check again' })).toBeVisible()
})

test("a Holi's page opens the file at fault, not always its definition", async () => {
  const user = userEvent.setup()
  const soul = `${READ.dir}/SOUL.md`
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  store.set(holisAtom, [{ ...UNREAD, unread: { path: soul, fix: 'text' } }])
  render(
    <Provider store={store}>
      <HoliView id={READ.id} />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: 'Open file' }))
  expect(opened(store)).toEqual([expect.objectContaining({ path: soul })])
})

test.each([
  ['Name', 'Proposal', { name: 'Proposal X' }],
  ['Permissions', 'Read', { allow: ['Read X'] }],
  ['Documents it takes', 'kunder/**', { accepts: ['kunder/** X'] }],
])('%s keeps what is typed when the list is read again', async (label, stored, edits) => {
  const user = userEvent.setup()
  const { readAgain } = open(READ)
  await user.type(field(label), ' X')

  await readAgain(READ)
  expect(field(label)).toHaveValue(`${stored} X`)
  await readAgain({
    ...READ,
    revision: 'newer',
    name: 'Other',
    allow: ['Glob'],
    accepts: ['tilbud/**'],
  })
  if (label !== 'Name') expect(field('Name')).toHaveValue('Other')
  expect(field(label)).toHaveValue(`${stored} X`)
  expect(cap.update).not.toHaveBeenCalled()

  cap.update.mockRejectedValue(new Error('Changed on disk'))
  await user.tab()
  expect(cap.update).toHaveBeenCalledExactlyOnceWith(REMOTE, {
    holi: READ.path,
    revision: 'revision-a',
    edits,
  })
  expect(screen.getByRole('alert')).toHaveTextContent('Changed on disk')
  expect(field(label)).toHaveValue(`${stored} X`)
})

test('a failed blur save leaves the draft visible when closing settings', async () => {
  const user = userEvent.setup()
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  store.set(holisAtom, [READ])
  store.set(holiSettingsAtom, { remote: REMOTE, path: READ.path, section: 'general' })
  let refuse!: (error: Error) => void
  cap.update.mockReturnValueOnce(
    new Promise((_, reject) => {
      refuse = reject
    }),
  )
  render(
    <Provider store={store}>
      <HoliSettingsDialog />
    </Provider>,
  )
  await user.type(field('Name'), ' X')
  await user.click(screen.getByRole('button', { name: 'Close' }))
  await act(async () => refuse(new Error('Changed on disk')))
  expect(screen.getByText('Changed on disk')).toBeVisible()
  expect(field('Name')).toHaveValue('Proposal X')
  await user.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('edits made during a save follow the revision it writes', async () => {
  const user = userEvent.setup()
  open(READ)
  let finish!: (saved: HoliSummary) => void
  cap.update
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    .mockResolvedValue({ ...READ, revision: 'third', name: 'Proposal X', allow: ['Read Y'] })
  await user.type(field('Name'), ' X')
  await user.type(field('Permissions'), ' Y')
  await user.tab()
  await act(async () => finish({ ...READ, revision: 'second', name: 'Proposal X' }))
  expect(cap.update).toHaveBeenLastCalledWith(REMOTE, {
    holi: READ.path,
    revision: 'second',
    edits: { allow: ['Read Y'] },
  })
})

test('a second edit uses the revision saved by the first before the list refreshes', async () => {
  const user = userEvent.setup()
  open(READ)
  cap.update.mockResolvedValue({ ...READ, name: 'Proposal X', revision: 'revision-b' })
  await user.type(field('Name'), ' X')
  await user.tab()
  await user.type(field('Name'), ' Y')
  await user.tab()
  expect(cap.update).toHaveBeenLastCalledWith(REMOTE, {
    holi: READ.path,
    revision: 'revision-b',
    edits: { name: 'Proposal X Y' },
  })
})

test('a field nobody typed in follows the file', async () => {
  const { readAgain } = open(READ)
  await readAgain({ ...READ, allow: ['Glob'] })
  expect(field('Permissions')).toHaveValue('Glob')
})

test('typed permissions stay when the file stops reading, and say why they were not saved', async () => {
  const user = userEvent.setup()
  const { readAgain } = open(READ)
  await user.type(field('Permissions'), '{Enter}Glob')

  await readAgain(UNREAD)
  expect(field('Permissions')).toHaveValue('Read\nGlob')
  expect(screen.getByRole('alert')).toHaveTextContent('it is not YAML')

  cap.update.mockRejectedValue(new Error('refused by main'))
  await user.tab()
  expect(screen.getByRole('alert')).toHaveTextContent('refused by main')
  expect(field('Permissions')).toHaveValue('Read\nGlob')

  await user.clear(field('Permissions'))
  await user.type(field('Permissions'), 'Read')
  await user.tab()
  expect(screen.queryAllByRole('textbox')).toEqual([])

  await readAgain(READ)
  expect(field('Permissions')).toHaveValue('Read')
  expect(screen.queryAllByRole('alert')).toEqual([])
})

test('a typed soul stays when its file cannot be read again', async () => {
  const user = userEvent.setup()
  const { readAgain } = open(READ, Soul)
  await user.type(await screen.findByRole('textbox', { name: 'Soul' }), ' Always.')

  cap.files.mockRejectedValue(new Error('too large'))
  await readAgain(READ)
  expect(field('Soul')).toHaveValue('Be brief. Always.')
  expect(screen.getByRole('alert')).toBeVisible()
})

test('a soul refusal allows repair without closing the settings editors', async () => {
  const user = userEvent.setup()
  cap.files.mockResolvedValue({
    ...FILES,
    soul: '',
    soulHash: '',
    soulIssue: {
      path: `${READ.dir}/SOUL.md`,
      message: 'SOUL.md is too large.',
      kind: 'too-large',
    },
  })
  open(READ, Soul)
  expect(await screen.findByRole('alert')).toHaveTextContent('SOUL.md is too large.')
  expect(screen.queryByRole('button', { name: 'Open file' })).not.toBeInTheDocument()
  cap.files.mockResolvedValue(FILES)
  await user.click(screen.getByRole('button', { name: 'Check again' }))
  expect(await screen.findByRole('textbox', { name: 'Soul' })).toHaveValue(FILES.soul)
})

test('a clean soul reloads the repaired file after a refusal', async () => {
  const { readAgain } = open(READ, Soul)
  await screen.findByRole('textbox', { name: 'Soul' })
  cap.files.mockResolvedValue({
    ...FILES,
    soul: '',
    soulHash: '',
    soulIssue: {
      kind: 'unreadable',
      path: READ.dir + '/SOUL.md',
      message: 'Could not read SOUL.md.',
    },
  })
  await readAgain(READ)
  expect(await screen.findByRole('alert')).toBeVisible()
  cap.files.mockResolvedValue({ ...FILES, soul: 'Repaired.', soulHash: 'fixed' })
  await readAgain(READ)
  expect(field('Soul')).toHaveValue('Repaired.')
  expect(cap.save).not.toHaveBeenCalled()
})

test('a pending fact survives a refusal and a repair that removes its line', async () => {
  const user = userEvent.setup()
  cap.files.mockResolvedValue({
    ...FILES,
    memory: '- 2026-12-01 · Prices in DKK.\n',
    memoryHash: 'original',
  })
  const { readAgain } = open(READ, Memory)
  await user.click(await screen.findByRole('button', { name: 'Edit' }))
  const input = field('Edit fact')
  await user.clear(input)
  await user.type(input, 'Prices in EUR.')
  cap.files.mockResolvedValue({
    ...FILES,
    memoryHash: '',
    memoryIssue: {
      kind: 'unreadable',
      path: READ.dir + '/MEMORY.md',
      message: 'Could not read MEMORY.md.',
    },
  })
  await readAgain(READ)
  expect(field('Edit fact')).toHaveValue('Prices in EUR.')
  expect(field('Edit fact')).toHaveAttribute('readonly')
  cap.files.mockResolvedValue(FILES)
  await readAgain(READ)
  expect(field('Edit fact')).toHaveValue('Prices in EUR.')
  expect(cap.save).not.toHaveBeenCalled()
})

test('an unreadable memory does not expose an unsafe editor', async () => {
  cap.files.mockResolvedValue({
    ...FILES,
    memory: '',
    memoryHash: '',
    memoryIssue: {
      kind: 'unreadable',
      path: `${READ.dir}/MEMORY.md`,
      message: 'MEMORY.md is unreadable.',
    },
  })
  open(READ, Memory)
  expect(await screen.findByRole('alert')).toHaveTextContent('MEMORY.md is unreadable.')
  expect(screen.getByRole('button', { name: 'Remember something' })).toBeDisabled()
  expect(screen.queryByText('Nothing remembered yet')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Open file' })).not.toBeInTheDocument()
})

test('a readable memory stays editable when the soul and topics are refused', async () => {
  const user = userEvent.setup()
  cap.files.mockResolvedValue({
    ...FILES,
    soul: '',
    soulHash: '',
    soulIssue: { kind: 'too-large', path: READ.dir + '/SOUL.md', message: 'SOUL.md is too large.' },
    topicsIssue: {
      kind: 'linked',
      path: READ.dir + '/memory',
      message: 'The topics folder is linked.',
    },
  })
  cap.save.mockResolvedValue({ ok: true, hash: 'new' })
  open(READ, Memory)
  expect(await screen.findByRole('alert')).toHaveTextContent('The topics folder is linked.')
  await user.click(screen.getByRole('button', { name: 'Remember something' }))
  await user.type(field('Something it should remember'), 'Prices in DKK{Enter}')
  expect(cap.save).toHaveBeenCalledWith(
    REMOTE,
    expect.objectContaining({
      file: 'memory',
      expected: FILES.memoryHash,
      text: expect.stringContaining('Prices in DKK'),
    }),
  )
})

test('a failed memory add keeps its draft', async () => {
  const user = userEvent.setup()
  cap.save.mockRejectedValue(new Error('refused'))
  open(READ, Memory)
  await user.click(await screen.findByRole('button', { name: 'Remember something' }))
  const draft = field('Something it should remember')
  await user.type(draft, 'Prices in DKK{Enter}')
  expect(await screen.findByRole('textbox', { name: 'Something it should remember' })).toHaveValue(
    'Prices in DKK',
  )
  expect(cap.save).toHaveBeenCalledWith(
    REMOTE,
    expect.objectContaining({ holi: READ.path, file: 'memory', expected: FILES.memoryHash }),
  )
})

test('a fact being written stays when the memory cannot be read again', async () => {
  const user = userEvent.setup()
  const { readAgain } = open(READ, Memory)
  await user.click(await screen.findByRole('button', { name: 'Remember something' }))
  await user.type(field('Something it should remember'), 'Prices in DKK')

  cap.files.mockRejectedValue(new Error('too large'))
  await readAgain(READ)
  expect(field('Something it should remember')).toHaveValue('Prices in DKK')
})
