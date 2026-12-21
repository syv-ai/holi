import { Editor, EditorContent } from '@tiptap/react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { EditorActivityContext, useDocumentActivity } from '@/hooks/use-editor-activity'
import { afterEach, describe, expect, it } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'
import { createDocumentExtensions } from '../document-extensions'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

function open(markdown: string, contentType: 'markdown' | 'html' = 'markdown') {
  editor?.destroy()
  editor = new Editor({
    extensions: createDocumentExtensions({
      folder: '',
      placeholder: '',
      onOpenLink: () => undefined,
    }),
    content: markdown,
    contentType,
  })
  return checkedEditor(editor)
}

function DocumentEditor({ instance, displayed = true }: { instance: Editor; displayed?: boolean }) {
  const activity = useDocumentActivity(displayed, displayed)
  return (
    <TooltipProvider>
      <EditorActivityContext value={activity}>
        <EditorContent editor={instance} />
      </EditorActivityContext>
    </TooltipProvider>
  )
}

describe('static HTML blocks', () => {
  it('round-trips layout source across blank lines and leaves fences as code', async () => {
    const source =
      'Before.\n\n<style>.card { color: red }</style>\n\n<div class="card">\n  <svg><circle cx="2" /></svg>\n</div>\n\nAfter.\n\n```html\n<div>code</div>\n```'
    const instance = open(source)
    render(<DocumentEditor instance={instance} />)
    expect(await screen.findAllByLabelText('Static HTML block')).toHaveLength(1)
    expect(instance.getMarkdown()).toContain('<svg><circle cx="2" /></svg>')
    expect((await screen.findByText('<div>code</div>')).closest('pre')).not.toBeNull()
  })

  it('groups styles and HTML with quoted delimiters into one previewable source block', async () => {
    const source = `<style>.card { content: "<div>"; color: red }</style>\n\n<div class='card' data-value=">">text<br><img src='x'><svg><circle /></svg></div>`
    const instance = open(source)
    render(<DocumentEditor instance={instance} />)
    expect(await screen.findAllByLabelText('Static HTML block')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Edit HTML source' }))
    expect(screen.getByRole('textbox', { name: 'HTML source' })).toHaveValue(source)
    expect(instance.getMarkdown()).toBe(source)
  })

  it('does not consume Markdown after an unclosed root', () => {
    const instance = open('<div>open\n\nFollowing prose.\n\n```html\n<div>code</div>\n```')
    const markdown = instance.getMarkdown()
    expect(markdown).toContain('Following prose.')
    expect(markdown).toContain('```html')
  })

  it('preserves exact source through repeated reopen and neighbour edits', () => {
    const html = `<DIV title='x > y'>&amp;<!-- note -->\n\n  </DIV>   `
    const instance = open(`${html}\n\nNeighbor.`)
    expect(instance.getMarkdown()).toContain(html)
    const normalized = instance.getMarkdown()
    const reopened = open(normalized)
    expect(reopened.getMarkdown()).toContain(html)
    expect(reopened.getMarkdown()).toBe(normalized)
    const withIntroduction = open('Introduction.\n\n' + normalized)
    const introduced = withIntroduction.getMarkdown()
    expect(open(introduced).getMarkdown()).toBe(introduced)
  })

  it('recovers authoritative source from safe clipboard HTML', () => {
    const source = '<div title="a & b"><b>safe</b></div>'
    const original = open(source)
    const clipboard = original.getHTML()
    const pasted = open(clipboard, 'html')
    expect(pasted.getMarkdown()).toContain(source)
    expect(pasted.getMarkdown()).not.toContain('data-rendered')
  })

  it('edits source through document history and rejects edits after locking', async () => {
    const instance = open('<div>Original</div>')
    const { rerender } = render(<DocumentEditor instance={instance} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit HTML source' }))
    const source = screen.getByRole('textbox', { name: 'HTML source' })
    fireEvent.change(source, { target: { value: '<div>Changed</div>' } })
    expect(instance.getMarkdown()).toContain('<div>Changed</div>')
    fireEvent.keyDown(source, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(instance.getMarkdown()).toContain('<div>Original</div>'))
    fireEvent.keyDown(source, { key: 'z', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(instance.getMarkdown()).toContain('<div>Changed</div>'))
    act(() => instance.setEditable(false))
    fireEvent.change(source, { target: { value: '<div>Rejected</div>' } })
    expect(instance.getMarkdown()).toContain('<div>Changed</div>')
    expect(instance.getMarkdown()).not.toContain('Rejected')
    expect(source).toHaveProperty('readOnly', true)
    rerender(<DocumentEditor instance={instance} displayed={false} />)
    rerender(<DocumentEditor instance={instance} />)
    expect(source).toHaveProperty('readOnly', true)
    act(() => instance.setEditable(true))
    await waitFor(() => expect(source).toHaveProperty('readOnly', false))
    fireEvent.change(source, { target: { value: '<div>Resumed</div>' } })
    expect(instance.getMarkdown()).toContain('<div>Resumed</div>')
  })

  it('preserves code boundaries and accepts compact HTML siblings', async () => {
    const fence = String.fromCharCode(96).repeat(3)
    const source = '<div>Unclosed\n\nProse.\n\n' + fence + 'html\n</div>\n' + fence
    const instance = open(source)
    expect(instance.getMarkdown()).toContain(fence + 'html\n</div>\n' + fence)
    const compact = '<style>p{color:red}</style><div>Compact</div>'
    const next = open(compact + '\n\n    <div>Indented example</div>')
    expect(next.getMarkdown()).toContain(compact)
    expect(next.getMarkdown()).toMatch(
      /(?: {4}<div>Indented example|`{3}[^\n]*\n<div>Indented example)/,
    )
    render(<DocumentEditor instance={next} />)
    expect(await screen.findAllByLabelText('Static HTML block')).toHaveLength(1)
    expect((await screen.findByText('<div>Indented example</div>')).closest('pre')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit HTML source' }))
    expect(screen.getByRole('textbox', { name: 'HTML source' })).toHaveValue(compact)
  })

  it('copies and cuts the authoritative HTML source into plain text', () => {
    const source = '<div title="a & b">Clipboard source</div>'
    const instance = open(source)
    render(
      <TooltipProvider>
        <EditorContent editor={instance} />
      </TooltipProvider>,
    )
    const formats = new Map<string, string>()
    const clipboardData = {
      clearData: () => formats.clear(),
      setData: (type: string, value: string) => formats.set(type, value),
      getData: (type: string) => formats.get(type) ?? '',
    }
    act(() => {
      instance.commands.setNodeSelection(0)
    })
    for (const kind of ['copy', 'cut']) {
      const event = new Event(kind, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: clipboardData })
      act(() => {
        instance.view.dom.dispatchEvent(event)
      })
      expect(formats.get('text/plain')).toBe(source)
      expect(formats.get('text/html')).toBeTruthy()
    }
    expect(instance.getMarkdown()).not.toContain('Clipboard source')
    const pasted = open(formats.get('text/html')!, 'html')
    expect(pasted.getMarkdown()).toContain(source)
  })

  it('keeps reference definitions as opaque source', () => {
    const instance = open('[photo]: images/a.png "Title"')
    render(<DocumentEditor instance={instance} />)
    expect(screen.queryByLabelText('Static HTML block')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'HTML source' })).toHaveValue(
      '[photo]: images/a.png "Title"',
    )
    expect(instance.getMarkdown()).toContain('[photo]: images/a.png "Title"')
  })
})
