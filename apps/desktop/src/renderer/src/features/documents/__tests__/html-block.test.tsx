import { Editor, EditorContent } from '@tiptap/react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, describe, expect, it } from 'vitest'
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
  return editor
}

describe('static HTML blocks', () => {
  it('round-trips layout source across blank lines and leaves fences as code', () => {
    const source =
      'Before.\n\n<style>.card { color: red }</style>\n\n<div class="card">\n  <svg><circle cx="2" /></svg>\n</div>\n\nAfter.\n\n```html\n<div>code</div>\n```'
    const instance = open(source)
    const nodes: Array<{ type: string; attrs?: Record<string, unknown> }> = []
    instance.state.doc.descendants((node) => {
      nodes.push({ type: node.type.name, attrs: node.attrs })
    })
    const block = nodes.find((node) => node.type === 'htmlBlock' && node.attrs?.rendered === true)
    expect(block?.attrs?.html).toContain('<div class="card">')
    expect(instance.getMarkdown()).toContain('<svg><circle cx="2" /></svg>')
    expect(nodes.some((node) => node.type === 'codeBlock')).toBe(true)
  })

  it('groups styles and HTML with quoted delimiters into one previewable source block', () => {
    const source = `<style>.card { content: "<div>"; color: red }</style>\n\n<div class='card' data-value=">">text<br><img src='x'><svg><circle /></svg></div>`
    const instance = open(source)
    const blocks: Array<{ html: string; rendered: boolean }> = []
    instance.state.doc.descendants((node) => {
      if (node.type.name === 'htmlBlock')
        blocks.push({ html: String(node.attrs.html), rendered: node.attrs.rendered === true })
    })
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.html).toBe(source)
    expect(blocks[0]?.rendered).toBe(true)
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
    render(
      <TooltipProvider>
        <EditorContent editor={instance} />
      </TooltipProvider>,
    )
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
    act(() => instance.setEditable(true))
    await waitFor(() => expect(source).toHaveProperty('readOnly', false))
    fireEvent.change(source, { target: { value: '<div>Resumed</div>' } })
    expect(instance.getMarkdown()).toContain('<div>Resumed</div>')
  })

  it('preserves code boundaries and accepts compact HTML siblings', () => {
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
    expect(next.state.doc.firstChild?.attrs.html).toBe(compact)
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
      expect(formats.get('text/html')).toContain('data-html-block')
    }
    expect(instance.getMarkdown()).not.toContain('Clipboard source')
  })

  it('keeps reference definitions as opaque source', () => {
    const instance = open('[photo]: images/a.png "Title"')
    const block = instance.state.doc.firstChild
    expect(block?.type.name).toBe('htmlBlock')
    expect(block?.attrs.rendered).toBe(false)
    expect(instance.getMarkdown()).toContain('[photo]: images/a.png "Title"')
  })
})
