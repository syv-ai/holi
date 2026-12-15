import {
  analyseMermaidLabels,
  emptyVaultSnapshot,
  normalizeText,
  parseTaskFile,
  TASKS_CLAIM,
  VAULT_SETTING_DEFAULTS,
} from '@holi/shared'
import userEvent from '@testing-library/user-event'
import { EditorView } from '@codemirror/view'
import { atom, createStore, Provider } from 'jotai'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { act, fireEvent, render, screen, waitFor, within } from '@/test/render'
import { flushAllBuffers, freezeBuffers } from '@/lib/buffer-registry'
import * as agentService from '@/state/agent-service'
import { installedPluginsAtom } from '@/state/plugins'
import type { ConversationStart } from '@/state/plugin-types'
import { pendingHeadingAtom } from '@/state/open-document'
import { vaultSettingsAtom } from '@/state/settings'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { activeRemoteAtom, snapshotAtom, historyEpochsAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { forgetAgentLabelsAtom } from '@/state/document-runs'
import { duplicateBlock, selectionBlockTarget } from '../rich-text/rich-text-block-actions'
import { addCodeCaption, addImageCaption, focusCodeCaption } from '../rich-text/document-figure'
import { vimCodeEditingAtom } from '@/state/preferences'

import { DocumentView } from '../document-view'

Element.prototype.getAnimations ??= () => []
Range.prototype.getBoundingClientRect ??= () => new DOMRect()
Range.prototype.getClientRects ??= () =>
  ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator],
  }) as unknown as DOMRectList
Element.prototype.scrollIntoView ??= () => undefined
document.elementFromPoint ??= () => null

const files = new Map<string, string>()
let readOverride: (() => Promise<string>) | null = null
const write = vi.fn()
const writeAttempt = vi.fn()
const readForDisplay = vi.fn()
const acknowledgeDisplay = vi.fn()
const cap = vi.fn()
const providers = vi.fn()

function renderedMermaid(source: string) {
  const analysis = analyseMermaidLabels(source)
  const labels = analysis.supported ? analysis.labels : []
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const label of labels) {
    const group = document.createElementNS(svg.namespaceURI, 'g')
    group.setAttribute('id', `node-${label.id}`)
    group.setAttribute('class', 'node')
    const text = document.createElementNS(svg.namespaceURI, 'text')
    text.setAttribute('class', 'label')
    text.textContent = label.label
    group.append(text)
    svg.append(group)
  }
  return {
    svg: new XMLSerializer().serializeToString(svg),
    targets: labels.map(({ id, label }) => ({ id, label, domId: `node-${id}` })),
  }
}

const renderMermaid = vi.hoisted(() => vi.fn())
vi.mock('@/lib/mermaid-renderer', () => ({ renderMermaid }))

vi.mock('@/lib/trpc', () => ({
  trpc: {
    subscriptions: {
      readForDisplay: { query: () => readForDisplay() },
      acknowledgeDisplay: { mutate: (input: unknown) => acknowledgeDisplay(input) },
    },
    notes: {
      read: {
        query: ({ path }: { path: string }) => {
          if (readOverride) return readOverride()
          const text = files.get(path)
          return text === undefined
            ? Promise.reject(
                Object.assign(new Error(`File not found: ${path}`), { code: 'NOT_FOUND' }),
              )
            : Promise.resolve(text)
        },
      },
      write: {
        mutate: async (input: {
          path: string
          text: string
          mustExist?: boolean
          expectedText?: string
        }) => {
          await writeAttempt(input)
          if (input.mustExist && !files.has(input.path))
            throw Object.assign(new Error(`File not found: ${input.path}`), { code: 'NOT_FOUND' })
          if (input.expectedText !== undefined && files.get(input.path) !== input.expectedText)
            throw Object.assign(new Error('Document changed'), { data: { code: 'CONFLICT' } })
          await write(input)
          files.set(input.path, input.text)
          return { ok: true }
        },
      },
    },
    history: {
      list: {
        query: () =>
          Promise.resolve([
            {
              sha: '4a14110aaaa',
              subject: 'Update',
              date: '2026-11-04T12:00:00.000Z',
              author: 'Ada',
              added: 1,
              removed: 0,
            },
          ]),
      },
    },
    github: {
      fileContributors: {
        query: () => Promise.resolve([{ login: 'ada', name: 'Ada', avatarUrl: null }]),
      },
    },
    settings: {
      read: {
        query: vi.fn(() =>
          Promise.resolve({ ...VAULT_SETTING_DEFAULTS, agentProvider: 'claude', warnings: [] }),
        ),
      },
    },
    cap: {
      run: {
        mutate: (input: { name: string }) =>
          input.name === 'agent.providers' ? providers(input) : cap(input),
      },
    },
  },
}))

vi.mock('@/state/agent-service', async () => {
  const { atom: makeAtom } = await import('jotai')
  const sessions = makeAtom<
    {
      id: string
      name: string
      state: 'needs-you' | 'working' | 'idle'
      outcome?: 'completed' | 'failed' | 'aborted'
      error?: string
      message?: string
      copying?: boolean
      closed?: boolean
    }[]
  >([])
  return {
    __sessions: sessions,
    useAgentService: () => ({ name: 'Claude', sessions }),
    showAgentSessionAtom: makeAtom(null, (_get, _set, args: unknown) => shown(args)),
  }
})

const shown = vi.hoisted(() => vi.fn())

const AGENT_PLUGIN = {
  info: { id: 'stand-in', label: 'Stand-in', default: true },
  agent: { name: 'Claude' },
} as never

const sessions = (
  agentService as unknown as {
    __sessions: ReturnType<
      typeof atom<
        {
          id: string
          name: string
          state: 'needs-you' | 'working' | 'idle'
          outcome?: 'completed' | 'failed' | 'aborted'
          error?: string
          message?: string
          copying?: boolean
          closed?: boolean
        }[]
      >
    >
  }
).__sessions

const PATH = 'notes/Plan.md'
let store: ReturnType<typeof createStore>

beforeEach(() => {
  files.clear()
  readForDisplay.mockReset().mockResolvedValue({ text: '', receipt: null })
  acknowledgeDisplay.mockReset().mockResolvedValue({})
  readOverride = null
  renderMermaid.mockReset().mockImplementation(async (source: string) => renderedMermaid(source))
  write.mockReset()
  writeAttempt.mockReset()
  cap.mockReset()
  providers.mockReset().mockResolvedValue([])
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(name === 'agent.launch' ? { ok: true, sessionId: 'abc12345' } : { ok: true }),
  )
  store = createStore()
  store.set(vimCodeEditingAtom, false)
  store.set(activeRemoteAtom, 'syv/vault')
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'claude', warnings: [] },
  })
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [{ path: PATH, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' }],
  } as never)
  store.set(sessions, [])
  store.set(installedPluginsAtom, [AGENT_PLUGIN])
  shown.mockReset()
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, warnings: [] },
  })
})

afterEach(() => vi.useRealTimers())

function open(text: string, path = PATH) {
  files.set(path, text)
  return render(
    <Provider store={store}>
      <DocumentView path={path} onOpen={() => undefined} />
    </Provider>,
  )
}

const TASK_PATH = 'tasks/task.write-report.md'

function openTask(text = '# Report\n') {
  store.set(openTabAtom, { kind: 'doc', path: TASK_PATH })
  return open(text, TASK_PATH)
}

async function editorBox(path = PATH) {
  const title = path.split('/').pop()!.replace(/\.md$/, '')
  return await screen.findByRole('textbox', { name: `${title} document` })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

test('flush preserves local and incoming paragraphs when unmounted cleanup saves again', async () => {
  const initial = '# First\n\n# Second\n\nOriginal\n'
  const view = open(initial)
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local edit'))
  const incoming = '# First\n\n# Second\n\nIncoming\n'
  files.set(PATH, incoming)
  const pending = flushAllBuffers()
  view.unmount()
  await act(() => pending)
  await waitFor(() => expect(files.get(PATH)).toContain('local edit'))
  expect(files.get(PATH)).toContain('Incoming')
})

test('cleanup retains newer typing alongside an incoming change', async () => {
  const view = open('# Plan\n\nOriginal\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' first edit'))
  files.set(PATH, '# Incoming\n\nOriginal\n')
  const pending = flushAllBuffers()
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' second edit'))
  view.unmount()
  await act(() => pending)
  await waitFor(() => expect(files.get(PATH)).toContain('second edit'))
  expect(files.get(PATH)).toContain('first edit')
  expect(files.get(PATH)).toContain('Incoming')
})

test('cleanup preserves a queued undo without removing an incoming change', async () => {
  const view = open('# Plan\n\nOriginal\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' undo this'))
  files.set(PATH, '# Incoming\n\nOriginal\n')
  const pending = flushAllBuffers()
  act(() => editor.commands.undo())
  view.unmount()
  await act(() => pending)
  await waitFor(() => expect(files.get(PATH)).not.toContain('undo this'))
  expect(files.get(PATH)).toContain('Incoming')
  expect(files.get(PATH)).toContain('Original')
})

test('a later edit does not erase the incoming text from a retried save', async () => {
  open('# Plan\n\nOriginal\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' first edit'))
  files.set(PATH, '# Incoming\n\nOriginal\n')
  await act(() => flushAllBuffers())
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' second edit'))
  await act(() => flushAllBuffers())
  expect(files.get(PATH)).toContain('Incoming')
  expect(files.get(PATH)).toContain('first edit')
  expect(files.get(PATH)).toContain('second edit')
})

test('a stale watcher read cannot replace a conflict merge before retry persistence', async () => {
  const initial = '# Plan\n\nOriginal\n'
  const oldWatcher = deferred<string>()
  const firstWrite = deferred<void>()
  const retryWrite = deferred<void>()
  let reads = 0
  readOverride = () => {
    reads++
    return reads === 3 ? oldWatcher.promise : Promise.resolve('# Plan\n\nIncoming\n')
  }
  open(initial)
  const editor = ((await editorBox()) as WithEditor).editor
  await waitFor(() => expect(reads).toBe(2))
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local edit'))
  writeAttempt.mockImplementationOnce(() => firstWrite.promise)
  write.mockImplementationOnce(() => retryWrite.promise)
  files.set(PATH, '# Plan\n\nIncoming\n')
  const pending = flushAllBuffers()
  await waitFor(() => expect(writeAttempt).toHaveBeenCalledTimes(1))
  act(() =>
    store.set(snapshotAtom, {
      ...store.get(snapshotAtom),
      docs: [{ path: PATH, kind: 'note', updatedAt: '2026-10-24T10:00:00Z' }],
    } as never),
  )
  await waitFor(() => expect(reads).toBe(3))
  await act(async () => firstWrite.resolve())
  await waitFor(() => expect(reads).toBe(4))
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  await act(async () => {
    oldWatcher.resolve('# Plan\n\nOriginal\n')
    await Promise.resolve()
  })
  await act(async () => {
    retryWrite.resolve()
    await pending
  })
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' later edit'))
  await act(() => flushAllBuffers())
  expect(files.get(PATH)).toContain('Incoming')
  expect(files.get(PATH)).toContain('local edit')
  expect(files.get(PATH)).toContain('later edit')
})

test('continually conflicting writes fail visibly instead of retrying indefinitely', async () => {
  open('# Plan\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local edit'))
  write.mockRejectedValue(
    Object.assign(new Error('Document changed'), { data: { code: 'CONFLICT' } }),
  )
  await act(async () => {
    await expect(flushAllBuffers()).rejects.toMatchObject({
      cause: { message: 'The document kept changing while it was being saved.' },
    })
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('kept changing')
  expect(files.get(PATH)).toBe('# Plan\n')
  expect(await editorBox()).toHaveTextContent('local edit')
})

test('clears resolved persistence errors when undo returns to the saved document', async () => {
  open('# Plan\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local draft'))
  write.mockRejectedValueOnce(new Error('disk full'))
  await waitFor(() => expect(write).toHaveBeenCalledOnce())
  expect(await screen.findByRole('alert')).toHaveTextContent('disk full')

  act(() => editor.commands.undo())
  await act(() => flushAllBuffers())

  expect(write).toHaveBeenCalledOnce()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByText('Saved')).toBeInTheDocument()
})

test('marks clean reload recovery as saved when the watched text is already clean', async () => {
  const initial = '# Plan\n'
  open(initial)
  await editorBox()
  readOverride = () => Promise.reject(new Error('metadata temporarily unavailable'))
  changeOnDisk(initial, '2026-10-23T10:00:05Z')
  await screen.findByRole('alert')
  expect(screen.getByText('Not saved')).toBeInTheDocument()

  readOverride = () => Promise.resolve(initial)
  changeOnDisk(initial, '2026-10-23T10:00:10Z')

  await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument())
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a clean flush does not retry a failed retained-document reload', async () => {
  open('# Plan\n')
  await editorBox()
  readOverride = () => Promise.reject(new Error('metadata temporarily unavailable'))
  changeOnDisk('# Plan\n', '2026-10-23T10:00:05Z')
  await screen.findByRole('alert')
  await act(() => flushAllBuffers())
  expect(write).not.toHaveBeenCalled()
})

test('a clean failed reload retry installs the latest body before a later edit', async () => {
  const initial = '# Original\n'
  const latest = '---\ntitle: New\n---\n\n# From disk\n'
  open(initial)
  const editor = ((await editorBox()) as WithEditor).editor
  readOverride = () => Promise.reject(new Error('metadata temporarily unavailable'))
  changeOnDisk(latest, '2026-10-23T10:00:05Z')
  await screen.findByRole('alert')

  readOverride = () => Promise.resolve(latest)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(editor.getMarkdown()).toContain('From disk'))
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local edit'))
  await act(() => flushAllBuffers())

  expect(files.get(PATH)).toContain('From disk')
  expect(files.get(PATH)).toContain('local edit')
  expect(files.get(PATH)).toContain('title: New')
})

test.each(['fulfills', 'rejects'])(
  'a stale retry that %s cannot replace a newer watcher result',
  async (outcome) => {
    const latest = '---\ntitle: Newest\n---\n\n# New body\n'
    open('---\ntitle: Original\n---\n\n# Original body\n')
    const editor = ((await editorBox()) as WithEditor).editor
    act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local draft'))
    readOverride = () => Promise.reject(new Error('first read failed'))
    changeOnDisk('# External\n', '2026-10-23T10:00:05Z')
    await screen.findByRole('alert')
    await expect(act(() => flushAllBuffers())).rejects.toMatchObject({
      cause: { message: 'first read failed' },
    })

    const oldRetry = deferred<string>()
    const newWatcher = deferred<string>()
    let calls = 0
    readOverride = () => (++calls === 1 ? oldRetry.promise : newWatcher.promise)
    const retryClick = userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(calls).toBe(1))
    changeOnDisk(latest, '2026-10-23T10:00:10Z')
    await waitFor(() => expect(calls).toBe(2))
    await act(async () => newWatcher.resolve(latest))
    expect(editor.getMarkdown()).toContain('New body')
    expect(editor.getMarkdown()).toContain('local draft')
    if (outcome === 'fulfills') await act(async () => oldRetry.resolve('# Stale\n'))
    else await act(async () => oldRetry.reject(new Error('stale failure')))
    await retryClick
    await waitFor(() => expect(files.get(PATH)).toContain('local draft'))
    expect(files.get(PATH)).toContain('title: Newest')
    expect(files.get(PATH)).not.toContain('stale failure')
    expect(editor.getMarkdown()).toContain('New body')
  },
)

