import {
  historyList,
  lastStore,
  mdxAcquire,
  mdxCancel,
  mdxCompile,
  mdxCompileModules,
  mdxExecutionState,
  mdxPresentExecution,
  mdxResources,
  mdxStatus,
  read,
  readForDisplay,
  acknowledgeDisplay,
  setup,
  typeInto,
  write,
} from '@/test/file-view-fixture'
import { Provider } from 'jotai'
import { FileView } from '../file-view'
import { beforeEach, expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { act, screen, waitFor } from '@/test/render'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { freezeBuffers } from '@/lib/buffer-registry'
import { snapshotAtom } from '@/state/vaults'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { REMOTE, resourceRig } from '../../../../../../test/fixtures/mdx-router'

beforeEach(() => {
  read.mockResolvedValue('# Draft\n')
  historyList.mockResolvedValue([])
  write.mockResolvedValue(undefined)
  mdxStatus.mockResolvedValue({ trusted: true, identityAvailable: true, context: 'trusted' })
  mdxAcquire.mockResolvedValue({ lease: 'preview-lease' })
  mdxCancel.mockResolvedValue({ ok: true })
  mdxCompile.mockResolvedValue([])
  mdxResources.mockResolvedValue({ generation: 0, pending: [], approved: [] })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
    return new DOMRect(0, 0, 640, 400)
  })
})

const preview = () => userEvent.click(screen.getByRole('tab', { name: 'Preview' }))
const source = () => userEvent.click(screen.getByRole('tab', { name: 'Source' }))
const editor = () => EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-content')!)!
const shown = () => mdxPresentExecution.mock.calls.filter(([intent]) => intent.bounds !== null)
async function open() {
  const result = setup('notes/page.mdx')
  await waitFor(() => expect(document.querySelector('.cm-content')).toHaveTextContent('# Draft'))
  await screen.findByText('Approved')
  return result
}

test('an MDX preview acknowledges its exact source only after native presentation is ready', async () => {
  await open()
  await preview()
  await screen.findByLabelText('Loading preview')
  acknowledgeDisplay.mockClear()
  readForDisplay.mockImplementation(async (input) => ({
    text: '# Draft\n',
    receipt:
      input !== null && typeof input === 'object' && 'mdxExecution' in input
        ? 'mdx-source-receipt'
        : null,
  }))
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  await waitFor(() =>
    expect(acknowledgeDisplay).toHaveBeenCalledWith({
      remote: 'syv-ai/site',
      path: 'notes/page.mdx',
      receipt: 'mdx-source-receipt',
    }),
  )
})

