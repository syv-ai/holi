import { emptyVaultSnapshot } from '@holi/shared'
import { Editor, EditorContent } from '@tiptap/react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createStore, Provider } from 'jotai'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'

import { createDocumentExtensions } from '../document-extensions'
import { colorSchemeAtom } from '@/state/color-scheme'
import { snapshotAtom } from '@/state/vaults'

const draw = vi.hoisted(() => vi.fn())
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: draw } }))

const diagram = '```mermaid\nflowchart LR\nA --> B\n```'
const captionedDiagram =
  '<!-- holi:figure -->\n\n~~~mermaid extra-info\nflowchart LR\nA --> B\n~~~\n\n<!-- holi:caption -->\n\nA rendered caption.\n\n<!-- /holi:figure -->'
const picture = '![Map](../assets/map.png)'
const svg = (label: string) => ({
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 100"><text>${label}</text></svg>`,
})
let editor: Editor | null = null
let view: ReturnType<typeof render> | null = null
let store: ReturnType<typeof createStore>

beforeEach(() => {
  store = createStore()
  store.set(colorSchemeAtom, 'light')
  store.set(snapshotAtom, emptyVaultSnapshot())
  draw.mockReset().mockResolvedValue(svg('ready'))
})
afterEach(() => {
  view?.unmount()
  view = null
  act(() => editor?.destroy())
  editor = null
})

function mount(markdown: string, editable = true) {
  editor = new Editor({
    extensions: createDocumentExtensions({
      folder: 'notes',
      placeholder: '',
      onOpenLink: () => {},
    }),
    content: markdown,
    contentType: 'markdown',
    editable,
    editorProps: { handleScrollToSelection: () => true },
  })
  view = render(createElement(Provider, { store }, createElement(EditorContent, { editor })))
  return checkedEditor(editor)
}