test('follows a newer successful read after an obsolete read rejects', async () => {
  const initial = '---\ntitle: Original\n---\n\nPlan\n'
  const latest = '---\ntitle: Latest\nstatus: doing\n---\n\nPlan\n'
  open(initial)
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local draft'))

  const obsoleteRead = deferred<string>()
  const latestRead = deferred<string>()
  let calls = 0
  readOverride = () => (++calls === 1 ? obsoleteRead.promise : latestRead.promise)
  changeOnDisk('# External\n', '2026-10-23T10:00:05Z')
  await waitFor(() => expect(calls).toBe(1))

  let flush!: Promise<void>
  act(() => {
    flush = flushAllBuffers()
  })
  void flush.catch(() => undefined)
  await act(async () => Promise.resolve())
  changeOnDisk(latest, '2026-10-23T10:00:10Z')
  await waitFor(() => expect(calls).toBe(2))
  await act(async () => latestRead.resolve(latest))
  await act(async () => obsoleteRead.reject(new Error('obsolete read failed')))

  await expect(flush).resolves.toBeUndefined()
  expect(files.get(PATH)).toContain('local draft')
  expect(files.get(PATH)).toContain('title: Latest')
  expect(files.get(PATH)).toContain('status: doing')
  expect(files.get(PATH)).not.toContain('obsolete read failed')
  expect(editor.getMarkdown()).toContain('local draft')
})

test('keeps recovery actions after a read failure and watcher recovery', async () => {
  const initial = '---\ntitle: Original\n---\n\nPlan\n'
  open(initial)
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local draft'))

  readOverride = () => Promise.reject(new Error('metadata temporarily unavailable'))
  changeOnDisk(initial, '2026-10-23T10:00:05Z')
  await screen.findByRole('alert')
  await expect(act(() => flushAllBuffers())).rejects.toMatchObject({
    cause: { message: 'metadata temporarily unavailable' },
  })

  const latest = '---\ntitle: Updated\n---\n\nPlan\n'
  readOverride = () => Promise.resolve(latest)
  changeOnDisk(latest, '2026-10-23T10:00:10Z')
  await waitFor(() => expect(editor.getMarkdown()).toContain('local draft'))
  expect(screen.getByRole('alert')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Copy Markdown' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Discard changes and close' })).toBeInTheDocument()

  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(files.get(PATH)).toContain('local draft'))
  expect(files.get(PATH)).toContain('title: Updated')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('dirty reload recovery keeps local text and retries with the latest frontmatter', async () => {
  open('---\ntitle: Old\n---\n\nPlan\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local draft'))
  const latest = '---\ntitle: Updated\nstatus: doing\n---\n\nPlan\n'
  readOverride = () => Promise.reject(new Error('metadata temporarily unavailable'))
  changeOnDisk(latest, '2026-10-23T10:00:05Z')
  await screen.findByRole('alert')
  await expect(act(() => flushAllBuffers())).rejects.toMatchObject({
    cause: { message: 'metadata temporarily unavailable' },
  })
  expect(editor.getMarkdown()).toContain('local draft')
  readOverride = () => Promise.resolve(latest)
  await act(async () => userEvent.setup().click(screen.getByRole('button', { name: 'Retry' })))
  await waitFor(() => expect(files.get(PATH)).toContain('local draft'))
  expect(files.get(PATH)).toContain('title: Updated')
  expect(files.get(PATH)).toContain('status: doing')
})

test('copy and cancel preserve a failed document draft; confirmed discard closes without saving', async () => {
  const original = '---\ntitle: Keep metadata\n---\n\nPlan\n'
  store.set(openTabAtom, { kind: 'doc', path: PATH })
  const view = open(original)
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local draft'))
  readOverride = () => Promise.reject(new Error('File not found'))
  changeOnDisk(original, '2026-10-23T10:00:05Z')
  await screen.findByRole('alert')
  const writeText = vi.fn().mockResolvedValue(undefined)
  writeText.mockRejectedValueOnce(new Error('clipboard unavailable'))
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  expect(navigator.clipboard.writeText).toBe(writeText)
  fireEvent.click(screen.getByRole('button', { name: 'Copy Markdown' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('alert')).toBeInTheDocument()
  expect(editor.getMarkdown()).toContain('local draft')
  fireEvent.click(screen.getByRole('button', { name: 'Copy Markdown' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('title: Keep metadata'))
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('local draft'))

  await userEvent.setup().click(screen.getByRole('button', { name: 'Discard changes and close' }))
  await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
  expect(editor.getMarkdown()).toContain('local draft')
  expect(screen.getByRole('textbox', { name: 'Plan document' })).toBeInTheDocument()

  await userEvent.setup().click(screen.getByRole('button', { name: 'Discard changes and close' }))
  await userEvent.setup().click(screen.getByRole('button', { name: 'Discard changes and close' }))
  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).not.toContain(PATH))
  expect(files.get(PATH)).toBe(original)
  expect(write).not.toHaveBeenCalled()
  view.unmount()
})

test('relative markdown links open the vault note and request its heading', async () => {
  const target = 'materials/note.md'
  files.set(target, '# Next Steps\n')
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [
      { path: 'notes/source.md', kind: 'note', updatedAt: '2026-10-23T10:00:00Z' },
      { path: target, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' },
    ],
  } as never)
  files.set('notes/source.md', '[Related note](../materials/note.md#next-steps)')
  const onOpen = vi.fn()
  render(
    <Provider store={store}>
      <DocumentView path="notes/source.md" onOpen={onOpen} />
    </Provider>,
  )
  await editorBox('notes/source.md')
  fireEvent.click(screen.getByRole('link', { name: 'Related note' }))
  expect(onOpen).toHaveBeenCalledWith(target)
  expect(store.get(pendingHeadingAtom)).toEqual({ path: target, heading: 'next-steps' })
})

test('relative markdown links include local and claimed Markdown files', async () => {
  const source = 'notes/source.local.md'
  const targets = ['notes/other.local.md', 'tasks/task.target.md', 'tasks/task.broken.md']
  files.set(
    source,
    '# Part\n\n[Here](#part) [Local](other.local.md) [Task](../tasks/task.target.md) [Broken](../tasks/task.broken.md)',
  )
  for (const target of targets) files.set(target, '# Target\n')
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    files: [{ path: source }, { path: targets[0] }],
    claimed: {
      tasks: {
        items: [{ path: targets[1] }],
        broken: [{ path: targets[2], error: 'Invalid task metadata' }],
      },
    },
  } as never)
  const onOpen = vi.fn()
  render(
    <Provider store={store}>
      <DocumentView path={source} onOpen={onOpen} />
    </Provider>,
  )
  const editor = ((await editorBox(source)) as WithEditor).editor
  act(() => editor.commands.setTextSelection(editor.state.doc.content.size - 1))
  fireEvent.click(screen.getByRole('link', { name: 'Here' }))
  expect(onOpen).toHaveBeenLastCalledWith(source)
  await waitFor(() => expect(editor.state.selection.$from.parent.textContent).toBe('Part'))
  for (const [index, name] of ['Local', 'Task', 'Broken'].entries()) {
    fireEvent.click(screen.getByRole('link', { name }))
    expect(onOpen).toHaveBeenLastCalledWith(targets[index])
  }
})

test('relative markdown links resolve encoded source and target paths and headings', async () => {
  const source = 'notes/folder #1/source%.md'
  const target = 'notes/folder #1/next? one%.md'
  files.set(source, '[Next](./next%3F%20one%25.md#A%20Heading%25)')
  files.set(target, '# A Heading%\n')
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [
      { path: source, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' },
      { path: target, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' },
    ],
  } as never)
  const onOpen = vi.fn()
  render(
    <Provider store={store}>
      <DocumentView path={source} onOpen={onOpen} />
    </Provider>,
  )
  await editorBox(source)
  fireEvent.click(screen.getByRole('link', { name: 'Next' }))
  expect(onOpen).toHaveBeenCalledWith(target)
  expect(store.get(pendingHeadingAtom)).toEqual({ path: target, heading: 'A Heading%' })
})

test('relative markdown links open anchors and plain notes without retaining stale headings', async () => {
  const source = 'notes/source.md'
  const target = 'notes/target.md'
  files.set(source, '# Part\n\n[Here](#part) [Target](target.md)')
  files.set(target, '# Target\n')
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [
      { path: source, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' },
      { path: target, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' },
    ],
  } as never)
  const onOpen = vi.fn()
  render(
    <Provider store={store}>
      <DocumentView path={source} onOpen={onOpen} />
    </Provider>,
  )
  const editor = ((await editorBox(source)) as WithEditor).editor
  act(() => editor.commands.setTextSelection(editor.state.doc.content.size - 1))
  fireEvent.click(screen.getByRole('link', { name: 'Here' }))
  expect(onOpen).toHaveBeenLastCalledWith(source)
  await waitFor(() => expect(editor.state.selection.$from.parent.textContent).toBe('Part'))
  act(() => store.set(pendingHeadingAtom, { path: 'other.md', heading: 'stale' }))
  fireEvent.click(screen.getByRole('link', { name: 'Target' }))
  expect(onOpen).toHaveBeenLastCalledWith(target)
  expect(store.get(pendingHeadingAtom)).toBeNull()
})

test('relative markdown links leave malformed, external, modified and missing links alone', async () => {
  const source = 'notes/source.md'
  files.set(
    source,
    '[Bad](%E0%A4%A.md) [Web](https://holi.invalid/notes/source.md) [Scheme](mailto:a@b.test) [Missing](missing.md) [Existing](source.md)',
  )
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [{ path: source, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' }],
  } as never)
  const onOpen = vi.fn()
  render(
    <Provider store={store}>
      <DocumentView path={source} onOpen={onOpen} />
    </Provider>,
  )
  await editorBox(source)
  for (const name of ['Bad', 'Web', 'Scheme', 'Missing'])
    fireEvent.click(screen.getByRole('link', { name }))
  fireEvent.click(screen.getByRole('link', { name: 'Existing' }), { ctrlKey: true })
  expect(onOpen).not.toHaveBeenCalled()
})

test('frontmatter aliases that cannot be represented as rows remain editable as YAML', async () => {
  open('---\nvalue: *missing\n---\n\nBody\n')
  await editorBox()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Properties' }))
  expect(await screen.findByRole('textbox', { name: 'Frontmatter YAML' })).toBeInTheDocument()
})

test('ordinary notes do not show Done', async () => {
  open('# Plan\n')
  await editorBox()
  expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument()
})

test('frontmatter YAML drafts flush immediately and remain retryable after a failed write', async () => {
  const user = userEvent.setup()
  open('---\ntags: [old]\n---\n\nBody\n')
  await editorBox()
  await user.click(screen.getByRole('button', { name: 'Properties' }))
  await user.click(await screen.findByRole('button', { name: 'Edit as YAML' }))
  const field = await screen.findByRole('textbox', { name: 'Frontmatter YAML' })
  const yamlEditor = EditorView.findFromDOM(field)!
  act(() =>
    yamlEditor.dispatch({
      changes: { from: 0, to: yamlEditor.state.doc.length, insert: 'tags: [new]' },
    }),
  )
  write.mockRejectedValueOnce(new Error('still offline'))
  await expect(act(() => flushAllBuffers())).rejects.toThrow('still offline')
  expect(files.get(PATH)).toContain('tags: [old]')
  await act(() => flushAllBuffers())
  expect(files.get(PATH)).toContain('tags: [new]')
})

test('a metadata save waits for disk reload without restoring its older body', async () => {
  const user = userEvent.setup()
  open('---\ntags: [old]\n---\n\nOriginal body\n')
  await editorBox()
  await user.click(screen.getByRole('button', { name: 'Properties' }))
  await user.click(await screen.findByRole('button', { name: 'Edit as YAML' }))
  const field = await screen.findByRole('textbox', { name: 'Frontmatter YAML' })
  const yamlEditor = EditorView.findFromDOM(field)!
  act(() =>
    yamlEditor.dispatch({
      changes: { from: 0, to: yamlEditor.state.doc.length, insert: 'tags: [new]' },
    }),
  )
  const disk = deferred<string>()
  let reads = 0
  readOverride = () => {
    reads += 1
    return disk.promise
  }
  const external = '---\ntags: [old]\n---\n\nExternal body\n'
  changeOnDisk(external, '2026-10-23T10:00:08Z')
  await waitFor(() => expect(reads).toBeGreaterThan(0))
  const flushing = act(() => flushAllBuffers())
  await Promise.resolve()
  disk.resolve(external)
  await flushing
  expect(files.get(PATH)).toContain('tags: [new]')
  expect(files.get(PATH)).toContain('External body')
  expect(files.get(PATH)).not.toContain('Original body')
})

test('focusing YAML without editing accepts an external frontmatter change', async () => {
  const user = userEvent.setup()
  open('---\ntags: [old]\n---\n\nBody\n')
  await editorBox()
  await user.click(screen.getByRole('button', { name: 'Properties' }))
  await user.click(await screen.findByRole('button', { name: 'Edit as YAML' }))
  const field = await screen.findByRole('textbox', { name: 'Frontmatter YAML' })
  await user.click(field)
  changeOnDisk('---\ntags: [external]\n---\n\nBody\n', '2026-10-23T10:00:09Z')
  await waitFor(() => expect(field).toHaveTextContent('external'))
  fireEvent.blur(field)
  await act(() => flushAllBuffers())
  expect(files.get(PATH)).toContain('tags: [external]')
  expect(write).not.toHaveBeenCalled()
})

test('valid YAML document markers are not embedded inside frontmatter fences', async () => {
  const user = userEvent.setup()
  open('---\ntags: [old]\n---\n\nBody\n')
  await editorBox()
  await user.click(screen.getByRole('button', { name: 'Properties' }))
  await user.click(await screen.findByRole('button', { name: 'Edit as YAML' }))
  const field = await screen.findByRole('textbox', { name: 'Frontmatter YAML' })
  await user.click(field)
  await user.keyboard('{Control>}a{/Control}')
  await user.type(field, '---{Enter}tags: [new]')
  await expect(act(() => flushAllBuffers())).rejects.toThrow('not valid')
  expect(files.get(PATH)).toContain('tags: [old]')
})

test('ordinary code captions autosave, flush, and reopen without changing frontmatter or fences', async () => {
  const original =
    '---\ntitle: Byte-sensitive title\ntags: [kept]\n---\n\nBefore the block.\n\n~~~typescript extra-info\nconst value = 1\n~~~\n\nAfter the block.\n'
  const view = open(original)
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  let codePos = -1
  editor.state.doc.descendants((node, pos) => {
    if (codePos < 0 && node.type.name === 'codeBlock') codePos = pos
  })

  act(() => {
    expect(codePos).toBeGreaterThanOrEqual(0)
    expect(addCodeCaption(editor, codePos)).toBe(true)
    expect(focusCodeCaption(editor, codePos)).toBe(true)
    editor.commands.insertContent('A portable caption')
  })
  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 2000 })
  const autosaved = files.get(PATH)!
  expect(autosaved).toContain('A portable caption')
  expect(autosaved).toContain('---\ntitle: Byte-sensitive title\ntags: [kept]\n---')
  expect(autosaved).toContain('~~~typescript extra-info\nconst value = 1\n~~~')
  expect(autosaved).toContain('Before the block.')
  expect(autosaved).toContain('After the block.')

  act(() => editor.commands.insertContent(' pending'))
  await act(() => flushAllBuffers())
  const flushed = files.get(PATH)!
  expect(flushed).toContain('A portable caption pending')
  expect(flushed).toContain('~~~typescript extra-info\nconst value = 1\n~~~')

  view.unmount()
  open(flushed)
  const reopened = ((await editorBox()) as WithEditor).editor
  expect(reopened.getMarkdown()).toContain('A portable caption pending')
  expect(reopened.getMarkdown()).toContain('~~~typescript extra-info\nconst value = 1\n~~~')
})