test('loading, failed and obsolete MDX presentations cannot acknowledge a receipt', async () => {
  await open()
  let finishCompile!: (value: {
    diagnostics: []
    artifact: { id: string; generation: number }
  }) => void
  mdxCompileModules.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishCompile = resolve
      }),
  )
  await preview()
  await waitFor(() => expect(finishCompile).toBeDefined())
  acknowledgeDisplay.mockClear()
  await source()
  readForDisplay.mockResolvedValue({ text: '# Draft\n', receipt: 'must-not-ack' })
  await act(async () =>
    finishCompile({
      diagnostics: [],
      artifact: { id: 'obsolete', generation: mdxCompileModules.mock.calls.at(-1)![0].generation },
    }),
  )
  expect(acknowledgeDisplay).not.toHaveBeenCalled()

  mdxExecutionState.mockResolvedValue({ kind: 'error', reason: 'guest' })
  await preview()
  await screen.findByRole('alert')
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('hidden and frozen MDX source cannot acknowledge receipts', async () => {
  const result = await open()
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  acknowledgeDisplay.mockClear()
  await source()
  readForDisplay.mockResolvedValue({ text: '# Draft\n', receipt: 'blocked' })
  const release = freezeBuffers()
  await waitFor(() =>
    expect(document.querySelector('.cm-content')).toHaveAttribute('contenteditable', 'false'),
  )
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  release()
  await waitFor(() =>
    expect(acknowledgeDisplay).toHaveBeenCalledWith(
      expect.objectContaining({
        receipt: 'blocked',
      }),
    ),
  )
  acknowledgeDisplay.mockClear()
  result.rerender(
    <Provider store={lastStore}>
      <FileView path="notes/page.mdx" visible={false} focused={false} />
    </Provider>,
  )
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('a receipt for edited source is not acknowledged against the prior preview', async () => {
  await open()
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  acknowledgeDisplay.mockClear()
  readForDisplay.mockResolvedValue({ text: '# New source\n', receipt: 'new-source-receipt' })
  await act(() => typeInto('# New source\n'))
  await waitFor(() => expect(editor().state.doc.toString()).toBe('# New source\n'))
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('unapproved Source is editable and Preview cannot start executable compilation', async () => {
  mdxStatus.mockResolvedValue({ trusted: false, identityAvailable: true, context: 'unapproved' })
  setup('notes/page.mdx')
  await waitFor(() => expect(document.querySelector('.cm-content')).toHaveTextContent('# Draft'))
  expect(screen.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true')
  await act(() => typeInto('# Edited draft\n'))
  await preview()
  await screen.findByText('Preview is unavailable')
  expect(mdxAcquire).not.toHaveBeenCalled()
  expect(mdxCompileModules).not.toHaveBeenCalled()
  expect(shown()).toHaveLength(0)
  await source()
  expect(editor().state.doc.toString()).toBe('# Edited draft\n')
})

test('failed-save drafts, selection and undo survive Preview without remounting source', async () => {
  await open()
  const original = editor()
  write.mockRejectedValue(new Error('disk full'))
  await act(() => typeInto('# Unsaved draft\n'))
  act(() => original.dispatch({ selection: { anchor: 2, head: 8 } }))
  await waitFor(() => expect(write).toHaveBeenCalled())
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  await source()
  expect(editor()).toBe(original)
  expect(original.state.doc.toString()).toBe('# Unsaved draft\n')
  expect(original.state.selection.main).toMatchObject({ anchor: 2, head: 8 })
  act(() => {
    expect(undo(original)).toBe(true)
  })
  expect(original.state.doc.toString()).toBe('# Draft\n')
})

test('dependency diagnostics and explicit Retry keep source independently editable', async () => {
  await open()
  mdxCompileModules.mockResolvedValue({
    diagnostics: [{ message: 'Missing local dependency', line: 1, column: 1 }],
  })
  await preview()
  expect(await screen.findByRole('alert')).toHaveTextContent('Missing local dependency')
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Missing local dependency')
  expect(shown()).toHaveLength(0)
  await source()
  mdxCompileModules.mockImplementation(async ({ generation }) => ({
    diagnostics: [],
    artifact: { id: 'repaired', generation },
  }))
  await act(() => typeInto('# Repaired\n'))
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  await source()
  expect(editor().state.doc.toString()).toBe('# Repaired\n')
})

test('runtime failure survives layout changes until explicit Retry starts a fresh presentation', async () => {
  await open()
  mdxExecutionState.mockResolvedValue({ kind: 'error', reason: 'guest' })
  await preview()
  await screen.findByRole('alert')
  const failed = shown().at(-1)![0]
  act(() => window.dispatchEvent(new Event('resize')))
  expect(screen.getByRole('alert')).toBeInTheDocument()
  mdxExecutionState.mockResolvedValue({ kind: 'ready' })
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(shown().at(-1)![0].epoch).toBeGreaterThan(failed.epoch))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  await source()
  expect(editor().state.doc.toString()).toBe('# Draft\n')
})

test('an obsolete executable compile cannot publish after returning to Source and editing', async () => {
  await open()
  let finish!: (value: Awaited<ReturnType<typeof mdxCompileModules>>) => void
  mdxCompileModules.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await preview()
  await waitFor(() => expect(finish).toBeDefined())
  const pending = mdxCompileModules.mock.calls.at(-1)![0]
  await source()
  await act(() => typeInto('# New source\n'))
  await act(async () =>
    finish({ diagnostics: [], artifact: { id: 'obsolete', generation: pending.generation } }),
  )
  expect(shown()).toHaveLength(0)
  expect(editor().state.doc.toString()).toBe('# New source\n')
})

test('an empty preview creates no native guest', async () => {
  await open()
  await act(() => typeInto('   \n'))
  await preview()
  await screen.findByText('Nothing to preview')
  expect(shown()).toHaveLength(0)
})

test('clean external reload refreshes preview while a failed-save draft rejects replacement', async () => {
  await open()
  read.mockResolvedValue('# Remote update\n')
  act(() =>
    lastStore.set(snapshotAtom, (old) => ({
      ...old,
      files: [{ path: 'notes/page.mdx', updatedAt: '2' }],
    })),
  )
  await waitFor(() => expect(editor().state.doc.toString()).toBe('# Remote update\n'))
  write.mockRejectedValue(new Error('disk full'))
  await act(() => typeInto('# Local draft\n'))
  read.mockResolvedValue('# Other edit\n')
  act(() =>
    lastStore.set(snapshotAtom, (old) => ({
      ...old,
      files: [{ path: 'notes/page.mdx', updatedAt: '3' }],
    })),
  )
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  expect(mdxCompileModules.mock.calls.at(-1)![0].source).toBe('# Local draft\n')
  await source()
  expect(editor().state.doc.toString()).toBe('# Local draft\n')
})

test('overlay retirement does not wait for startup and reappearance uses a new epoch', async () => {
  await open()
  let finish!: (value: { kind: 'ready' }) => void
  mdxPresentExecution.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  const first = shown().at(-1)![0]
  const overlay = document.createElement('div')
  overlay.setAttribute('role', 'dialog')
  act(() => document.body.append(overlay))
  await waitFor(() =>
    expect(
      mdxPresentExecution.mock.calls.some(
        ([intent]) => intent.epoch === first.epoch && intent.bounds === null,
      ),
    ).toBe(true),
  )
  act(() => overlay.remove())
  await waitFor(() => expect(shown().at(-1)![0].epoch).toBeGreaterThan(first.epoch))
  await act(async () => finish({ kind: 'ready' }))
  await source()
  expect(editor().state.doc.toString()).toBe('# Draft\n')
})

test('late status from an occluded epoch cannot fail its replacement or stall replacement polling', async () => {
  await open()
  let finish!: (value: { kind: 'error'; reason: 'guest' }) => void
  mdxExecutionState.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await preview()
  await waitFor(() => expect(finish).toBeDefined())
  const first = shown().at(-1)![0]
  const overlay = document.createElement('div')
  overlay.setAttribute('role', 'dialog')
  act(() => document.body.append(overlay))
  await screen.findByText('Preview is not visible')
  act(() => overlay.remove())
  await waitFor(() => expect(shown().at(-1)![0].epoch).toBeGreaterThan(first.epoch))
  await waitFor(() => expect(screen.queryByLabelText('Loading preview')).not.toBeInTheDocument())
  await act(async () => finish({ kind: 'error', reason: 'guest' }))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  await source()
  expect(editor().state.doc.toString()).toBe('# Draft\n')
})

test('moving split-member focus preserves the current preview publication and native presentation', async () => {
  const result = await open()
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  const first = shown().at(-1)![0]
  const retained = editor()
  const tree = (focused: boolean) => (
    <Provider store={lastStore}>
      <FileView path="notes/page.mdx" visible focused={focused} />
    </Provider>
  )
  result.rerender(tree(false))
  expect(screen.getByText('Approved')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Revoke MDX trust' })).toBeDisabled()
  result.rerender(tree(true))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Revoke MDX trust' })).toBeEnabled(),
  )
  expect(editor()).toBe(retained)
  expect(shown().at(-1)![0]).toMatchObject({
    lease: first.lease,
    id: first.id,
    generation: first.generation,
    epoch: first.epoch,
  })
  expect(
    mdxPresentExecution.mock.calls.some(
      ([intent]) => intent.epoch === first.epoch && intent.bounds === null,
    ),
  ).toBe(false)
})

test('relocation keeps Source intact and correcting relative imports restores Preview', async () => {
  const app = await resourceRig()
  const initialPath = 'notes/bundle/page.mdx'
  const folderPath = 'archive/bundle/page.mdx'
  const movedPath = 'inbox/page.mdx'
  const original = [
    "import Child from './parts/child.mdx'",
    "import { Card } from './parts/card.jsx'",
    "import { label } from './parts/label.js'",
    '',
    '# Local {label}',
    '',
    '<Card><Child /></Card>',
    '',
  ].join('\n')
  const files = {
    'page.mdx': original,
    'parts/child.mdx': '# Child\n',
    'parts/card.jsx': 'export const Card = ({ children }) => <section>{children}</section>\n',
    'parts/label.js': "export const label = 'ready'\n",
  }
  await mkdir(join(app.root, 'notes/bundle/parts'), { recursive: true })
  for (const [path, text] of Object.entries(files))
    await writeFile(join(app.root, 'notes/bundle', path), text)
  read.mockImplementation(({ path }: { path: string }) =>
    app.caller.notes.read({ remote: REMOTE, path }),
  )
  write.mockImplementation(({ path, text }: { path: string; text: string }) =>
    app.caller.notes.write({ remote: REMOTE, path, text }),
  )
  mdxStatus.mockImplementation(() => app.mdx.status({ remote: REMOTE }))
  mdxAcquire.mockImplementation(async ({ path }) => {
    const { context } = await app.mdx.status({ remote: REMOTE })
    return app.mdx.acquireDiagnosticsLease({ remote: REMOTE, path, context: context! })
  })
  mdxCompile.mockImplementation((input) => app.mdx.compile(input))
  mdxCompileModules.mockImplementation((input) => app.mdx.compileModules(input))
  mdxResources.mockImplementation((input) => app.mdx.externalResources(input))
  mdxCancel.mockImplementation((input) => app.mdx.cancelCompile(input))

  const result = setup(initialPath)
  await waitFor(() => expect(editor().state.doc.toString()).toBe(original))
  await screen.findByText('Approved')
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(0))
  const initialPresentation = shown().at(-1)![0]
  expect(await app.mdx.acquireArtifact(initialPresentation)).toMatchObject({ entry: initialPath })
  await source()

  await app.caller.notes.move({
    remote: REMOTE,
    moves: Object.keys(files).map((path) => ({
      from: `notes/bundle/${path}`,
      to: `archive/bundle/${path}`,
    })),
    folders: [{ from: 'notes/bundle', to: 'archive/bundle' }],
  })
  const showFile = (path: string) => {
    act(() =>
      lastStore.set(snapshotAtom, (old) => ({
        ...old,
        files: [{ path, updatedAt: path }],
      })),
    )
    result.rerender(
      <Provider store={lastStore}>
        <FileView key={path} path={path} />
      </Provider>,
    )
  }
  showFile(folderPath)
  await waitFor(() => expect(editor().state.doc.toString()).toBe(original))
  await screen.findByText('Approved')
  await preview()
  await waitFor(() => expect(shown().at(-1)![0].id).not.toBe(initialPresentation.id))
  const folderPresentation = shown().at(-1)![0]
  expect(await app.mdx.acquireArtifact(folderPresentation)).toMatchObject({ entry: folderPath })
  await source()

  await app.caller.notes.move({
    remote: REMOTE,
    moves: [{ from: folderPath, to: movedPath }],
    folders: [],
  })
  expect(await readFile(join(app.root, movedPath))).toEqual(Buffer.from(original))
  showFile(movedPath)
  await waitFor(() => expect(editor().state.doc.toString()).toBe(original))
  await screen.findByText('Approved')
  const presentationsBeforeFailure = shown().length
  await preview()
  await screen.findByRole('alert')
  expect(shown()).toHaveLength(presentationsBeforeFailure)
  await source()
  expect(editor().state.doc.toString()).toBe(original)
  expect(document.querySelector('.cm-content')).toBeVisible()
  expect(document.querySelector('.cm-content')).toHaveAttribute('contenteditable', 'true')
  const corrected = original.replaceAll('./parts/', '../archive/bundle/parts/')
  await act(() => typeInto(corrected))
  await waitFor(() => expect(editor().state.doc.toString()).toBe(corrected))
  await preview()
  await waitFor(() => expect(shown().length).toBeGreaterThan(presentationsBeforeFailure))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  const recovered = shown().at(-1)![0]
  const graph = await app.mdx.acquireArtifact(recovered)
  expect(graph.entry).toBe(movedPath)
  expect(graph.modules.map((module) => module.path).sort()).toEqual([
    'archive/bundle/parts/card.jsx',
    'archive/bundle/parts/child.mdx',
    'archive/bundle/parts/label.js',
    movedPath,
  ])
  await source()
  expect(editor().state.doc.toString()).toBe(corrected)
  await waitFor(async () =>
    expect(await app.caller.notes.read({ remote: REMOTE, path: movedPath })).toBe(corrected),
  )
})