describe('rendered media inspection through the document editor', () => {
  it.each([
    [picture, 'Map', true],
    [picture, 'Map', false],
    [diagram, 'Mermaid diagram', true],
    [diagram, 'Mermaid diagram', false],
  ] as const)(
    'preserves document, undo and focus for %s (%s, editable %s)',
    async (content, title, editable) => {
      const user = userEvent.setup()
      const e = mount(content, editable)
      if (title === 'Mermaid diagram') await waitFor(() => expect(draw).toHaveBeenCalledOnce())
      const trigger =
        title === 'Map'
          ? await screen.findByRole('button', { name: 'Open larger' })
          : await screen.findByRole('button', { name: `Open ${title}` })
      const before = e.getMarkdown()
      const doc = e.state.doc
      const updated = vi.fn()
      e.on('update', updated)
      expect(e.isEditable).toBe(editable)
      await user.click(trigger)
      expect(await screen.findByRole('dialog', { name: title })).toBeTruthy()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      if (title !== 'Map') await waitFor(() => expect(document.activeElement).toBe(trigger))
      expect(e.state.doc).toBe(doc)
      expect(e.getMarkdown()).toBe(before)
      expect(updated).not.toHaveBeenCalled()
      expect(e.can().undo()).toBe(false)
      if (!editable) expect(screen.queryByRole('button', { name: 'Edit source' })).toBeNull()
    },
  )

  it.each([
    [picture, 'Map', '{Enter}'],
    [picture, 'Map', ' '],
    [diagram, 'Mermaid diagram', '{Enter}'],
    [diagram, 'Mermaid diagram', ' '],
  ])('opens %s using only %s keyboard activation', async (content, title, key) => {
    const user = userEvent.setup()
    mount(content)
    const trigger =
      title === 'Map'
        ? await screen.findByRole('button', { name: 'Open larger' })
        : await screen.findByRole('button', { name: `Open ${title}` })
    act(() => trigger.focus())
    await user.keyboard(key)
    expect(await screen.findByRole('dialog', { name: title })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('renders a nested captioned Mermaid figure before focus and keeps its settled preview on blur', async () => {
    const e = mount(captionedDiagram)
    await waitFor(() => expect(document.querySelector('[data-mermaid-diagram] svg')).toBeTruthy())
    expect(e.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(e.state.doc.firstChild?.firstChild?.type.name).toBe('codeBlock')
    expect(e.state.doc.firstChild?.lastChild?.type.name).toBe('documentCaption')
    expect(screen.getByText('A rendered caption.')).toBeInTheDocument()
    expect(document.querySelector('[role="status"]')).toBeNull()

    act(() => e.view.dom.blur())
    await waitFor(() => expect(document.querySelector('[data-mermaid-diagram] svg')).toBeTruthy())
    expect(document.querySelector('[role="status"]')).toBeNull()
    expect(e.getMarkdown()).toContain('A rendered caption.')
  })

  it('clears the old drawing and announces a theme redraw inside an open lightbox', async () => {
    const user = userEvent.setup()
    mount(diagram)
    await waitFor(() => expect(document.querySelector('[data-mermaid-diagram] svg')).toBeTruthy())
    await user.click(screen.getByRole('button', { name: 'Open Mermaid diagram' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('svg text')?.textContent).toBe('ready')
    draw.mockImplementation(() => Promise.resolve(svg('redrawn')))
    act(() => store.set(colorSchemeAtom, 'dark'))
    await waitFor(() => expect(draw).toHaveBeenCalledTimes(4))
    await waitFor(() =>
      expect(document.querySelector('[data-mermaid-diagram] svg text')?.textContent).toBe(
        'redrawn',
      ),
    )
  })

  it.each(['mouse', 'keyboard'])(
    'retries a read-only pending inspection with %s without writing',
    async (input) => {
      const user = userEvent.setup()
      let reject!: (reason: Error) => void
      draw.mockImplementationOnce(() => new Promise((_done, fail) => (reject = fail)))
      const e = mount(diagram, false)
      await waitFor(() => expect(draw).toHaveBeenCalledOnce())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      const before = e.getMarkdown()
      const updated = vi.fn()
      e.on('update', updated)
      await act(async () => reject(new Error('temporary rendering failure')))
      await waitFor(() =>
        expect(document.querySelector('[role="alert"]')?.textContent).toContain(
          'Couldn’t draw this diagram',
        ),
      )
      const retry = screen.getByRole('button', { name: 'Retry' })
      if (input === 'keyboard') {
        act(() => retry.focus())
        expect(e.getMarkdown(), 'after focusing Retry').toBe(before)
        await user.keyboard('{Enter}')
      } else {
        await user.click(retry)
      }
      await waitFor(() => expect(document.querySelector('[data-mermaid-diagram] svg')).toBeTruthy())
      expect(screen.queryByRole('button', { name: 'Edit source' })).toBeNull()
      expect(e.getMarkdown()).toBe(before)
      expect(updated).not.toHaveBeenCalled()
      expect(e.can().undo()).toBe(false)
    },
  )

  it('targets only the selected media toolbar with Alt+F10 and returns focus on Escape', async () => {
    const user = userEvent.setup()
    const e = mount(`${picture}\n\n${picture}\n\nAfter`)
    await screen.findAllByRole('button', { name: 'Open larger' })
    const imagePositions: number[] = []
    e.state.doc.descendants((node, position) => {
      if (node.type.name === 'image') imagePositions.push(position)
    })
    expect(screen.getAllByRole('button', { name: 'Open larger' })).toHaveLength(2)
    act(() => {
      e.commands.setNodeSelection(imagePositions[0]!)
      e.view.focus()
    })
    const actions = screen.getAllByRole('button', { name: 'Open larger' })
    fireEvent.keyDown(e.view.dom, { key: 'F10', altKey: true })
    await waitFor(() => expect(document.activeElement).toBe(actions[0]))
    expect(document.activeElement).not.toBe(actions[1])
    await user.keyboard('{Escape}')
    await waitFor(() => expect(e.view.hasFocus()).toBe(true))
  })

  it('keeps explicit source editing and undo functional', async () => {
    const user = userEvent.setup()
    const e = mount(diagram)
    await waitFor(() => expect(document.querySelector('[data-mermaid-diagram] svg')).toBeTruthy())
    await user.click(screen.getByRole('button', { name: 'Edit source' }))
    await waitFor(() => expect(e.view.hasFocus()).toBe(true))
    expect(e.state.doc.resolve(e.state.selection.from).parent.type.name).toBe('codeBlock')
    const before = e.getMarkdown()
    await user.keyboard('X')
    expect(e.getMarkdown()).not.toBe(before)
    act(() => {
      e.commands.undo()
    })
    expect(e.getMarkdown()).toBe(before)
  })

  it('uses only sanitized SVG in the larger view', async () => {
    const user = userEvent.setup()
    draw.mockImplementation(() =>
      Promise.resolve({
        svg: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)"><text>safe label</text></a></svg>',
      }),
    )
    mount(diagram, false)
    await waitFor(() => expect(document.querySelector('[data-mermaid-diagram] svg')).toBeTruthy())
    await user.click(screen.getByRole('button', { name: 'Open Mermaid diagram' }))
    const dialog = await screen.findByRole('dialog')
    const drawing = dialog.querySelector('[data-slot="dialog-body"] svg')!
    expect(drawing).toBeTruthy()
    expect(drawing.hasAttribute('onload')).toBe(false)
    expect(drawing.querySelector('script,a,[href],[onload]')).toBeNull()
    expect(drawing.textContent).toContain('safe label')
  })

  it('removes an open lightbox when its document node disappears', async () => {
    const user = userEvent.setup()
    const e = mount(diagram)
    await user.click(await screen.findByRole('button', { name: 'Open Mermaid diagram' }))
    await screen.findByRole('dialog')
    act(() =>
      e.commands.setContent('Replacement paragraph', {
        contentType: 'markdown',
        emitUpdate: false,
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull()
    expect(e.getMarkdown().trim()).toBe('Replacement paragraph')
  })

  it('unmounts an inspected image without leaving a portal or focus trap', async () => {
    const user = userEvent.setup()
    mount(picture)
    await user.click(screen.getByRole('button', { name: 'Open larger' }))
    await screen.findByRole('dialog')
    view?.unmount()
    view = null
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull()
  })

  it('selects an image on click so Backspace deletes it and undo restores it', async () => {
    const user = userEvent.setup()
    const e = mount(`${picture}\n\nAfter`)
    const image = await screen.findByRole('img', { name: 'Map' })
    fireEvent.click(image)
    expect(e.state.selection.constructor.name).toBe('NodeSelection')
    expect(e.state.selection.to - e.state.selection.from).toBe(1)
    await user.keyboard('{Backspace}')
    expect(e.getMarkdown()).not.toContain('![Map]')
    act(() => e.commands.undo())
    expect(e.getMarkdown()).toContain('![Map]')
  })

  it('reloads a failed inline image when its source is recreated or changed', async () => {
    const e = mount('![Map](../assets/map.png)')
    const image = await screen.findByRole('img', { name: 'Map' })
    fireEvent.error(image)
    expect(await screen.findByText(/Couldn.t load image/)).toBeTruthy()
    act(() =>
      store.set(snapshotAtom, {
        ...emptyVaultSnapshot(),
        files: [{ path: 'assets/map.png', updatedAt: '2026-01-01T00:00:00.000Z' }],
      }),
    )
    expect(await screen.findByRole('img', { name: 'Map' })).toBeTruthy()
    expect(e.getMarkdown()).toContain('![Map]')
    expect(e.can().undo()).toBe(false)
  })

  it('refreshes inline and enlarged images after same-path writes without resetting for unrelated changes', async () => {
    const user = userEvent.setup()
    const meta = {
      path: 'assets/map.png',
      updatedAt: '2026-01-01T00:00:00.000Z',
      contentVersion: 'first',
    }
    store.set(snapshotAtom, { ...store.get(snapshotAtom), files: [meta] })
    const e = mount(picture)
    const before = e.getMarkdown()
    await user.click(screen.getByRole('button', { name: 'Open larger' }))
    const original = screen.getAllByRole('img', { name: 'Map', hidden: true })
    original.forEach((image) => fireEvent.load(image))
    act(() =>
      store.set(snapshotAtom, {
        ...store.get(snapshotAtom),
        files: [meta, { path: 'other.png', updatedAt: 'later' }],
      }),
    )
    expect(screen.getAllByRole('img', { name: 'Map', hidden: true })).toEqual(original)
    act(() =>
      store.set(snapshotAtom, {
        ...store.get(snapshotAtom),
        files: [{ ...meta, contentVersion: 'second' }],
      }),
    )
    await waitFor(() => {
      const refreshed = screen.getAllByRole('img', { name: 'Map', hidden: true })
      expect(refreshed).toHaveLength(2)
      refreshed.forEach((image, i) => {
        expect(image).not.toBe(original[i])
        expect(image.getAttribute('src')).not.toBe(original[i]!.getAttribute('src'))
      })
    })
    expect(e.getMarkdown()).toBe(before)
    expect(e.can().undo()).toBe(false)
  })

  it.each(['https://example.test/100%.png', 'data:image/svg+xml,%broken'])(
    'does not rewrite external image %s on vault updates',
    async (source) => {
      mount(`![Map](${source})`)
      const image = await screen.findByRole('img', { name: 'Map' })
      act(() =>
        store.set(snapshotAtom, {
          ...store.get(snapshotAtom),
          files: [{ path: 'assets/map.png', updatedAt: 'later' }],
        }),
      )
      expect(screen.getByRole('img', { name: 'Map' })).toBe(image)
      expect(image.getAttribute('src')).toBe(source)
    },
  )

  it('preserves the query and SVG fragment when refreshing a vault URL', async () => {
    const meta = { path: 'assets/map.svg', updatedAt: 'first' }
    store.set(snapshotAtom, { ...store.get(snapshotAtom), files: [meta] })
    mount('![Map](holi-vault://vault/assets/map.svg?theme=light#icon)')
    const source = new URL((await screen.findByRole('img', { name: 'Map' })).getAttribute('src')!)
    expect(source.hash).toBe('#icon')
    expect(source.searchParams.get('theme')).toBe('light')
    act(() =>
      store.set(snapshotAtom, {
        ...store.get(snapshotAtom),
        files: [{ ...meta, updatedAt: 'second' }],
      }),
    )
    await waitFor(() => {
      const refreshed = new URL(screen.getByRole('img', { name: 'Map' }).getAttribute('src')!)
      expect(refreshed.hash).toBe('#icon')
      expect(refreshed.searchParams.get('theme')).toBe('light')
      expect(refreshed.search).not.toBe(source.search)
    })
  })

  it('opens an image on double-click without changing note content', async () => {
    const e = mount(picture)
    const before = e.getMarkdown()
    fireEvent.doubleClick(await screen.findByRole('img', { name: 'Map' }))
    expect(await screen.findByRole('dialog', { name: 'Map' })).toBeTruthy()
    expect(e.state.doc.textContent).toBe('')
    expect(e.getMarkdown().trim()).toBe(before.trim())
    expect(e.can().undo()).toBe(false)
  })

  it('uses unique SVG ids and rewritten references for inline and enlarged drawings', async () => {
    const user = userEvent.setup()
    draw.mockImplementation(() =>
      Promise.resolve({
        svg: '<svg xmlns="http://www.w3.org/2000/svg" id="root" style="max-width: 137px"><defs><linearGradient id="paint" /></defs><rect id="node" fill="url(#paint)" aria-labelledby="node paint" aria-describedby="paint node" /></svg>',
      }),
    )
    mount(diagram)
    await waitFor(() => expect(document.querySelector('[data-mermaid-diagram] svg')).toBeTruthy())
    await user.click(screen.getByRole('button', { name: 'Open Mermaid diagram' }))
    await waitFor(() =>
      expect(document.querySelectorAll('[data-mermaid-diagram] svg')).toHaveLength(2),
    )
    const roots = Array.from(document.querySelectorAll<SVGSVGElement>('[data-mermaid-diagram] svg'))
    expect(roots).toHaveLength(2)
    const inline = roots[0]!
    const enlarged = roots[1]!
    const ids = roots.map((root) => root.id)
    expect(new Set(ids).size).toBe(2)
    expect(inline.style.maxWidth).toBe('137px')
    expect(enlarged.style.maxWidth).toBe('none')
    const inlineId = inline.querySelector('[data-mermaid-source-id$="paint"]')?.id
    const enlargedId = enlarged.querySelector('[data-mermaid-source-id$="paint"]')?.id
    expect(inlineId).toContain('paint')
    expect(enlargedId).toContain('paint')
    expect(inlineId).not.toBe(enlargedId)
    expect(inline.querySelector('rect')?.getAttribute('fill')).toBe(`url(#${inlineId})`)
    expect(enlarged.querySelector('rect')?.getAttribute('fill')).toBe(`url(#${enlargedId})`)
    const inlineRect = inline.querySelector('rect')!
    const enlargedRect = enlarged.querySelector('rect')!
    expect(inlineRect.getAttribute('aria-labelledby')).toBe(
      `${inlineId?.replace(/paint$/, 'node')} ${inlineId}`,
    )
    expect(inlineRect.getAttribute('aria-describedby')).toBe(
      `${inlineId} ${inlineId?.replace(/paint$/, 'node')}`,
    )
    expect(enlargedRect.getAttribute('aria-labelledby')).toBe(
      `${enlargedId?.replace(/paint$/, 'node')} ${enlargedId}`,
    )
    expect(enlargedRect.getAttribute('aria-describedby')).toBe(
      `${enlargedId} ${enlargedId?.replace(/paint$/, 'node')}`,
    )
  })

  it('resolves relative images without changing Markdown and recovers from a preview error', async () => {
    const user = userEvent.setup()

    const e = mount(picture)
    const before = e.getMarkdown()
    const origin = screen.getByRole('img', { name: 'Map' })
    expect(origin.getAttribute('src')).toBe('holi-vault://vault/assets/map.png')
    expect(origin.hasAttribute('data-drag-handle')).toBe(true)
    const inline = origin
    await user.click(screen.getByRole('button', { name: 'Open larger' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Loading image')).toBeTruthy()
    expect(dialog.querySelector('img')?.hasAttribute('data-drag-handle')).toBe(false)
    fireEvent.error(dialog.querySelector('img')!)
    expect(within(dialog).getByRole('status').textContent).toContain("Couldn't load image")
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }))
    expect(screen.getByRole('img', { name: 'Map' })).not.toBe(inline)
    fireEvent.load(dialog.querySelector('img')!)
    expect(within(dialog).queryByLabelText('Loading image')).toBeNull()
    expect(e.getMarkdown()).toBe(before)
    expect(e.can().undo()).toBe(false)
  })
})