test('image captions autosave, flush, and reopen reference syntax with byte-stable frontmatter', async () => {
  const original =
    '---\ntitle: Caption persistence\ntags: [kept]\n---\n\n![Photo][photo]\n\n[photo]: ../assets/photo%20one.png "Photo title"\n'
  const view = open(original)
  const editor = ((await editorBox()) as WithEditor).editor
  const image = editor.state.doc.firstChild
  expect(image?.type.name).toBe('image')
  expect(write).not.toHaveBeenCalled()
  act(() => {
    expect(addImageCaption(editor, 0)).toBe(true)
    editor.commands.insertContent('A saved caption')
  })
  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 2000 })
  expect(files.get(PATH)).toContain('---\ntitle: Caption persistence\ntags: [kept]\n---')
  expect(files.get(PATH)).toContain('![Photo][photo]')
  expect(files.get(PATH)).toContain('[photo]: ../assets/photo%20one.png "Photo title"')
  expect(files.get(PATH)).toContain('A saved caption')

  act(() => editor.commands.insertContent(' pending'))
  await act(() => flushAllBuffers())
  const flushed = files.get(PATH)!
  expect(flushed).toContain('A saved caption pending')
  view.unmount()
  const reopenedView = open(flushed)
  const reopened = ((await editorBox()) as WithEditor).editor
  expect(reopened.state.doc.firstChild?.type.name).toBe('documentFigure')
  expect(reopened.getMarkdown()).toContain('![Photo][photo]')
  expect(reopened.getMarkdown()).toContain('[photo]: ../assets/photo%20one.png "Photo title"')
  const external = flushed.replace('A saved caption pending', 'Reloaded image caption')
  changeOnDisk(external, '2026-10-23T10:00:03Z')
  await waitFor(() => expect(reopened.getMarkdown()).toContain('Reloaded image caption'))
  reopenedView.unmount()
})

test('a dirty caption edit merges with disjoint external code changes', async () => {
  const initial = '---\ntitle: External reload\n---\n\n~~~typescript custom\nconst value = 1\n~~~\n'
  const view = open(initial)
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  let codePos = -1
  editor.state.doc.descendants((node, pos) => {
    if (codePos < 0 && node.type.name === 'codeBlock') codePos = pos
  })
  act(() => {
    expect(codePos).toBeGreaterThanOrEqual(0)
    expect(addCodeCaption(editor, codePos)).toBe(true)
    expect(focusCodeCaption(editor, codePos)).toBe(true)
    editor.commands.insertContent('Initial caption')
  })
  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 2000 })
  const cleanExternal = files.get(PATH)!.replace('Initial caption', 'Reloaded caption')
  changeOnDisk(cleanExternal, '2026-10-23T10:00:01Z')
  await waitFor(() => expect(editor.getMarkdown()).toContain('Reloaded caption'))

  act(() => editor.commands.insertContent(' local edit'))
  const dirtyExternal = files.get(PATH)!.replace('const value = 1', 'const value = 2')
  changeOnDisk(dirtyExternal, '2026-10-23T10:00:02Z')
  await act(() => flushAllBuffers())
  const merged = files.get(PATH)!
  expect(merged).toContain('Reloaded caption local edit')
  expect(merged).toContain('const value = 2')
  expect(merged).not.toContain('const value = 1')
  expect(merged).toContain('---\ntitle: External reload\n---')
  view.unmount()
})

test('rich-text Vim preference updates the installed editor without saving navigation or mode changes', async () => {
  store.set(vimCodeEditingAtom, true)
  open('alpha\n')
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  expect(box).toHaveAttribute('data-vim-mode', 'normal')
  expect(await screen.findByText('Vim normal')).toBeInTheDocument()
  act(() => fireEvent.keyDown(box, { key: 'l' }))
  act(() => fireEvent.keyDown(box, { key: 'v' }))
  expect(box).toHaveAttribute('data-vim-mode', 'visual')
  expect(await screen.findByText('Vim Visual')).toBeInTheDocument()
  act(() => fireEvent.keyDown(box, { key: 'Escape' }))
  expect(box).toHaveAttribute('data-vim-mode', 'normal')
  act(() => fireEvent.keyDown(box, { key: 'V' }))
  expect(box).toHaveAttribute('data-vim-mode', 'visual-line')
  expect(await screen.findByText('Vim Visual Line')).toBeInTheDocument()
  act(() => fireEvent.keyDown(box, { key: 'Escape' }))
  act(() => fireEvent.keyDown(box, { key: 'i' }))
  expect(box).toHaveAttribute('data-vim-mode', 'insert')
  expect(write).not.toHaveBeenCalled()
  act(() => store.set(vimCodeEditingAtom, false))
  await waitFor(() => expect(box).not.toHaveAttribute('data-vim-mode'))
  expect((box as WithEditor).editor).toBe(editor)
  expect(write).not.toHaveBeenCalled()
  act(() => store.set(vimCodeEditingAtom, true))
  await waitFor(() => expect(box).toHaveAttribute('data-vim-mode', 'normal'))
  act(() => fireEvent.keyDown(box, { key: 'i' }))
  act(() => editor.commands.insertContent('X'))
  act(() => fireEvent.keyDown(box, { key: 'Escape' }))
  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 2000 })
  expect(files.get(PATH)).toContain('aXlpha')
  act(() => store.set(vimCodeEditingAtom, false))
  await waitFor(() => expect(box).not.toHaveAttribute('data-vim-mode'))
})

test('Vim enabled during a buffer freeze activates on thaw without replacing the dirty editor', async () => {
  open('Original text\n')
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  act(() => editor.commands.insertContent(' local'))
  const selection = editor.state.selection.from
  const release = freezeBuffers()
  try {
    await waitFor(() => expect(editor.isEditable).toBe(false))
    act(() => store.set(vimCodeEditingAtom, true))
    expect(box).not.toHaveAttribute('data-vim-mode')
    expect((box as WithEditor).editor).toBe(editor)
  } finally {
    release()
  }
  await waitFor(() => expect(box).toHaveAttribute('data-vim-mode', 'normal'))
  expect(editor.isEditable).toBe(true)
  expect(editor.getText()).toContain('localOriginal text')
  expect(editor.state.selection.from).toBe(selection)
  act(() => editor.commands.undo())
  expect(editor.getText()).not.toContain('local')
})

test('Vim keyboard edits survive a failed autosave and Retry', async () => {
  write.mockRejectedValueOnce(new Error('disk unavailable'))
  store.set(vimCodeEditingAtom, true)
  open('alpha\n')
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  box.focus()
  act(() => fireEvent.keyDown(box, { key: 'l' }))
  act(() => fireEvent.keyDown(box, { key: 'i' }))
  act(() => editor.commands.insertContent('X'))
  act(() => fireEvent.keyDown(box, { key: 'Escape' }))
  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 3000 })
  await waitFor(() => expect(screen.getByText('Not saved')).toBeInTheDocument())
  expect(editor.getText()).toContain('aXlpha')
  write.mockImplementation(async (input: { path: string; text: string }) => {
    files.set(input.path, input.text)
  })
  await act(async () => flushAllBuffers())
  await waitFor(() => expect(files.get(PATH)).toContain('aXlpha'), { timeout: 3000 })
  expect((box as WithEditor).editor).toBe(editor)
})

test('editing a Mermaid label persists through DocumentView autosave and reopen', async () => {
  const original =
    '---\ntitle: Diagram note\ntags: [kept]\n---\n\nProse before.\n\n```mermaid\nflowchart LR\n%% Keep this comment\nA[Alpha] --> B[Beta]\n```\n\nProse after.\n'
  const view = open(original)
  await editorBox()

  fireEvent.click(await screen.findByRole('button', { name: 'Edit labels' }))
  const alpha = await screen.findByRole('button', { name: 'Alpha' })
  expect(alpha.namespaceURI).toBe('http://www.w3.org/2000/svg')
  expect(alpha.isConnected).toBe(true)
  fireEvent.click(alpha)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Alpha' }), {
    target: { value: 'Gamma' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 2000 })
  expect(write).toHaveBeenCalledWith(expect.objectContaining({ path: PATH }))
  const saved = files.get(PATH)!
  expect(saved).toContain('---\ntitle: Diagram note\ntags: [kept]\n---')
  expect(saved).toContain('Prose before.')
  expect(saved).toContain('Prose after.')
  const originalFence = original.match(/```mermaid\n[\s\S]*?\n```/)![0]
  const savedFence = saved.match(/```mermaid\n[\s\S]*?\n```/)![0]
  expect(savedFence.replace('Gamma', 'Alpha')).toBe(originalFence)
  expect(savedFence).toContain('%% Keep this comment')
  expect(savedFence).toContain('A[Gamma] --> B[Beta]')

  view.unmount()
  open(saved)
  const reopenedBox = await editorBox()
  expect(await screen.findByRole('button', { name: 'Edit labels' })).toBeInTheDocument()
  expect((reopenedBox as WithEditor).editor.getMarkdown()).toContain('A[Gamma] --> B[Beta]')
})

test('Done saves the latest task text before closing its unsplit tab', async () => {
  const user = userEvent.setup()
  openTask()
  const box = await editorBox(TASK_PATH)
  const editor = (box as WithEditor).editor
  editor.commands.insertContent('Last keystroke')
  const done = screen.getByRole('button', { name: 'Done' })
  await user.click(done)
  await waitFor(() => expect(write).toHaveBeenCalledOnce())
  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).toHaveLength(0))
  expect(write.mock.calls[0]![0]).toMatchObject({
    path: TASK_PATH,
    text: expect.stringContaining('Last keystroke'),
  })
})

test('Done keeps a clean task open when its YAML is malformed', async () => {
  const user = userEvent.setup()
  openTask('---\ntags: [\n---\n\n# Task\n')
  await editorBox(TASK_PATH)

  await user.click(screen.getByRole('button', { name: 'Done' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('frontmatter is not valid YAML')
  expect(store.get(shellWorkspaceAtom).entries).toContain(TASK_PATH)
  expect(write).not.toHaveBeenCalled()
})

test('Done saves a body edit but keeps the task open when its YAML is malformed', async () => {
  const user = userEvent.setup()
  openTask('---\ntags: [\n---\n\n# Task\n')
  const box = await editorBox(TASK_PATH)
  ;(box as WithEditor).editor.commands.insertContent('Edited body')

  await user.click(screen.getByRole('button', { name: 'Done' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('frontmatter is not valid YAML')
  expect(store.get(shellWorkspaceAtom).entries).toContain(TASK_PATH)
  expect(write).toHaveBeenCalledOnce()
  expect(files.get(TASK_PATH)).toContain('Edited body')
})

test('Done keeps a task open when a known frontmatter field is invalid', async () => {
  const user = userEvent.setup()
  openTask('---\nstatus: []\n---\n\n# Task\n')
  await editorBox(TASK_PATH)

  await user.click(screen.getByRole('button', { name: 'Done' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('status must be a word')
  expect(store.get(shellWorkspaceAtom).entries).toContain(TASK_PATH)
})

test('Done accepts a valid task without frontmatter', async () => {
  const user = userEvent.setup()
  openTask('# Task\n')
  await editorBox(TASK_PATH)

  await user.click(screen.getByRole('button', { name: 'Done' }))

  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).toHaveLength(0))
})

test('Done closes only its member of a split', async () => {
  const user = userEvent.setup()
  openTask()
  store.set(openTabAtom, { kind: 'doc', path: 'notes/Other.md' }, { beside: true })
  await editorBox(TASK_PATH)
  expect(store.get(shellWorkspaceAtom).entries).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).toHaveLength(1))
  const entry = store.get(shellWorkspaceAtom).entries[0]
  expect(entry).toBe('notes/Other.md')
})

test.each([
  'Invalid task frontmatter: the status value does not match the supported task statuses. Please review the complete task details and try again.',
  `EACCES: permission denied, open /vault/${'long-filename-'.repeat(18)}.md`,
])('a failed Done keeps the task open, explains %s and allows retry', async (cause) => {
  const user = userEvent.setup()
  write.mockImplementation(async () => {
    throw new Error(cause)
  })
  openTask()
  const box = await editorBox(TASK_PATH)
  act(() => (box as WithEditor).editor.commands.insertContent('Pending edit'))
  await user.click(screen.getByRole('button', { name: 'Done' }))
  const errorTitle = await screen.findByText('Could not finish editing')
  const error = errorTitle.closest('[role="alert"]') as HTMLElement
  expect(within(error).getByText(cause)).toBeVisible()
  expect(store.get(shellWorkspaceAtom).entries).toHaveLength(1)
  expect((box as WithEditor).editor.getText()).toContain('Pending edit')
  write.mockImplementation(async (input: { path: string; text: string }) => {
    files.set(input.path, input.text)
  })
  await user.click(within(error).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).toHaveLength(0))
})

test('Done does not close a task after the active vault changes during its save', async () => {
  const user = userEvent.setup()
  const pending = deferred<void>()
  write.mockImplementationOnce(() => pending.promise)
  openTask()
  const box = await editorBox(TASK_PATH)
  act(() => (box as WithEditor).editor.commands.insertContent('Pending edit'))
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(write).toHaveBeenCalledOnce())
  act(() => store.set(activeRemoteAtom, 'other/vault'))
  await act(async () => pending.resolve())
  act(() => store.set(activeRemoteAtom, 'syv/vault'))
  expect(store.get(shellWorkspaceAtom).entries).toHaveLength(1)
  expect(JSON.stringify(store.get(shellWorkspaceAtom))).toContain(TASK_PATH)
})

test('Done ignores concurrent clicks while its save is pending', async () => {
  const user = userEvent.setup()
  const pending = deferred<void>()
  write.mockImplementationOnce(() => pending.promise)
  openTask()
  const box = await editorBox(TASK_PATH)
  act(() => (box as WithEditor).editor.commands.insertContent('Pending edit'))
  const done = screen.getByRole('button', { name: 'Done' })
  await user.click(done)
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled()
  await act(async () => pending.resolve())
  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).toHaveLength(0))
  expect(write).toHaveBeenCalledOnce()
})

test('Done waits for an earlier autosave, saves the latest text and blocks further edits', async () => {
  const user = userEvent.setup()
  const pending = deferred<void>()
  write.mockImplementationOnce(() => pending.promise)
  openTask()
  const editor = ((await editorBox(TASK_PATH)) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, 'First draft'))
  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 2000 })
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' Final wording'))

  await user.click(screen.getByRole('button', { name: 'Done' }))

  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  expect(store.get(shellWorkspaceAtom).entries).toContain(TASK_PATH)
  expect(editor.isEditable).toBe(false)
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, 'ghost'))
  expect(editor.getMarkdown()).not.toContain('ghost')
  expect(write).toHaveBeenCalledOnce()
  await act(async () => pending.resolve())
  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).toHaveLength(0))
  expect(write).toHaveBeenCalledTimes(2)
  expect(files.get(TASK_PATH)).toContain('First draft')
  expect(files.get(TASK_PATH)).toContain('Final wording')
  expect(files.get(TASK_PATH)).not.toContain('ghost')
})

test('Done preserves the task when the workspace changes during its save', async () => {
  const user = userEvent.setup()
  const pending = deferred<void>()
  write.mockImplementationOnce(() => pending.promise)
  openTask()
  const editor = ((await editorBox(TASK_PATH)) as WithEditor).editor
  act(() => editor.commands.insertContent('Pending edit'))
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(write).toHaveBeenCalledOnce())
  act(() => store.set(openTabAtom, { kind: 'doc', path: PATH }))
  const changed = store.get(shellWorkspaceAtom)

  await act(async () => pending.resolve())

  expect(store.get(shellWorkspaceAtom)).toBe(changed)
  expect(changed.entries).toContain(TASK_PATH)
  expect(changed.entries).toContain(PATH)
  expect(editor.isEditable).toBe(true)
})

test('Done is unavailable while buffers are externally frozen', async () => {
  openTask()
  await editorBox(TASK_PATH)
  const release = freezeBuffers()
  try {
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled())
  } finally {
    release()
  }
})

test('keeps unsaved editor content and selection when provider labels arrive', async () => {
  const labels = deferred<readonly { id: string; label: string }[]>()
  providers.mockReturnValue(labels.promise)
  open('Original text\n')
  const box = await editorBox()
  const editor = (box as HTMLElement & { editor: import('@tiptap/react').Editor }).editor
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
  editor.commands.insertContent(' edited')
  const selection = editor.state.selection.from
  expect(editor.getText()).toContain('Original text edited')
  act(() => labels.resolve([{ id: 'claude', label: 'Custom Claude' }]))
  await waitFor(() => expect(editor.getText()).toContain('Original text edited'))
  expect(screen.getByRole('textbox', { name: 'Plan document' })).toBe(box)
  expect((box as HTMLElement & { editor: typeof editor }).editor).toBe(editor)
  expect(editor.state.selection.from).toBe(selection)
  act(() => editor.commands.undo())
  expect(editor.getText()).not.toContain('edited')
})

test('slash search finds the resolved custom agent label and Enter opens its prompt', async () => {
  providers.mockResolvedValue([{ id: 'claude', label: 'Aurora' }])
  open('')
  const box = await editorBox()
  await userEvent.setup().type(box, '/aurora')

  expect(await screen.findByText('Ask Aurora')).toBeVisible()
  fireEvent.keyDown(box, { key: 'Enter', code: 'Enter' })
  expect(await screen.findByRole('textbox', { name: 'What should the agent do?' })).toBeVisible()
})

test('slash search updates when a pending agent label resolves', async () => {
  const labels = deferred<readonly { id: string; label: string }[]>()
  providers.mockReturnValue(labels.promise)
  open('')
  const box = await editorBox()
  const editor = (box as HTMLElement & { editor: import('@tiptap/react').Editor }).editor
  await userEvent.setup().type(box, '/aurora')
  const selection = editor.state.selection.from

  act(() => labels.resolve([{ id: 'claude', label: 'Aurora' }]))
  expect(await screen.findByText('Ask Aurora')).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Plan document' })).toBe(box)
  expect((box as HTMLElement & { editor: typeof editor }).editor).toBe(editor)
  expect(editor.getText()).toContain('/aurora')
  expect(editor.state.selection.from).toBe(selection)
  act(() => editor.commands.undo())
  expect(editor.getText()).not.toContain('/aurora')
})

test('slash search tracks a live agent rename while open', async () => {
  providers.mockResolvedValue([{ id: 'claude', label: 'Aurora' }])
  open('')
  const box = await editorBox()
  await userEvent.setup().type(box, '/aurora')
  expect(await screen.findByText('Ask Aurora')).toBeVisible()

  providers.mockResolvedValue([{ id: 'claude', label: 'Aurora Prime' }])
  act(() => store.set(forgetAgentLabelsAtom))
  expect(await screen.findByText('Ask Aurora Prime')).toBeVisible()
  expect(screen.queryByText('Ask Aurora')).not.toBeInTheDocument()
})

test('mounted prompt restarts invalidated labels and ignores a stale response', async () => {
  const first = deferred<readonly { id: string; label: string }[]>()
  const second = deferred<readonly { id: string; label: string }[]>()
  providers.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  open('')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  expect(await screen.findByRole('textbox', { name: 'What should the agent do?' })).toBeVisible()
  act(() => store.set(forgetAgentLabelsAtom))
  await waitFor(() => expect(providers).toHaveBeenCalledTimes(2))
  act(() => second.resolve([{ id: 'claude', label: 'Fresh Agent' }]))
  expect(await screen.findByText('Ask Fresh Agent to write or change this document')).toBeVisible()
  act(() => first.resolve([{ id: 'claude', label: 'Stale Agent' }]))
  await waitFor(() =>
    expect(screen.getByText('Ask Fresh Agent to write or change this document')).toBeVisible(),
  )
  expect(
    screen.queryByText('Ask Stale Agent to write or change this document'),
  ).not.toBeInTheDocument()
})

test('opens the body in the editor, with its name and contributors', async () => {
  open('---\ntitle: Plan\n---\n\n# Kickoff\n\nSee [[Other]].\n')
  const box = await editorBox()
  expect(screen.getByRole('heading', { level: 1, name: 'Plan' })).toBeVisible()
  expect(box).toHaveTextContent('Kickoff')
  expect(box).toHaveTextContent('See Other.')
  expect(box).not.toHaveTextContent('title: Plan')
  expect(await screen.findByRole('group', { name: 'Written by ada' })).toBeInTheDocument()
})

test.each(['banded', 'lines'] as const)(
  'applies the %s table style to the rendered editor wrapper and updates it live',
  async (style) => {
    store.set(vaultSettingsAtom, {
      remote: 'syv/vault',
      settings: { ...VAULT_SETTING_DEFAULTS, tableStyle: style, warnings: [] },
    })
    open('| Name | Value |\n| --- | --- |\n| A | B |\n')
    const box = await editorBox()
    const editor = (box as WithEditor).editor
    const table = box.querySelector('table')!
    const styledAncestor = table.closest('[data-table-style]')

    expect(styledAncestor).toHaveAttribute('data-table-style', style)
    expect(styledAncestor).not.toBe(box)
    expect(styledAncestor).not.toBe(box.parentElement)

    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size, 'Keep this undoable')
    })
    const selection = editor.state.selection.from
    act(() => {
      store.set(vaultSettingsAtom, {
        remote: 'syv/vault',
        settings: {
          ...VAULT_SETTING_DEFAULTS,
          tableStyle: style === 'banded' ? 'lines' : 'banded',
          warnings: [],
        },
      })
    })

    expect(table.closest('[data-table-style]')).toHaveAttribute(
      'data-table-style',
      style === 'banded' ? 'lines' : 'banded',
    )
    expect((await editorBox()) as WithEditor).toBe(box)
    expect(editor.state.selection.from).toBe(selection)
    expect(editor.getText()).toContain('Keep this undoable')
    act(() => editor.commands.undo())
    expect(editor.getText()).not.toContain('Keep this undoable')
  },
)

test('⌘B is always claimed by the editor, never the sidebar toggle', async () => {
  open('Hello\n')
  const box = await editorBox()
  box.focus()
  const allowed = fireEvent.keyDown(box, { key: 'b', code: 'KeyB', ctrlKey: true })
  expect(allowed).toBe(false)
})

test('Space on an empty line asks Sonnet, locks the page, and unlocks when done', async () => {
  const user = userEvent.setup()
  open('---\ntitle: Plan\n---\n\n')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })

  const prompt = await screen.findByRole('textbox', {
    name: 'What should the agent do?',
  })
  await user.type(prompt, 'Write an introduction{Enter}')

  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'agent.launch', remote: 'syv/vault' }),
    ),
  )
  const launch = JSON.parse(cap.mock.calls[0]![0].paramsJson)
  expect(launch.provider).toBe('claude')
  expect(launch.model).toBe('claude-sonnet-5-5')
  expect(launch.allow).toContain('Edit(./notes/Plan.md)')
  expect(launch.prompt).toContain('Write an introduction')
  expect(files.get(PATH)).toBe('---\ntitle: Plan\n---\n\n<!-- holi:agent -->\n')

  await waitFor(() => expect(box).toHaveAttribute('contenteditable', 'false'))
  expect(screen.getByText('Locked')).toBeInTheDocument()

  act(() => store.set(sessions, [{ id: 'abc12345', name: '', state: 'working' }]))
  expect(await screen.findByText('Writing…')).toBeInTheDocument()

  act(() => store.set(sessions, [{ id: 'abc12345', name: '', state: 'idle' }]))
  await waitFor(() => expect(box).toHaveAttribute('contenteditable', 'true'))
})

test('Codex-default Ask AI runs on Codex as a job fenced to the document', async () => {
  const user = userEvent.setup()
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'codex', warnings: [] },
  })
  open('')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Write it{Enter}',
  )
  await waitFor(() => expect(cap).toHaveBeenCalled())
  const call = cap.mock.calls[0]![0]
  expect(call.name).toBe('agent.job')
  const job = JSON.parse(call.paramsJson)
  expect(job.provider).toBe('codex')
  expect(job.scope).toEqual({ read: [PATH], write: [PATH] })
  expect(job.model).toBeUndefined()
  expect(job.allow).toBeUndefined()
})

test('Pi uses the local default without an editor warning or Claude-only launch options', async () => {
  const user = userEvent.setup()
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'pi', warnings: [] },
  })
  open('')
  const box = await editorBox()
  expect(screen.queryByText('Pi document runs are not sandboxed')).not.toBeInTheDocument()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Write it{Enter}',
  )
  await waitFor(() => expect(cap).toHaveBeenCalled())
  const launch = JSON.parse(cap.mock.calls[0]![0].paramsJson)
  expect(launch.provider).toBe('pi')
  expect(launch).not.toHaveProperty('model')
  expect(launch).not.toHaveProperty('allow')
})

test('Pi waits for resolved vault settings before launching', async () => {
  const user = userEvent.setup()
  store.set(vaultSettingsAtom, null)
  const { trpc } = await import('@/lib/trpc')
  vi.mocked(trpc.settings.read.query).mockResolvedValueOnce({
    ...VAULT_SETTING_DEFAULTS,
    agentProvider: 'pi',
    warnings: [],
  })
  open('')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Write it{Enter}',
  )
  await waitFor(() => expect(cap).toHaveBeenCalled())
  expect(JSON.parse(cap.mock.calls[0]![0].paramsJson).provider).toBe('pi')
})

test('Pi completes when its result arrives before the working snapshot', async () => {
  const user = userEvent.setup()
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'pi', warnings: [] },
  })
  open('')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Write it{Enter}',
  )
  await waitFor(() => expect(cap).toHaveBeenCalled())
  act(() =>
    store.set(sessions, [{ id: 'abc12345', name: '', state: 'idle', outcome: 'completed' }]),
  )
  await waitFor(() => expect(box).toHaveAttribute('contenteditable', 'true'))
})

test('a disappeared Pi session is a failure, not a completed run', async () => {
  const user = userEvent.setup()
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'pi', warnings: [] },
  })
  open('')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Write it{Enter}',
  )
  await waitFor(() => expect(cap).toHaveBeenCalled())
  act(() => store.set(sessions, [{ id: 'abc12345', name: '', state: 'working' }]))
  act(() => store.set(sessions, []))
  expect(await screen.findByText('The Pi session disappeared before it completed.')).toBeVisible()
})

test('a failed document run keeps its failure status', async () => {
  cap.mockImplementationOnce(() => Promise.resolve({ ok: false, message: 'Pi unavailable' }))
  const user = userEvent.setup()
  open('')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Write it{Enter}',
  )
  expect(await screen.findByText('Pi unavailable')).toBeVisible()
})

test('Stop ends the run', async () => {
  const user = userEvent.setup()
  open('')
  const box = await editorBox()
  box.focus()
  fireEvent.keyDown(box, { key: ' ', code: 'Space' })
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Draft it{Enter}',
  )
  await user.click(await screen.findByRole('button', { name: 'Stop' }))
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'agent.stop',
        paramsJson: JSON.stringify({ id: 'abc12345' }),
      }),
    ),
  )
  expect(await screen.findByText('Stopped')).toBeInTheDocument()
})

test('document actions omit the legacy session action while the robot remains available', async () => {
  const user = userEvent.setup()
  store.set(installedPluginsAtom, [
    {
      ...store.get(installedPluginsAtom)[0],
      info: { id: 'stand-in', label: 'Stand-in', builtIn: true },
      agentsSlot: { start: vi.fn(async () => ({ ok: true })) },
    } as never,
  ])
  open('# Plan\n')
  await editorBox()
  expect(screen.getByRole('button', { name: 'Start document session' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Document actions' }))
  expect(
    screen.queryByRole('menuitem', { name: 'Start session with this context' }),
  ).not.toBeInTheDocument()
})

test("the narrow document menu copies a heading's Holi link and disables it without one", async () => {
  const user = userEvent.setup()
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  open('# Plan\n\nBody\n')
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  act(() => editor.commands.setTextSelection(textPos(editor, 'Body')))
  await user.click(screen.getByRole('button', { name: 'Document actions' }))
  const headingAction = await screen.findByRole('menuitem', { name: 'Copy link to heading' })
  expect(headingAction).toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Escape}')

  act(() => editor.commands.setTextSelection(textPos(editor, 'Plan')))
  await user.click(screen.getByRole('button', { name: 'Document actions' }))
  const action = await screen.findByRole('menuitem', { name: 'Copy link to heading' })
  expect(action).toBeVisible()
  expect(action).toBeEnabled()
  await user.click(action)
  expect(writeText).toHaveBeenCalledWith(
    'https://syv-ai.github.io/holi/#vault=syv/vault&path=notes/Plan.md&heading=plan',
  )
  expect(screen.getByRole('menuitem', { name: 'Copied' })).toBeInTheDocument()
})

test('the narrow fallback tracks the document pane width without replacing its editor', async () => {
  const originalObserver = globalThis.ResizeObserver
  const originalBounds = HTMLElement.prototype.getBoundingClientRect
  const originalWidth = window.innerWidth
  Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
  const user = userEvent.setup()
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  let pane: HTMLElement | null = null
  const resize: { current?: ResizeObserverCallback } = {}
  globalThis.ResizeObserver = class extends ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      super(callback)
      this.callback = callback
    }
    private callback: ResizeObserverCallback
    observe(target: Element, options?: ResizeObserverOptions) {
      if (target instanceof HTMLElement && target.className.includes('@container/document')) {
        pane = target
        resize.current = this.callback
        return
      }
      super.observe(target, options)
    }
  }
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this === pane) return new DOMRect(0, 0, paneWidth, 700)
    return originalBounds.call(this)
  }
  let paneWidth = 1200
  try {
    open('# Plan\n\nBody\n')
    const box = await editorBox()
    pane = box.closest('[class*="@container/document"]') as HTMLElement
    expect(pane).not.toBeNull()
    act(() => resize.current?.([], {} as ResizeObserver))
    const editor = (box as WithEditor).editor
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size, ' draft')
      editor.commands.setTextSelection(textPos(editor, 'Plan'))
    })
    const caret = editor.state.selection.from
    paneWidth = 390
    act(() => {
      resize.current?.([], {} as ResizeObserver)
      editor.commands.setTextSelection(textPos(editor, 'Plan'))
    })
    await user.click(screen.getByRole('button', { name: 'Document actions' }))
    const action = await screen.findByRole('menuitem', { name: 'Copy link to heading' })
    expect(action).toBeVisible()
    expect(action).toBeEnabled()
    expect(window.innerWidth).toBe(1200)
    await user.click(action)
    expect(writeText).toHaveBeenCalledWith(
      'https://syv-ai.github.io/holi/#vault=syv/vault&path=notes/Plan.md&heading=plan',
    )

    paneWidth = 800
    act(() => resize.current?.([], {} as ResizeObserver))
    await waitFor(() =>
      expect(
        screen.queryByRole('menuitem', { name: 'Copy link to heading' }),
      ).not.toBeInTheDocument(),
    )
    expect(box.isConnected).toBe(true)
    expect((box as WithEditor).editor).toBe(editor)
    expect(screen.queryByText('Copy link to heading')).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Copied' })).not.toBeInTheDocument()
    expect(editor.getMarkdown()).toContain('draft')
    expect(editor.state.selection.from).toBe(caret)

    paneWidth = 390
    act(() => resize.current?.([], {} as ResizeObserver))
    expect(
      await screen.findByRole('menuitem', { name: /^(Copy link to heading|Copied)$/ }),
    ).toBeVisible()
    act(() => editor.commands.undo())
    expect(editor.getMarkdown()).not.toContain('draft')
  } finally {
    globalThis.ResizeObserver = originalObserver
    HTMLElement.prototype.getBoundingClientRect = originalBounds
    Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true })
  }
})

test('duplicate top-level headings copy their disambiguated anchor', async () => {
  const user = userEvent.setup()
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  open('# Same\n\nFirst\n\n# Same\n\nSecond\n')
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  const secondHeading = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize + 1
  act(() => editor.commands.setTextSelection(secondHeading))
  await user.click(screen.getByRole('button', { name: 'Document actions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Copy link to heading' }))
  expect(writeText).toHaveBeenCalledWith(
    'https://syv-ai.github.io/holi/#vault=syv/vault&path=notes/Plan.md&heading=same-1',
  )
})

test('nested quoted headings do not copy a preceding top-level heading link', async () => {
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  open('# Same\n\n> ## Quoted\n')
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  act(() => editor.commands.setTextSelection(textPos(editor, 'Quoted', 1)))
  await userEvent.setup().click(screen.getByRole('button', { name: 'Document actions' }))
  const action = await screen.findByRole('menuitem', { name: 'Copy link to heading' })
  expect(action).toHaveAttribute('aria-disabled', 'true')
  expect(writeText).not.toHaveBeenCalled()
})

test('does not offer heading links for a non-linkable document', async () => {
  const view = open('# Plan\n')
  files.set('notes/Plan.local.md', '# Local plan\n')
  await editorBox()
  view.rerender(
    <Provider store={store}>
      <DocumentView path="notes/Plan.local.md" onOpen={() => undefined} />
    </Provider>,
  )
  await screen.findByRole('textbox', { name: 'Plan.local document' })
  await userEvent.setup().click(screen.getByRole('button', { name: 'Document actions' }))
  expect(screen.queryByRole('menuitem', { name: 'Copy link to heading' })).not.toBeInTheDocument()
})

test('the wide block menu keeps its heading-link action', async () => {
  const original = window.matchMedia
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(pointer: fine)' || query === '(min-width: 40rem)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    onchange: null,
  }))
  try {
    open('# Plan\n\nBody\n')
    const box = await editorBox()
    const editor = (box as WithEditor).editor
    act(() => editor.commands.setTextSelection(textPos(editor, 'Plan')))
    fireEvent.keyDown(box, { key: '/', code: 'Slash', ctrlKey: true })
    expect(
      await screen.findByRole('menuitem', { name: 'Copy link to heading' }),
    ).toBeInTheDocument()
    await userEvent.setup().keyboard('{Escape}')
    await waitFor(() =>
      expect(
        screen.queryByRole('menuitem', { name: 'Copy link to heading' }),
      ).not.toBeInTheDocument(),
    )
  } finally {
    window.matchMedia = original
  }
})

test("a Holi link's heading puts the caret on it when the document opens", async () => {
  store.set(pendingHeadingAtom, { path: PATH, heading: 'next-steps' })
  open('# Plan\n\nIntro\n\n## Next steps\n\nShip it.\n')
  const box = await editorBox()
  await waitFor(() => expect(store.get(pendingHeadingAtom)).toBeNull())
  const heading = box.querySelector('h2')!
  const selection = window.getSelection()!
  expect(heading.contains(selection.anchorNode)).toBe(true)
})

test('a document switched away from and back to keeps its caret', async () => {
  const text = '# Plan\n\nIntro\n\n## Next steps\n\nShip it.\n'
  const first = open(text)
  const box = await editorBox()
  const editor = (box as WithEditor).editor
  let at = -1
  editor.state.doc.descendants((node, pos) => {
    if (at === -1 && node.isText && node.text!.includes('Ship')) at = pos + 2
  })
  act(() => {
    editor.commands.setTextSelection(at)
  })

  first.unmount()
  open(text)
  const back = ((await editorBox()) as WithEditor).editor
  await waitFor(() => expect(back.state.selection.from).toBe(at))
})

type WithEditor = HTMLElement & { editor: import('@tiptap/react').Editor }

function textPos(editor: import('@tiptap/react').Editor, needle: string, offset = 0): number {
  let at = -1
  editor.state.doc.descendants((node, pos) => {
    if (at === -1 && node.isText && node.text!.includes(needle))
      at = pos + node.text!.indexOf(needle) + offset
  })
  return at
}

function changeOnDisk(text: string, updatedAt: string, contentVersion?: string) {
  files.set(PATH, text)
  act(() =>
    store.set(snapshotAtom, {
      ...emptyVaultSnapshot(),
      docs: [
        {
          path: PATH,
          kind: 'note',
          updatedAt,
          ...(contentVersion === undefined ? {} : { contentVersion }),
        },
      ],
    } as never),
  )
}

test('merges disjoint edits from disk into a dirty note before saving', async () => {
  open('First line\n\nSecond line\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(textPos(editor, 'First line'), 'Local '))
  changeOnDisk('First line\n\nIncoming line\n', '2026-10-23T10:00:05Z')
  await waitFor(() => expect(editor.getMarkdown()).toContain('Incoming line'))
  expect(editor.getMarkdown()).toContain('Local First line')
  await act(() => flushAllBuffers())
  expect(files.get(PATH)).toContain('Local First line')
  expect(files.get(PATH)).toContain('Incoming line')
})

test('marks overlapping dirty note edits when disk changes the same passage', async () => {
  open('Original line\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContentAt(textPos(editor, 'Original'), 'Local'))
  changeOnDisk('Incoming line\n', '2026-10-23T10:00:05Z')
  await waitFor(() => expect(editor.getMarkdown()).toContain('<<<<<<<'))
  expect(editor.getMarkdown()).toContain('Incoming line')
  expect(editor.getMarkdown()).toContain('LocalOriginal line')
})

function taskSnapshot(text: string, path = 'task.plan.md') {
  return {
    ...emptyVaultSnapshot(),
    claimed: { [TASKS_CLAIM]: { items: [parseTaskFile(text, path)], broken: [] } },
  }
}

test.each([false, true])(
  'a claimed task metadata update survives a body save with existing local edits: %s',
  async (dirty) => {
    const taskPath = 'task.plan.md'
    const before = '---\nstatus: todo\n---\n\n# Plan\n\nOriginal\n'
    const after = '---\nstatus: in-progress\n---\n\n# Plan\n\nOriginal\n'
    files.set(taskPath, before)
    store.set(snapshotAtom, taskSnapshot(before))
    render(
      <Provider store={store}>
        <DocumentView path={taskPath} onOpen={() => undefined} />
      </Provider>,
    )
    const box = await screen.findByRole('textbox', { name: 'task.plan document' })
    const editor = (box as WithEditor).editor
    act(() => {
      editor.commands.setTextSelection(textPos(editor, 'Original', 3))
      if (dirty) editor.commands.insertContent(' local')
    })
    const caret = editor.state.selection.from
    const read = vi.fn(() => Promise.resolve(after))
    readOverride = read
    files.set(taskPath, after)
    await act(async () => {
      store.set(snapshotAtom, taskSnapshot(after))
      await Promise.resolve()
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(store.get(snapshotAtom).docs).toEqual([])
    expect(screen.getByRole('textbox', { name: 'task.plan document' })).toBe(box)
    expect((box as WithEditor).editor).toBe(editor)
    expect(editor.state.selection.from).toBe(caret)
    if (!dirty) act(() => editor.commands.insertContent(' local'))
    await act(() => flushAllBuffers())
    expect(files.get(taskPath)).toContain('status: in-progress')
    expect(files.get(taskPath)).toContain('Ori localginal')
    act(() => editor.commands.undo())
    expect(editor.getMarkdown()).not.toContain('local')
    expect(editor.getMarkdown()).toContain('Original')
  },
)

test.each([false, true])(
  'flush reconciles a pending task read using its captured body, unmounted: %s',
  async (unmount) => {
    const taskPath = 'task.plan.md'
    const initial = '---\nstatus: todo\n---\n\n# Plan\n\nOriginal\n'
    const latest = '---\nstatus: in-progress\n---\n\n# Plan\n\nChanged externally\n'
    files.set(taskPath, initial)
    store.set(snapshotAtom, taskSnapshot(initial))
    const view = render(
      <Provider store={store}>
        <DocumentView path={taskPath} onOpen={() => undefined} />
      </Provider>,
    )
    const editor = (
      (await screen.findByRole('textbox', { name: 'task.plan document' })) as WithEditor
    ).editor
    act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local'))
    const read = deferred<string>()
    const reading = vi.fn(() => read.promise)
    readOverride = reading
    files.set(taskPath, latest)
    act(() => store.set(snapshotAtom, taskSnapshot(latest)))
    await waitFor(() => expect(reading).toHaveBeenCalledTimes(1))
    const flushed = flushAllBuffers()
    await Promise.resolve()
    expect(write).not.toHaveBeenCalled()
    if (unmount) {
      view.unmount()
      await waitFor(() => expect(editor.isDestroyed).toBe(true))
    }
    const getMarkdown = unmount
      ? vi.spyOn(editor, 'getMarkdown').mockImplementation(() => {
          throw new Error('editor no longer available')
        })
      : null
    try {
      read.resolve(latest)
      await act(() => flushed)
      expect(files.get(taskPath)).toContain('status: in-progress')
      expect(files.get(taskPath)).toContain('Changed externally')
      expect(files.get(taskPath)).toContain('local')
    } finally {
      getMarkdown?.mockRestore()
    }
  },
)

test('a read that fails while a dirty flush is waiting cannot publish stale metadata', async () => {
  const taskPath = 'task.plan.md'
  const before = '---\nstatus: todo\n---\n\nOriginal\n'
  const after = '---\nstatus: in-progress\n---\n\nOriginal\n'
  files.set(taskPath, before)
  store.set(snapshotAtom, taskSnapshot(before))
  render(
    <Provider store={store}>
      <DocumentView path={taskPath} onOpen={() => undefined} />
    </Provider>,
  )
  const editor = (
    (await screen.findByRole('textbox', { name: 'task.plan document' })) as WithEditor
  ).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local'))
  let rejectRead!: (error: Error) => void
  const pending = new Promise<string>((_resolve, reject) => {
    rejectRead = reject
  })
  readOverride = () => pending
  files.set(taskPath, after)
  act(() => store.set(snapshotAtom, taskSnapshot(after)))
  const outcome = flushAllBuffers().then(
    () => 'saved',
    () => 'blocked',
  )
  await act(async () => {
    await Promise.resolve()
    rejectRead(new Error('metadata unavailable'))
    await outcome
  })
  expect(await outcome).toBe('blocked')
  expect(write).not.toHaveBeenCalled()
  expect(files.get(taskPath)).toBe(after)
  expect(editor.getMarkdown()).toContain('local')
  readOverride = () => Promise.resolve(after)
})

test('a failed metadata read blocks stale writes and the next flush retries it', async () => {
  const taskPath = 'task.plan.md'
  const before = '---\nstatus: todo\n---\n\nOriginal\n'
  const after = '---\nstatus: in-progress\n---\n\nOriginal\n'
  files.set(taskPath, before)
  store.set(snapshotAtom, taskSnapshot(before))
  render(
    <Provider store={store}>
      <DocumentView path={taskPath} onOpen={() => undefined} />
    </Provider>,
  )
  const editor = (
    (await screen.findByRole('textbox', { name: 'task.plan document' })) as WithEditor
  ).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local'))
  files.set(taskPath, after)
  readOverride = vi.fn().mockRejectedValue(new Error('metadata unavailable'))
  await act(async () => {
    store.set(snapshotAtom, taskSnapshot(after))
    await Promise.resolve()
  })
  await expect(act(() => flushAllBuffers())).rejects.toMatchObject({
    cause: { message: 'metadata unavailable' },
  })
  expect(write).not.toHaveBeenCalled()
  readOverride = vi.fn().mockResolvedValue(after)
  await act(() => flushAllBuffers())
  expect(files.get(taskPath)).toContain('status: in-progress')
  expect(files.get(taskPath)).toContain('local')
})

test('a clean flush awaiting a reload never writes the old body over the new file', async () => {
  open('# Plan\n\nOriginal\n')
  const editor = ((await editorBox()) as WithEditor).editor
  const latest = '# Plan\n\nExternal body\n'
  const read = deferred<string>()
  const reading = vi.fn(() => read.promise)
  readOverride = reading
  changeOnDisk(latest, '2026-10-23T10:00:05Z')
  await waitFor(() => expect(reading).toHaveBeenCalledTimes(1))
  const flushed = flushAllBuffers()
  await Promise.resolve()
  expect(write).not.toHaveBeenCalled()
  read.resolve(latest)
  await act(() => flushed)
  expect(editor.getMarkdown()).toContain('External body')
  expect(files.get(PATH)).toBe(latest)
  expect(write).not.toHaveBeenCalled()
})

test('an edit after a clean flush snapshot remains pending for the next flush', async () => {
  open('---\nstatus: todo\n---\n\nOriginal\n')
  const editor = ((await editorBox()) as WithEditor).editor
  const latest = '---\nstatus: doing\n---\n\nOriginal\n'
  const read = deferred<string>()
  readOverride = () => read.promise
  changeOnDisk(latest, '2026-10-23T10:00:05Z')
  const cleanFlush = flushAllBuffers()
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local'))
  read.resolve(latest)
  await act(() => cleanFlush)
  expect(write).not.toHaveBeenCalled()
  await act(() => flushAllBuffers())
  expect(files.get(PATH)).toContain('status: doing')
  expect(files.get(PATH)).toContain('local')
})

test('the commit tidy leaves the caret, and the space before it, where they are', async () => {
  open('# Plan\n\nAlpha\n\nBeta\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => {
    editor
      .chain()
      .setTextSelection(textPos(editor, 'Alpha', 5))
      .insertContent(' hello ')
      .run()
  })
  const caret = editor.state.selection.from
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1), { timeout: 2000 })
  const saved = files.get(PATH)!
  const tidied = normalizeText(saved, PATH, [])
  expect(tidied).not.toBe(saved)
  changeOnDisk(tidied, '2026-10-23T10:00:05Z')

  await act(() => new Promise((resolve) => setTimeout(resolve, 800)))
  expect(editor.state.selection.from).toBe(caret)
  expect(editor.state.selection.$from.parent.textContent).toBe('Alpha hello ')
  expect(write).toHaveBeenCalledTimes(1)
})

test('flush retries a rejected autosave and propagates a persistent write failure', async () => {
  open('# Plan\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => editor.commands.insertContent('draft'))
  write.mockRejectedValueOnce(new Error('offline'))
  await act(() => new Promise((resolve) => setTimeout(resolve, 650)))
  expect(write).toHaveBeenCalledTimes(1)
  write.mockRejectedValueOnce(new Error('still offline'))
  await expect(act(() => flushAllBuffers())).rejects.toMatchObject({
    cause: { message: 'still offline' },
  })
  expect(write).toHaveBeenCalledTimes(2)
})

test('flush waits for an in-flight autosave then writes an undo to the saved baseline', async () => {
  files.set(PATH, '# Plan\n\nO\n')
  open('# Plan\n\nO\n')
  const editor = ((await editorBox()) as WithEditor).editor
  let release!: () => void
  write.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, 'A'))
  await act(() => new Promise((resolve) => setTimeout(resolve, 650)))
  expect(write).toHaveBeenCalledTimes(1)
  act(() => editor.commands.undo())
  let flushed = false
  const pending = act(async () => {
    await flushAllBuffers()
    flushed = true
  })
  const concurrent = flushAllBuffers()
  expect(flushed).toBe(false)
  release()
  await pending
  await concurrent
  expect(write).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ text: '# Plan\n\nO\n' }))
})

test('a duplicate queued snapshot cannot mark newer edits as clean', async () => {
  open('# Plan\n\nOriginal\n')
  const editor = ((await editorBox()) as WithEditor).editor
  const pending = deferred<void>()
  write.mockImplementationOnce(() => pending.promise)
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' first'))
  const first = flushAllBuffers()
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  const duplicate = flushAllBuffers()
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' newer'))
  pending.resolve()
  await act(async () => {
    await first
    await duplicate
  })
  await act(() => flushAllBuffers())
  expect(files.get(PATH)).toContain('newer')
})

test('a save freeze blocks document commands while allowing external reloads', async () => {
  open('# Plan\n\nO\n')
  const editor = ((await editorBox()) as WithEditor).editor
  const release = freezeBuffers()
  try {
    expect(editor.isEditable).toBe(false)
    act(() => editor.commands.insertContentAt(editor.state.doc.content.size, 'ghost'))
    expect(editor.getMarkdown()).not.toContain('ghost')
    changeOnDisk('# Plan\n\nExternal\n', '2026-10-23T10:00:06Z')
    await waitFor(() => expect(editor.getMarkdown()).toContain('External'))
    await act(() => flushAllBuffers())
    expect(write).not.toHaveBeenCalled()
  } finally {
    act(() => release())
  }
  expect(editor.isEditable).toBe(true)
})

test('a captured document write survives unmount and is followed by an undo snapshot', async () => {
  files.set(PATH, '# Plan\n\nO\n')
  const view = open('# Plan\n\nO\n')
  const editor = ((await editorBox()) as WithEditor).editor
  let release!: () => void
  write.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, 'A'))
  await act(() => new Promise((resolve) => setTimeout(resolve, 650)))
  expect(write).toHaveBeenCalledTimes(1)
  act(() => editor.commands.undo())
  const pending = act(() => flushAllBuffers())
  view.unmount()
  release()
  await pending
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ text: '# Plan\n\nO\n' }))
})

test('a flush writes a pending edit at once, and a rename after it writes nothing to the old path', async () => {
  const view = open('# Plan\n\nAlpha\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => {
    editor
      .chain()
      .setTextSelection(textPos(editor, 'Alpha', 5))
      .insertContent(' beta')
      .run()
  })
  await act(() => flushAllBuffers())
  expect(write).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: PATH, text: '# Plan\n\nAlpha beta\n' }),
  )

  const moved = 'notes/Renamed.md'
  files.set(moved, files.get(PATH)!)
  files.delete(PATH)
  view.rerender(
    <Provider store={store}>
      <DocumentView path={moved} onOpen={() => undefined} />
    </Provider>,
  )
  await screen.findByRole('textbox', { name: 'Renamed document' })
  await act(() => new Promise((resolve) => setTimeout(resolve, 800)))
  expect(write).toHaveBeenCalledTimes(1)
  expect(files.has(PATH)).toBe(false)
})

test.each(['mtime', 'content'])(
  'Vim-enabled clean external reload replaces the document without replacing its editor (%s)',
  async (evidence) => {
    store.set(vimCodeEditingAtom, true)
    open('# Plan\\n\\nOriginal\\n')
    const box = await editorBox()
    const editor = (box as WithEditor).editor
    const external = '# Plan\\n\\nExternal clean body\\n'
    changeOnDisk(
      external,
      evidence === 'content'
        ? store.get(snapshotAtom).docs.find((doc) => doc.path === PATH)!.updatedAt
        : '2026-10-23T10:00:05Z',
      evidence === 'content' ? 'changed-content' : undefined,
    )
    await waitFor(() => expect(editor.getMarkdown()).toContain('External clean body'))
    expect(editor.getMarkdown()).not.toContain('Original')
    expect((await editorBox()) as WithEditor).toBe(box)
    expect(box).toHaveAttribute('data-vim-mode', 'normal')
    expect(write).not.toHaveBeenCalled()
  },
)

test.each(['mtime', 'content'])(
  'Vim-enabled dirty text preserves overlapping external edits as conflicts (%s)',
  async (evidence) => {
    store.set(vimCodeEditingAtom, true)
    open('# Plan\\n\\nOriginal\\n')
    const box = await editorBox()
    const editor = (box as WithEditor).editor
    box.focus()
    act(() => fireEvent.keyDown(box, { key: 'l' }))
    act(() => fireEvent.keyDown(box, { key: 'i' }))
    act(() => editor.commands.insertContent(' local'))
    act(() => fireEvent.keyDown(box, { key: 'Escape' }))
    const external = '# Plan\\n\\nExternal body\\n'
    changeOnDisk(
      external,
      evidence === 'content'
        ? store.get(snapshotAtom).docs.find((doc) => doc.path === PATH)!.updatedAt
        : '2026-10-23T10:00:05Z',
      evidence === 'content' ? 'changed-content' : undefined,
    )
    await act(async () => Promise.resolve())
    expect(editor.getMarkdown()).toContain('local')
    expect(editor.getMarkdown()).toContain('External body')
    expect(editor.getMarkdown()).toContain('<<<<<<< local')
    expect((await editorBox()) as WithEditor).toBe(box)
    act(() => editor.commands.undo())
    expect(editor.getMarkdown()).toContain('<<<<<<< local')
  },
)

test('a change on disk keeps the caret in its place, and is not undoable', async () => {
  open('# Plan\n\nAlpha\n\nBeta\n')
  const editor = ((await editorBox()) as WithEditor).editor
  act(() => {
    editor.commands.setTextSelection(textPos(editor, 'Alpha', 2))
  })

  changeOnDisk('# Plan\n\nAlpha\n\nBeta gamma\n', '2026-10-23T10:00:05Z')
  await waitFor(() => expect(editor.state.doc.textContent).toContain('Beta gamma'))

  const { $from } = editor.state.selection
  expect($from.parent.textContent).toBe('Alpha')
  expect($from.parentOffset).toBe(2)

  act(() => {
    editor.commands.undo()
  })
  expect(editor.state.doc.textContent).toContain('Beta gamma')
  expect(write).not.toHaveBeenCalled()
})

async function selectForAskAi(words: string, label = 'AI') {
  const box = await editorBox()
  const editor = (box as HTMLElement & { editor: import('@tiptap/react').Editor }).editor
  let from = -1
  editor.state.doc.descendants((node, pos) => {
    if (from === -1 && node.isText && node.text!.includes(words)) {
      from = pos + node.text!.indexOf(words)
    }
  })
  act(() => {
    editor
      .chain()
      .focus()
      .setTextSelection({ from, to: from + words.length })
      .run()
  })
  const selected = () =>
    editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)
  return { editor, selected, askAi: await screen.findByRole('button', { name: `Ask ${label}` }) }
}

test.each([
  ['codex', 'Codex'],
  ['pi', 'Pi'],
  ['claude', 'Custom Agent'],
] as const)('format bubble names the configured %s provider', async (provider, label) => {
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: provider, warnings: [] },
  })
  providers.mockResolvedValue([{ id: provider, label }])
  open('Ship the beta.\\n')
  const { askAi } = await selectForAskAi('Ship the beta', label)
  expect(askAi).toHaveAttribute('aria-label', `Ask ${label}`)
  expect(askAi).toHaveTextContent(`Ask ${label}`)
})

test('custom instruction close restores focus only while its editor is mounted', async () => {
  const user = userEvent.setup()
  open('Ship the beta.\\n')
  const { editor, askAi } = await selectForAskAi('Ship the beta')
  const focus = vi.spyOn(editor.view, 'focus')
  act(() => editor.view.focus())

  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Custom instruction…' }))
  expect(await screen.findByRole('textbox', { name: 'What should the agent do?' })).toHaveFocus()
  focus.mockClear()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(editor.view.hasFocus()).toBe(true))
  expect(focus).toHaveBeenCalled()

  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Custom instruction…' }))
  expect(await screen.findByRole('textbox', { name: 'What should the agent do?' })).toHaveFocus()
  focus.mockClear()
  act(() => editor.unmount())
  await user.keyboard('{Escape}')
  expect(focus).not.toHaveBeenCalled()
})

test("Ask AI's own instruction rewrites only the passage selected when it opened", async () => {
  const user = userEvent.setup()
  open('# Plan\n\nShip the beta on Friday.\n\nKeep this line.\n')
  const { editor, selected, askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  expect(await screen.findByRole('menuitem', { name: 'Improve writing' })).toBeInTheDocument()
  await user.click(screen.getByRole('menuitem', { name: 'Custom instruction…' }))

  const prompt = await screen.findByRole('textbox', { name: 'What should the agent do?' })
  await waitFor(() => expect(prompt).toHaveFocus())
  expect(selected()).toBe('Ship the beta')
  let keep = -1
  editor.state.doc.descendants((node, pos) => {
    if (keep === -1 && node.isText && node.text!.startsWith('Keep this line')) keep = pos
  })
  act(() => {
    editor.commands.setTextSelection({ from: keep, to: keep + 'Keep this line'.length })
  })
  expect(selected()).toBe('Keep this line')
  await user.paste('Translate it into Danish')
  await user.keyboard('{Enter}')

  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(expect.objectContaining({ name: 'agent.launch' })),
  )
  const launch = JSON.parse(cap.mock.calls[0]![0].paramsJson)
  expect(launch.prompt).toContain('<passage>\nShip the beta\n</passage>')
  expect(launch.prompt).not.toContain('Keep this line')
  expect(launch.prompt).toContain('Translate it into Danish')
  expect(launch.prompt).toContain('change nothing else in the document')
  expect(launch.allow).toEqual([
    'Read(./notes/Plan.md)',
    'Edit(./notes/Plan.md)',
    'Write(./notes/Plan.md)',
  ])
  await waitFor(() => expect(editor.isEditable).toBe(false))
})

function openFocused(text: string) {
  files.set(PATH, text)
  store.set(openTabAtom, { kind: 'doc', path: PATH })
  const onOpen = vi.fn()
  render(
    <Provider store={store}>
      <DocumentView path={PATH} onOpen={onOpen} />
    </Provider>,
  )
  return onOpen
}

async function createVaultApp() {
  const user = userEvent.setup()
  await editorBox()
  await user.click(screen.getByRole('button', { name: 'Document actions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Create vault app' }))
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(expect.objectContaining({ name: 'agent.scoped' })),
  )
  return JSON.parse(cap.mock.calls.find(([c]) => c.name === 'agent.scoped')![0].paramsJson)
}

const NOW = '2026-10-30T10:00:00Z'

function appWritten(app: string) {
  act(() =>
    store.set(snapshotAtom, (s) => ({
      ...s,
      files: [
        ...s.files,
        { path: `${app}/index.html`, updatedAt: NOW },
        { path: `${app}/app.yaml`, updatedAt: NOW },
      ],
    })),
  )
}

test('Create vault app runs on Claude Code as a session, and opens the app beside the note', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(name === 'agent.scoped' ? { ok: true, sessionId: 'abc12345' } : { ok: true }),
  )
  const onOpen = openFocused('# Plan\n')
  const job = await createVaultApp()
  expect(job).toMatchObject({
    provider: 'claude',
    model: 'claude-sonnet-5-5',
    scope: { read: [PATH], write: ['notes/Plan.app/**'] },
  })
  expect(job.prompt).toContain('`notes/Plan.app`')
  expect(job.system).not.toMatch(/nobody is watching/i)
  expect(screen.queryByText(/artifact/i)).toBeNull()
  expect(await editorBox()).toHaveAttribute('contenteditable', 'true')

  act(() => store.set(sessions, [{ id: 'abc12345', name: '', state: 'working' }]))
  expect(await screen.findByText('Creating the vault app…')).toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open session' }))
  expect(shown).toHaveBeenCalledWith({ session: 'abc12345', live: true })
  act(() => store.set(sessions, [{ id: 'abc12345', name: '', state: 'idle' }]))
  expect(await screen.findByText('Waiting for you in Agents')).toBeInTheDocument()
  expect(onOpen).not.toHaveBeenCalled()
  appWritten('notes/Plan.app')
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('notes/Plan.app'))
})

test('Create vault app runs on Codex when it is the default, under a free name', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped' ? { ok: true, sessionId: 'p0123456789ab' } : { ok: true },
    ),
  )
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'codex', warnings: [] },
  })
  store.set(snapshotAtom, (s) => ({
    ...s,
    dirs: ['notes', 'notes/Plan.app', 'notes/Plan Artifact.app'],
  }))
  const onOpen = openFocused('# Plan\n')
  const job = await createVaultApp()
  expect(job.provider).toBe('codex')
  expect(job.model).toBeUndefined()
  expect(job.scope.write).toEqual(['notes/Plan 2.app/**'])

  act(() => store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'working' }]))
  appWritten('notes/Plan 2.app')
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('notes/Plan 2.app'))
})

test('a partial fenced copy stays visible when the app is ready', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped' ? { ok: true, sessionId: 'p0123456789ab' } : { ok: true },
    ),
  )
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'codex', warnings: [] },
  })
  const onOpen = openFocused('# Plan\n')
  await createVaultApp()
  act(() =>
    store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'working', copying: true }]),
  )
  appWritten('notes/Plan.app')
  expect(onOpen).not.toHaveBeenCalled()
  const warning = 'Holi left out notes/Plan.app/assets/logo.png.'
  act(() =>
    store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'idle', message: warning }]),
  )
  expect(await screen.findByText(`The vault app is ready. ${warning}`)).toBeInTheDocument()
  expect(onOpen).not.toHaveBeenCalled()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open' }))
  expect(onOpen).toHaveBeenCalledWith('notes/Plan.app')
})

test('a final copy failure reappears on the document after its ready app was opened', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped' ? { ok: true, sessionId: 'p0123456789ab' } : { ok: true },
    ),
  )
  files.set(PATH, '# Plan\n')
  store.set(openTabAtom, { kind: 'doc', path: PATH })
  const onOpen = vi.fn()
  const mount = () =>
    render(
      <Provider store={store}>
        <DocumentView path={PATH} onOpen={onOpen} />
      </Provider>,
    )
  const first = mount()
  await createVaultApp()
  act(() => store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'working' }]))
  appWritten('notes/Plan.app')
  await waitFor(() => expect(onOpen).toHaveBeenCalledOnce())
  expect(screen.queryByText('The vault app is ready')).not.toBeInTheDocument()
  first.unmount()
  act(() =>
    store.set(sessions, [
      {
        id: 'p0123456789ab',
        name: '',
        state: 'idle',
        closed: true,
        outcome: 'failed',
        error: 'Holi could not copy back the final changes.',
      },
    ]),
  )
  mount()
  expect(await screen.findByText('Holi could not copy back the final changes.')).toBeInTheDocument()
  expect(onOpen).toHaveBeenCalledOnce()
})

test('a late partial copy warning reappears after the ready app was opened', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped' ? { ok: true, sessionId: 'p0123456789ab' } : { ok: true },
    ),
  )
  const onOpen = openFocused('# Plan\n')
  await createVaultApp()
  act(() => store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'working' }]))
  appWritten('notes/Plan.app')
  await waitFor(() => expect(onOpen).toHaveBeenCalledOnce())
  const warning = 'Holi left out notes/Plan.app/assets/logo.png.'
  act(() =>
    store.set(sessions, [
      { id: 'p0123456789ab', name: '', state: 'idle', closed: true, message: warning },
    ]),
  )
  expect(await screen.findByText(`The vault app is ready. ${warning}`)).toBeInTheDocument()
  expect(onOpen).toHaveBeenCalledOnce()
})

test('a failed fenced turn can recover in the same session', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped' ? { ok: true, sessionId: 'p0123456789ab' } : { ok: true },
    ),
  )
  const onOpen = openFocused('# Plan\n')
  await createVaultApp()
  act(() =>
    store.set(sessions, [
      { id: 'p0123456789ab', name: '', state: 'idle', outcome: 'failed', error: 'Copy failed.' },
    ]),
  )
  expect(await screen.findByText('Copy failed.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Open session' })).toBeInTheDocument()
  act(() => store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'working' }]))
  expect(await screen.findByText('Creating the vault app…')).toBeInTheDocument()
  act(() =>
    store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'working', copying: true }]),
  )
  appWritten('notes/Plan.app')
  expect(onOpen).not.toHaveBeenCalled()
  act(() => store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'idle' }]))
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('notes/Plan.app'))
})

test("a vault app's failure shows in the run's pill, and nothing opens", async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped'
        ? { ok: false, message: 'Codex cannot run a session fenced to what it may touch.' }
        : { ok: true },
    ),
  )
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'codex', warnings: [] },
  })
  const onOpen = openFocused('# Plan\n')
  await createVaultApp()
  expect(
    await screen.findByText('Codex cannot run a session fenced to what it may touch.'),
  ).toBeInTheDocument()
  expect(onOpen).not.toHaveBeenCalled()
})

test('a vault app Claude Code would not start says why in the pill', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped'
        ? { ok: false, message: 'This folder is not trusted by Claude Code.' }
        : { ok: true },
    ),
  )
  const onOpen = openFocused('# Plan\n')
  await createVaultApp()
  expect(await screen.findByText('This folder is not trusted by Claude Code.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Trust in Claude Code' })).toBeInTheDocument()
  expect(onOpen).not.toHaveBeenCalled()
})

test('a vault app made while another tab is in front waits on Open', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(name === 'agent.scoped' ? { ok: true, sessionId: 'abc12345' } : { ok: true }),
  )
  const onOpen = openFocused('# Plan\n')
  await createVaultApp()
  act(() => store.set(sessions, [{ id: 'abc12345', name: '', state: 'working' }]))
  act(() => store.set(openTabAtom, { kind: 'doc', path: 'notes/Other.md' }))
  act(() => store.set(sessions, []))
  appWritten('notes/Plan.app')
  const openButton = await screen.findByRole('button', { name: 'Open' })
  expect(screen.getByText('The vault app is ready')).toBeInTheDocument()
  expect(onOpen).not.toHaveBeenCalled()
  await userEvent.setup().click(openButton)
  expect(onOpen).toHaveBeenCalledWith('notes/Plan.app')
})

test("cancelling Ask AI's own instruction starts nothing and keeps the selection", async () => {
  const user = userEvent.setup()
  open('# Plan\n\nShip the beta on Friday.\n')
  const { editor, selected, askAi } = await selectForAskAi('Ship the beta')
  const before = editor.getMarkdown()
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Custom instruction…' }))
  const prompt = await screen.findByRole('textbox', { name: 'What should the agent do?' })
  await waitFor(() => expect(prompt).toHaveFocus())
  await user.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  await user.type(prompt, 'Make it formal{Escape}')

  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'What should the agent do?' })).toBeNull(),
  )
  expect(cap).not.toHaveBeenCalled()
  expect(editor.getMarkdown()).toBe(before)
  expect(selected()).toBe('Ship the beta')
})

test("Ask AI's rewrite commands read as one group, and Start chat comes after them", async () => {
  const user = userEvent.setup()
  store.set(installedPluginsAtom, [
    {
      info: { id: 'agent-stand-in', label: 'Agent', default: true },
      agentsSlot: { start: atom(null, () => Promise.resolve({ ok: true as const })) },
    },
  ] as never)
  open('# Plan\n\nShip the beta on Friday.\n')
  const { askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  const menu = await screen.findByRole('menu')
  const rewrite = within(menu).getByRole('group')
  expect(within(rewrite).getByText('Rewrite the selection')).toBeInTheDocument()
  expect(within(rewrite).getByRole('menuitem', { name: 'Custom instruction…' })).toBeInTheDocument()
  const rows = [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) =>
    el.getAttribute('role') === 'separator' ? '---' : el.textContent,
  )
  expect(rows).toEqual([
    'Improve writing',
    'Fix spelling and grammar',
    'Simplify',
    'Make shorter',
    'Custom instruction…',
    'Add to batch…',
    '---',
    'Start chat',
  ])
})

test('cancelling a batch instruction queues nothing and starts no run', async () => {
  const user = userEvent.setup()
  open('Ship the beta.\n')
  const { askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  const instruction = await screen.findByRole('textbox', { name: 'What should the agent do?' })
  await user.type(instruction, 'Make it clearer{Escape}')

  expect(screen.queryByRole('textbox', { name: /Request for target/ })).not.toBeInTheDocument()
  expect(cap).not.toHaveBeenCalled()
})

test('the batch overlay edits and removes queued requests without starting a run', async () => {
  const user = userEvent.setup()
  open('Ship the beta.\n')
  const { selected, askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Make it clearer',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  expect(selected()).toBe('Ship the beta')
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue(
    'Make it clearer',
  )
  expect(cap).not.toHaveBeenCalled()

  await user.click(screen.getByRole('button', { name: 'Batch (1)' }))
  const dialog = await screen.findByRole('dialog', { name: 'Rewrite batch (1)' })
  const instruction = within(dialog).getByRole('textbox', { name: 'Request for target 1' })
  await user.clear(instruction)
  await user.type(instruction, 'Make it concise')
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Rewrite batch (1)' })).toBeNull(),
  )
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue(
    'Make it concise',
  )

  await user.click(screen.getByRole('button', { name: 'Batch (1)' }))
  await user.click(
    within(await screen.findByRole('dialog', { name: 'Rewrite batch (1)' })).getByRole('button', {
      name: 'Remove',
    }),
  )
  await waitFor(() => expect(screen.queryByRole('button', { name: /Batch \(1\)/ })).toBeNull())
  expect(screen.queryByRole('dialog', { name: 'Rewrite batch (1)' })).toBeNull()
  expect(cap).not.toHaveBeenCalled()
})

test('queued paragraph requests launch together as one rewrite run', async () => {
  const user = userEvent.setup()
  open('# Plan\n\nShip the beta.\n\nKeep the title.\n')
  const { editor, askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Make it clearer')

  let second = -1
  editor.state.doc.descendants((node, pos) => {
    if (second === -1 && node.isText && node.text!.startsWith('Keep the title')) second = pos
  })
  act(() =>
    editor
      .chain()
      .focus()
      .setTextSelection({ from: second, to: second + 'Keep the title'.length })
      .run(),
  )
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 2' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 2' }), 'Shorten it')
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))

  await waitFor(() => expect(cap).toHaveBeenCalledTimes(1))
  const launch = JSON.parse(cap.mock.calls[0]![0].paramsJson)
  expect(launch.prompt).toContain('Make it clearer')
  expect(launch.prompt).toContain('Shorten it')
  expect(launch.prompt).toContain('Exact target: "Ship the beta"')
  expect(launch.prompt).toContain('Exact target: "Keep the title"')
  expect(screen.getByText(/Rewrite batch \(2\)/)).toBeVisible()
})

test('batch instruction follows its original passage after a preceding edit and selection collapse', async () => {
  const user = userEvent.setup()
  open('# Plan\n\nTarget passage.\n\nOther text.\n')
  const { editor, askAi } = await selectForAskAi('Target passage')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  const prompt = await screen.findByRole('textbox', { name: 'What should the agent do?' })
  await user.type(prompt, 'Make it clearer')
  act(() => {
    editor.commands.insertContentAt(textPos(editor, 'Target passage') - 1, 'New intro.\n\n')
    editor.commands.setTextSelection(textPos(editor, 'Other text'))
  })
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue(
    'Make it clearer',
  )
  await user.click(screen.getByRole('button', { name: 'Batch (1)' }))
  await user.click(await screen.findByRole('button', { name: 'Submit batch' }))
  await waitFor(() => expect(cap).toHaveBeenCalledOnce())
  expect(JSON.parse(cap.mock.calls[0]![0].paramsJson).prompt).toContain(
    'Exact target: "Target passage"',
  )
})

test('a changed duplicate passage keeps its batch prompt and refuses repeated confirmation', async () => {
  const user = userEvent.setup()
  open('Repeat this paragraph.\n\nRepeat this paragraph.\n')
  const { editor, askAi } = await selectForAskAi('Repeat this paragraph')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  const prompt = await screen.findByRole('textbox', { name: 'What should the agent do?' })
  await user.type(prompt, 'Keep my instruction')
  changeOnDisk('Repeat this paragraph.\n', '2026-10-23T10:02:00Z')
  await waitFor(() => expect(editor.getText().match(/Repeat this paragraph/g)).toHaveLength(1))
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('passage changed')
  expect(screen.getByRole('textbox', { name: 'What should the agent do?' })).toHaveValue(
    'Keep my instruction',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  expect(screen.getByRole('textbox', { name: 'What should the agent do?' })).toHaveValue(
    'Keep my instruction',
  )
  expect(cap).not.toHaveBeenCalled()
  expect(screen.queryByRole('textbox', { name: 'Request for target 1' })).not.toBeInTheDocument()
})

test('external deletion of a duplicate paragraph requires explicit target reselection', async () => {
  const user = userEvent.setup()
  open('Repeat this paragraph.\n\nRepeat this paragraph.\n')
  const { askAi } = await selectForAskAi('Repeat this paragraph')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Improve')

  changeOnDisk('Repeat this paragraph.\n', '2026-10-23T10:01:00Z')

  expect(await screen.findByText('Target changed; reselect')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Submit batch' })).toBeDisabled()
  expect(cap).not.toHaveBeenCalled()
})

test('duplicate rewrite targets carry distinct saved-document locations', async () => {
  const user = userEvent.setup()
  open('# Plan\n\nRepeat this paragraph.\n\nRepeat this paragraph.\n')
  const sharedEditor = ((await editorBox()) as WithEditor).editor
  const heading = sharedEditor.state.doc.child(0)
  const repeated = sharedEditor.state.doc.child(1)
  act(() =>
    sharedEditor.view.dispatch(
      sharedEditor.state.tr.replaceWith(0, sharedEditor.state.doc.content.size, [
        heading,
        repeated,
        repeated,
      ]),
    ),
  )
  expect(sharedEditor.state.doc.child(1)).toBe(sharedEditor.state.doc.child(2))
  const { editor, askAi } = await selectForAskAi('Repeat this paragraph')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'First')

  let second = -1
  let occurrences = 0
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text!.includes('Repeat this paragraph') && ++occurrences === 2)
      second = pos + node.text!.indexOf('Repeat this paragraph')
  })
  const targetLength = 'Repeat this paragraph'.length
  act(() =>
    editor
      .chain()
      .focus()
      .setTextSelection({ from: second, to: second + targetLength })
      .run(),
  )
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 2' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 2' }), 'Second')
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))

  await waitFor(() => expect(cap).toHaveBeenCalledOnce())
  const launch = JSON.parse(cap.mock.calls[0]![0].paramsJson)
  expect(launch.prompt).toContain(`document=\"${PATH}\" body-block=\"2\"`)
  expect(launch.prompt).toContain(`document=\"${PATH}\" body-block=\"3\"`)
  expect(launch.prompt).toContain('Prefix in target block: ""')
  expect(launch.prompt).toContain('Suffix in target block: "."')
  expect(launch.prompt).toContain('identical-block-occurrence=\"1\"')
  expect(launch.prompt).toContain('identical-block-occurrence=\"2\"')
  expect(launch.prompt).toContain('Previous block: "Plan"')
  expect(launch.prompt).toContain('Exact target: "Repeat this paragraph"')
})

test('batch submission locks queue changes and refuses a changed revision after deferred save', async () => {
  const user = userEvent.setup()
  const pending = deferred<void>()
  open('Repeat this paragraph.\n\nAnother paragraph.\n')
  const { editor, askAi } = await selectForAskAi('Repeat this paragraph')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Improve')
  write.mockImplementationOnce(() => pending.promise)
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' unsaved change'))
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  await waitFor(() => expect(write).toHaveBeenCalledOnce())
  const remove = screen.getAllByRole('button', { name: 'Remove' })[0]!
  expect(remove).toBeDisabled()
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  expect(cap).not.toHaveBeenCalled()
  expect(editor.isEditable).toBe(false)
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' blocked edit'))
  expect(editor.getMarkdown()).not.toContain('blocked edit')
  act(() =>
    editor.view.dispatch(
      editor.state.tr
        .insertText(' external change', editor.state.doc.content.size - 1)
        .setMeta('preventUpdate', true)
        .setMeta('externalDocumentReload', true),
    ),
  )

  await act(async () => pending.resolve())
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled())
  expect(cap).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue('Improve')
  expect(editor.isEditable).toBe(true)
  expect(screen.getByRole('alert')).toHaveTextContent('document changed')
})

test('disposed document cannot launch a batch after its deferred save', async () => {
  const user = userEvent.setup()
  const pending = deferred<void>()
  const view = open('Repeat this paragraph.\n')
  const { editor, askAi } = await selectForAskAi('Repeat this paragraph')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Request for target 1' }), {
    target: { value: 'Improve' },
  })
  write.mockImplementationOnce(() => pending.promise)
  act(() => editor.commands.insertContent(' changed'))
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  await waitFor(() => expect(write).toHaveBeenCalledOnce())

  act(() => view.unmount())
  await act(async () => pending.resolve())

  expect(cap).not.toHaveBeenCalled()
})

test('batch save and launch failures preserve requests and release the submission lock', async () => {
  const user = userEvent.setup()
  open('Repeat this paragraph.\n')
  const { askAi } = await selectForAskAi('Repeat this paragraph')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Improve')

  write.mockRejectedValueOnce(new Error('save failed'))
  act(() =>
    (
      screen.getByRole('textbox', { name: 'Plan document' }) as WithEditor
    ).editor.commands.insertContent(' dirty'),
  )
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled())
  expect(cap).not.toHaveBeenCalled()

  cap.mockImplementationOnce(() => Promise.resolve({ ok: false, message: 'launch failed' }))
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled())
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue('Improve')
})

test('Start chat opens a new session beside the document, the passage as its context', async () => {
  const user = userEvent.setup()
  const started: ConversationStart[] = []
  store.set(installedPluginsAtom, [
    {
      info: { id: 'agent-stand-in', label: 'Agent', default: true },
      agentsSlot: {
        start: atom(null, (_get, _set, args: ConversationStart) => {
          started.push(args)
          return Promise.resolve({ ok: true as const })
        }),
      },
    },
  ] as never)
  open('# Plan\n\nShip the beta on Friday.\n\nKeep this line.\n')
  const { editor, askAi } = await selectForAskAi('Ship the beta')
  const before = editor.getMarkdown()
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Start chat' }))

  await waitFor(() => expect(started).toHaveLength(1))
  expect(started[0]).toEqual({
    text: '',
    context: [{ kind: 'passage', path: PATH, text: 'Ship the beta' }],
    beside: true,
  })
  expect(cap).not.toHaveBeenCalled()
  expect(editor.isEditable).toBe(true)
  expect(editor.getMarkdown()).toBe(before)
})

test("Create vault app waits until this machine's agent is read", async () => {
  const user = userEvent.setup()
  store.set(vaultSettingsAtom, null)
  openFocused('# Plan\n')
  await editorBox()
  await user.click(screen.getByRole('button', { name: 'Document actions' }))
  expect(await screen.findByRole('menuitem', { name: 'Create vault app' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(cap).not.toHaveBeenCalled()
})

test('Stop while a vault app is starting stops the session the start returns', async () => {
  let started!: (r: { ok: true; sessionId: string }) => void
  cap.mockImplementation(({ name }: { name: string }) =>
    name === 'agent.scoped'
      ? new Promise((r) => (started = r))
      : Promise.resolve(name === 'agent.providers' ? [] : { ok: true }),
  )
  openFocused('# Plan\n')
  await createVaultApp()
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Stop' }))
  expect(await screen.findByText('Stopped')).toBeInTheDocument()
  expect(cap).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'agent.stop' }))
  await act(async () => started({ ok: true, sessionId: 'p0123456789ab' }))
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'agent.stop',
        paramsJson: JSON.stringify({ id: 'p0123456789ab' }),
      }),
    ),
  )
  expect(screen.getByText('Stopped')).toBeInTheDocument()
})

test('persisted merge markers are automatically resolved through the agent capability', async () => {
  const marked = '<<<<<<< local\nours\n=======\ntheirs\n>>>>>>> incoming'
  const resolved = 'resolved text'
  cap.mockImplementation(async ({ name }: { name: string }) =>
    name === 'agent.merge' ? { text: resolved } : { ok: true },
  )
  open(marked)
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(expect.objectContaining({ name: 'agent.merge' })),
  )
  await waitFor(() => expect(files.get(PATH)?.trimEnd()).toBe(resolved))
  expect(await editorBox()).toHaveTextContent(resolved)
})

test('Stop on a vault app wins over its app landing after it', async () => {
  cap.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve(
      name === 'agent.scoped' ? { ok: true, sessionId: 'p0123456789ab' } : { ok: true },
    ),
  )
  const onOpen = openFocused('# Plan\n')
  await createVaultApp()
  act(() => store.set(sessions, [{ id: 'p0123456789ab', name: '', state: 'working' }]))
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Stop' }))
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(expect.objectContaining({ name: 'agent.stop' })),
  )
  act(() => store.set(sessions, []))
  appWritten('notes/Plan.app')
  expect(await screen.findByText('Stopped')).toBeInTheDocument()
  expect(onOpen).not.toHaveBeenCalled()
})

test.each(['completed', 'failed', 'aborted'] as const)(
  'a submitted batch locks the editor until the session is %s',
  async (outcome) => {
    const user = userEvent.setup()
    open('Ship the beta.\n')
    const { editor, askAi } = await selectForAskAi('Ship the beta')
    await user.click(askAi)
    await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
    await user.type(
      await screen.findByRole('textbox', { name: 'What should the agent do?' }),
      'Apply the requested change',
    )
    await user.click(screen.getByRole('button', { name: 'Add to batch' }))
    await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
    await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Improve')
    expect(editor.isEditable).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Submit batch' }))
    await waitFor(() => expect(cap).toHaveBeenCalledOnce())
    await waitFor(() => expect(editor.isEditable).toBe(false))
    expect(screen.queryByRole('textbox', { name: 'Request for target 1' })).not.toBeInTheDocument()
    act(() => store.set(sessions, [{ id: 'abc12345', name: 'Batch', state: 'idle', outcome }]))
    await waitFor(() => expect(editor.isEditable).toBe(true))
  },
)

test('stopping a submitted batch unlocks its document', async () => {
  const user = userEvent.setup()
  open('Ship the beta.\n')
  const { editor, askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Improve')
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  const stop = await screen.findByRole('button', { name: 'Stop' })
  expect(editor.isEditable).toBe(false)
  await user.click(stop)
  await waitFor(() => expect(editor.isEditable).toBe(true))
  expect(screen.getByText('Stopped')).toBeVisible()
})

test('duplicate text blocks cannot be added to the batch selection', async () => {
  const user = userEvent.setup()
  open('Repeat this paragraph.\n')
  const editor = ((await editorBox()) as WithEditor).editor
  let first = -1
  editor.state.doc.descendants((node, pos) => {
    if (first === -1 && node.isText && node.text!.includes('Repeat this paragraph')) first = pos
  })
  act(() =>
    editor.commands.setTextSelection({ from: first, to: first + 'Repeat this paragraph'.length }),
  )
  const target = selectionBlockTarget(editor.state)!
  act(() => editor.view.dispatch(duplicateBlock(editor.state, target)!))
  expect(editor.state.doc.child(0)).toBe(editor.state.doc.child(1))
  let firstText = -1
  let lastEnd = -1
  let occurrences = 0
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text!.includes('Repeat this paragraph')) {
      occurrences += 1
      if (occurrences === 1) firstText = pos + node.text!.indexOf('Repeat this paragraph')
      if (occurrences === 2)
        lastEnd = pos + node.text!.indexOf('Repeat this paragraph') + 'Repeat this paragraph'.length
    }
  })
  act(() => editor.chain().focus().setTextSelection({ from: firstText, to: lastEnd }).run())
  expect(editor.state.selection.$from.before()).not.toBe(editor.state.selection.$to.before())
  const askAi = await screen.findByRole('button', { name: 'Ask AI' })
  await user.click(askAi)
  const add = await screen.findByRole('menuitem', { name: 'Add to batch…' })
  expect(add).toHaveAttribute('aria-disabled', 'true')
  await user.click(add)
  expect(screen.queryByRole('textbox', { name: 'Request for target 1' })).not.toBeInTheDocument()
})

test('stopping during a deferred batch launch unlocks edits and retains requests', async () => {
  const user = userEvent.setup()
  const launch = deferred<{ ok: true; sessionId: string }>()
  cap.mockImplementation(({ name }: { name: string }) =>
    name === 'agent.launch' ? launch.promise : Promise.resolve({ ok: true }),
  )
  open('Ship the beta.\n')
  const { editor, askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Improve')
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(expect.objectContaining({ name: 'agent.launch' })),
  )
  await user.click(await screen.findByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(editor.isEditable).toBe(true))
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled()
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue('Improve')
  await act(async () => launch.resolve({ ok: true, sessionId: 'latebatch123' }))
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'agent.stop',
        paramsJson: JSON.stringify({ id: 'latebatch123' }),
      }),
    ),
  )
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue('Improve')
})

test('a late stopped launch cannot clear or contaminate a retried batch', async () => {
  const user = userEvent.setup()
  const oldLaunch = deferred<{ ok: true; sessionId: string }>()
  const newLaunch = deferred<{ ok: true; sessionId: string }>()
  let launches = 0
  cap.mockImplementation(({ name }: { name: string }) => {
    if (name === 'agent.launch') return ++launches === 1 ? oldLaunch.promise : newLaunch.promise
    return Promise.resolve({ ok: true })
  })
  open('Ship the beta.\n')
  const { editor, askAi } = await selectForAskAi('Ship the beta')
  await user.click(askAi)
  await user.click(await screen.findByRole('menuitem', { name: 'Add to batch…' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'What should the agent do?' }),
    'Apply the requested change',
  )
  await user.click(screen.getByRole('button', { name: 'Add to batch' }))
  await user.clear(screen.getByRole('textbox', { name: 'Request for target 1' }))
  await user.type(screen.getByRole('textbox', { name: 'Request for target 1' }), 'Improve')
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  await waitFor(() => expect(launches).toBe(1))
  await user.click(await screen.findByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(editor.isEditable).toBe(true))
  expect(screen.getByRole('button', { name: 'Submit batch' })).toBeEnabled()
  cap.mockImplementation(({ name }: { name: string }) => {
    if (name === 'agent.launch') return ++launches === 2 ? newLaunch.promise : oldLaunch.promise
    return Promise.resolve({ ok: true })
  })
  await user.click(screen.getByRole('button', { name: 'Submit batch' }))
  await waitFor(() => expect(launches).toBe(2))
  await act(async () => oldLaunch.resolve({ ok: true, sessionId: 'oldbatch123' }))
  await waitFor(() =>
    expect(cap).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'agent.stop',
        paramsJson: JSON.stringify({ id: 'oldbatch123' }),
      }),
    ),
  )
  expect(screen.getByRole('textbox', { name: 'Request for target 1' })).toHaveValue('Improve')
  expect(editor.isEditable).toBe(false)
  expect(screen.getByRole('button', { name: 'Submit batch' })).toBeDisabled()
  await act(async () => newLaunch.resolve({ ok: true, sessionId: 'newbatch123' }))
  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'Request for target 1' })).toBeNull(),
  )
})

test('a displayed note acknowledges installed text, not a dirty skipped reload', async () => {
  store.set(sessionAtom, { login: 'reader' })
  readForDisplay.mockResolvedValue({ text: '# Plan\n', receipt: 'initial' })
  open('# Plan\n')
  const box = await editorBox()
  await waitFor(() =>
    expect(acknowledgeDisplay).toHaveBeenCalledWith({
      remote: 'syv/vault',
      path: PATH,
      receipt: 'initial',
    }),
  )
  const editor = (box as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, 'unsaved local draft'))
  acknowledgeDisplay.mockClear()
  files.set(PATH, '# Remote arrival\n')
  readForDisplay.mockResolvedValue({ text: '# Remote arrival\n', receipt: 'uninstalled' })
  act(() => {
    store.set(historyEpochsAtom, { all: 1, byPath: {} })
    store.set(snapshotAtom, {
      ...emptyVaultSnapshot(),
      docs: [{ path: PATH, kind: 'note', updatedAt: '2026-10-24T10:00:00Z' }],
    } as never)
  })
  await act(async () => {})
  expect(box).toHaveTextContent('unsaved local draft')
  expect(box).toHaveTextContent('Remote arrival')
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('hidden and frozen notes wait for a fresh visible unlocked display', async () => {
  store.set(sessionAtom, { login: 'reader' })
  readForDisplay.mockResolvedValue({ text: '# Plan\n', receipt: 'shown' })
  files.set(PATH, '# Plan\n')
  const draw = (visible: boolean) => (
    <Provider store={store}>
      <DocumentView path={PATH} visible={visible} onOpen={() => undefined} />
    </Provider>
  )
  const view = render(draw(false))
  const box = await editorBox()
  await act(async () => {})
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  view.rerender(draw(true))
  await waitFor(() => expect(acknowledgeDisplay).toHaveBeenCalled())
  acknowledgeDisplay.mockClear()
  let release!: () => void
  act(() => {
    release = freezeBuffers()
  })
  act(() => store.set(historyEpochsAtom, { all: 1, byPath: {} }))
  await act(async () => {})
  expect(box).toHaveAttribute('contenteditable', 'false')
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  act(() => release())
  await waitFor(() => expect(acknowledgeDisplay).toHaveBeenCalled())
})

test('matching body text cannot acknowledge metadata that was not installed', async () => {
  store.set(sessionAtom, { login: 'reader' })
  const first = '---\nteam: first\n---\n\n# Plan\n'
  const next = '---\nteam: second\n---\n\n# Plan\n'
  readForDisplay.mockResolvedValue({ text: next, receipt: 'metadata-revision' })
  open(first)
  await editorBox()
  await userEvent.click(screen.getByRole('button', { name: 'Properties' }))
  expect(await screen.findByRole('button', { name: 'team: first' })).toBeVisible()
  await act(async () => {})
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  files.set(PATH, next)
  act(() =>
    store.set(snapshotAtom, {
      ...emptyVaultSnapshot(),
      docs: [{ path: PATH, kind: 'note', updatedAt: '2026-10-24T10:00:00Z' }],
    } as never),
  )
  expect(await screen.findByRole('button', { name: 'team: second' })).toBeVisible()
  await waitFor(() =>
    expect(acknowledgeDisplay).toHaveBeenCalledWith(
      expect.objectContaining({ receipt: 'metadata-revision' }),
    ),
  )
})

test('a table installed through Markdown parsing acknowledges its original captured revision', async () => {
  store.set(sessionAtom, { login: 'reader' })
  const text = '| Name | Value |\n| --- | --- |\n| Ada | 42 |\n'
  readForDisplay.mockResolvedValue({ text, receipt: 'table' })
  open(text)
  const box = await editorBox()
  expect(within(box).getByRole('cell', { name: 'Ada' })).toBeVisible()
  await waitFor(() =>
    expect(acknowledgeDisplay).toHaveBeenCalledWith(expect.objectContaining({ receipt: 'table' })),
  )
})

test('a hidden failed leave-save reconciles newer metadata before a later flush', async () => {
  const taskPath = 'task.plan.md'
  const initial = '---\nstatus: todo\n---\n\n# Plan\n\nOriginal\n'
  const latest = '---\nstatus: in-progress\n---\n\n# Plan\n\nExternal body\n'
  files.set(taskPath, initial)
  store.set(snapshotAtom, taskSnapshot(initial))
  const draw = (visible: boolean) => (
    <Provider store={store}>
      <DocumentView path={taskPath} visible={visible} onOpen={() => undefined} />
    </Provider>
  )
  const view = render(draw(true))
  const editor = ((await editorBox(taskPath)) as WithEditor).editor
  act(() => editor.commands.insertContentAt(editor.state.doc.content.size, ' local draft'))
  write.mockRejectedValue(new Error('disk full'))
  view.rerender(draw(false))
  await waitFor(() => expect(write).toHaveBeenCalled())
  files.set(taskPath, latest)
  await act(async () => store.set(snapshotAtom, taskSnapshot(latest)))
  write.mockResolvedValue(undefined)
  await act(() => flushAllBuffers())
  expect(files.get(taskPath)).toContain('status: in-progress')
  expect(files.get(taskPath)).toContain('local draft')
  expect(files.get(taskPath)).toContain('External body')
})

test('a displayed document keeps its close-agent robot when the agent pane has focus', async () => {
  files.set(PATH, '# Plan\n')
  store.set(openTabAtom, { kind: 'doc', path: PATH })
  store.set(
    openTabAtom,
    { kind: 'session', owner: 'agent', id: 'session:beside-plan' },
    { beside: true },
  )
  render(
    <Provider store={store}>
      <DocumentView path={PATH} visible focused={false} onOpen={() => undefined} />
    </Provider>,
  )
  const box = await screen.findByRole('textbox', { name: 'Plan document' })
  await userEvent.click(screen.getByRole('button', { name: 'Close document agent' }))
  expect(box).toBeVisible()
  expect(store.get(shellWorkspaceAtom).active).toBe(PATH)
  expect(screen.queryByRole('button', { name: 'Close document agent' })).not.toBeInTheDocument()
})
