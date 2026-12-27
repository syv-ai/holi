import { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'

import { RichTextTable } from '@/features/documents/rich-text/rich-text-table'

import { createDocumentExtensions } from '../document-extensions'
import { applyReload } from '../apply-reload'
import { readMarkdownCodeCaptions, readMarkdownTableCaptions } from '@holi/shared'
import {
  addCodeCaption,
  addImageCaption,
  addTableCaption,
  removeCodeCaption,
  renderImageMarkdown,
} from '../rich-text/document-figure'
import {
  blockTargetAtPos,
  deleteBlock,
  duplicateBlock,
  moveBlockDown,
} from '../rich-text/rich-text-block-actions'

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

function load(markdown: string, folder = 'notes'): Editor {
  editor = new Editor({
    extensions: [
      ...createDocumentExtensions({
        folder,
        placeholder: '',
        onOpenLink: () => undefined,
      }),
      RichTextTable,
    ],
    content: markdown,
    contentType: 'markdown',
  })
  return editor
}

function open(markdown: string, folder?: string): Editor {
  return checkedEditor(load(markdown, folder))
}

const captioned =
  '<!-- holi:figure -->\n\n~~~typescript extra\nconst value = 1\n~~~\n\n<!-- holi:caption -->\n\nA **portable** caption.\n\n<!-- /holi:figure -->'
const mermaidCaptioned =
  '<!-- holi:figure -->\n\n~~~mermaid extra-info\nflowchart TD\n  A[Start] --> B[End]\n~~~\n\n<!-- holi:caption -->\n\nA **portable** diagram caption.\n\n<!-- /holi:figure -->'

describe('document table captions', () => {
  const table = '| Name | Value |\n| --- | --- |\n| A | 1 |'

  it('adds only to editable top-level tables', () => {
    const instance = open(table)
    expect(addTableCaption(instance, 0)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(addTableCaption(instance, 1)).toBe(false)
    expect(addTableCaption(instance, 0)).toBe(false)
    instance.destroy()
    const locked = open(table)
    locked.setEditable(false)
    expect(addTableCaption(locked, 0)).toBe(false)
    locked.destroy()
    const nested = open('> ' + table.replaceAll('\n', '\n> '))
    expect(addTableCaption(nested, 1)).toBe(false)
  })

  it('saves formatted captions, reopens and removes them without changing cells', () => {
    const instance = open(table)
    const original = instance.state.doc.firstChild?.toJSON()
    expect(addTableCaption(instance, 0)).toBe(true)
    instance.commands.insertContent([
      { type: 'text', text: 'A ' },
      { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
      { type: 'text', text: ' caption' },
    ])
    const saved = instance.getMarkdown()
    expect(saved).toContain('A **bold** caption')
    expect(readMarkdownTableCaptions(saved)).toHaveLength(1)
    instance.destroy()
    const reopened = open(saved)
    expect(reopened.state.doc.firstChild?.firstChild?.toJSON()).toEqual(original)
    expect(removeCodeCaption(reopened, 0)).toBe(true)
    expect(reopened.state.doc.firstChild?.toJSON()).toEqual(original)
    expect(readMarkdownTableCaptions(reopened.getMarkdown())).toEqual([])
  })

  it('retains table edits and keeps captions attached through block actions', () => {
    const instance = open(
      '<!-- holi:figure -->\n\n' +
        table +
        '\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->\n\nAfter',
    )
    instance.commands.setTextSelection(5)
    expect(instance.commands.addRowAfter()).toBe(true)
    expect(instance.commands.addColumnAfter()).toBe(true)
    expect(instance.commands.toggleHeaderRow()).toBe(true)
    expect(instance.state.doc.firstChild?.firstChild?.firstChild?.firstChild?.type.name).toBe(
      'tableCell',
    )
    expect(instance.commands.toggleHeaderRow()).toBe(true)
    const edited = instance.state.doc.firstChild?.firstChild?.toJSON()
    const saved = instance.getMarkdown()
    expect(readMarkdownTableCaptions(saved)).toHaveLength(1)
    const target = blockTargetAtPos(instance.state.doc, 0)!
    instance.view.dispatch(duplicateBlock(instance.state, target)!)
    expect(readMarkdownTableCaptions(instance.getMarkdown())).toHaveLength(2)
    const duplicate = blockTargetAtPos(instance.state.doc, instance.state.doc.firstChild!.nodeSize)!
    instance.view.dispatch(moveBlockDown(instance.state, duplicate)!)
    expect(instance.state.doc.child(1).textContent).toBe('After')
    const moved = blockTargetAtPos(
      instance.state.doc,
      instance.state.doc.child(0).nodeSize + instance.state.doc.child(1).nodeSize,
    )!
    instance.view.dispatch(deleteBlock(instance.state, moved)!)
    expect(readMarkdownTableCaptions(instance.getMarkdown())).toHaveLength(1)
    instance.destroy()
    const reopened = open(saved)
    expect(reopened.state.doc.firstChild?.firstChild?.toJSON()).toEqual(edited)
    expect(reopened.state.doc.firstChild?.lastChild?.textContent).toBe('Caption')
  })
  it.each([
    ['unclosed', `<!-- holi:figure -->\n\n${table}\n\n<!-- holi:caption -->\n\nUnclosed caption`],
    [
      'unsupported caption',
      `<!-- holi:figure -->\n\n${table}\n\n<!-- holi:caption -->\n\n[Unknown][missing]\n\n<!-- /holi:figure -->`,
    ],
  ])('preserves %s table content through unrelated edits and reopening', (kind, source) => {
    const assertPreserved = (current: Editor) => {
      const markdown = current.getMarkdown()
      expect(markdown).toContain('Unrelated edit')
      if (kind === 'unsupported caption') {
        expect(markdown).toContain(source)
        return
      }
      expect(markdown).toContain('<!-- holi:figure -->')
      expect(markdown).toContain('<!-- holi:caption -->')
      expect(markdown).toContain('Unclosed caption')
      expect(markdown).not.toContain('<!-- /holi:figure -->')
      expect(readMarkdownTableCaptions(markdown)).toHaveLength(0)
      const rendered = new DOMParser().parseFromString(current.getHTML(), 'text/html')
      expect(rendered.querySelector('figure')).toBeNull()
      expect(rendered.querySelectorAll('th')).toHaveLength(2)
      expect(
        Array.from(rendered.querySelectorAll('tr'), (row) =>
          Array.from(row.querySelectorAll('th,td'), (cell) => cell.textContent),
        ),
      ).toEqual([
        ['Name', 'Value'],
        ['A', '1'],
      ])
    }
    const instance = open(source)
    instance.commands.insertContentAt(0, {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Unrelated edit' }],
    })
    const saved = instance.getMarkdown()
    assertPreserved(instance)
    instance.destroy()
    assertPreserved(open(saved))
  })
})

describe('document code captions', () => {
  it('round-trips a table figure and preserves malformed table figures', () => {
    const tableFigure =
      '<!-- holi:figure -->\n\n| Name | Value |\n| --- | --- |\n| A | 1 |\n\n<!-- holi:caption -->\n\nTable caption\n\n<!-- /holi:figure -->'
    const instance = open(tableFigure)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(instance.state.doc.firstChild?.firstChild?.type.name).toBe('table')
    const saved = instance.getMarkdown()
    expect(saved).toContain('| Name | Value |')
    expect(saved).toContain('Table caption')

    const malformed =
      '<!-- holi:figure -->\n\nnot a table\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->'
    const preserved = open(malformed).getMarkdown()
    expect(preserved).toContain('not a table')
    expect(preserved).toContain('Caption')
    expect(preserved).toContain('holi:figure')
  })
  it('adds and removes a caption with the complete image block', () => {
    const source = '![A cat](../assets/cat.png "A cat")'
    const instance = open(source)
    let imagePos = -1
    instance.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') imagePos = pos
    })
    expect(imagePos).toBeGreaterThanOrEqual(0)
    expect(addImageCaption(instance, imagePos)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(instance.getMarkdown()).toContain(source)
    expect(removeCodeCaption(instance, 0)).toBe(true)
    let remainingImages = 0
    instance.state.doc.descendants((node) => {
      if (node.type.name === 'image') remainingImages++
    })
    expect(remainingImages).toBe(1)
    expect(instance.getMarkdown()).toContain(source)
  })
  it('parses and serializes Mermaid captions without changing their source fence', () => {
    expect(readMarkdownCodeCaptions(mermaidCaptioned)).toHaveLength(1)
    const instance = open(mermaidCaptioned)
    const figure = instance.state.doc.firstChild
    expect(figure?.type.name).toBe('documentFigure')
    expect(figure?.firstChild?.attrs.language).toBe('mermaid extra-info')
    expect(figure?.lastChild?.textContent).toBe('A portable diagram caption.')
    expect(instance.getMarkdown()).toBe(mermaidCaptioned)

    const code = figure!.firstChild!
    const captionStart = 1 + code.nodeSize + 1
    instance.view.dispatch(instance.state.tr.insertText('Edited ', captionStart))
    expect(instance.getMarkdown()).toContain(
      '~~~mermaid extra-info\nflowchart TD\n  A[Start] --> B[End]\n~~~',
    )
    expect(instance.getMarkdown()).toContain('Edited A **portable** diagram caption.')
    expect(readMarkdownCodeCaptions(instance.getMarkdown())).toHaveLength(1)
  })

  it('adds and removes a caption around Mermaid source without changing the fence', () => {
    const source = '~~~mermaid extra-info\nflowchart TD\nA --> B\n~~~'
    const instance = open(source)
    expect(addCodeCaption(instance, 0)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(instance.getMarkdown()).toContain(source)
    expect(removeCodeCaption(instance, 0)).toBe(true)
    expect(instance.getMarkdown()).toContain(source)
    expect(readMarkdownCodeCaptions(instance.getMarkdown())).toHaveLength(0)
  })

  describe('parser-owned image reference source', () => {
    const frame = (body: string) =>
      `<!-- holi:figure -->\n\n${body}\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->`
    const imageSources = (instance: Editor) => {
      const sources: string[] = []
      instance.state.doc.descendants((node) => {
        if (node.type.name === 'image') sources.push(node.attrs.src)
      })
      return sources
    }
    const hrefs = (instance: Editor) => {
      const links: string[] = []
      instance.state.doc.descendants((node) => {
        for (const mark of node.marks) if (mark.type.name === 'link') links.push(mark.attrs.href)
      })
      return links
    }
    const roundtrip = (source: string, check: (instance: Editor, saved: string) => void) => {
      for (let cycle = 0; cycle < 3; cycle++) {
        const instance = open(source)
        const saved = instance.getMarkdown().trimEnd()
        expect(saved).not.toContain('holi-private')
        check(instance, saved)
        instance.destroy()
        source = saved
      }
    }

    it.each([
      '```md\n[ref]: ../photo.png\n```',
      '<pre>\n[ref]: ../photo.png\n</pre>',
      '<!--\n[ref]: ../photo.png\n-->',
    ])('keeps the live definition after identical protected source: %s', (sample) => {
      roundtrip(
        `${sample}\n\n${frame('![Photo][ref]')}\n\n[ref]: ../photo.png`,
        (instance, saved) => {
          expect(imageSources(instance)).toEqual(['../photo.png'])
          expect(saved).toContain(sample)
          expect(saved.match(/\[ref\]:/g)).toHaveLength(2)
        },
      )
    })

    it.each([
      '[ref]: ../photo.png\nFollowing paragraph.\n\n' + frame('![Photo][ref]'),
      '![Photo][ref]\n\n[ref]: ../photo.png\nFollowing paragraph.',
      '[ref]: ../photo.png\n[second]: ../second.png\n\n' + frame('![Photo][ref]'),
      frame('![Photo][ref]') + '\n\n[ref]: ../photo.png\n[second]: ../second.png',
    ])('keeps adjacent definitions and prose separate: %s', (source) => {
      roundtrip(source, (instance, saved) => {
        expect(imageSources(instance)).toEqual(['../photo.png'])
        expect(saved).toContain('[ref]: ../photo.png')
        if (source.includes('[second]')) expect(saved).toContain('[second]: ../second.png')
        if (source.includes('Following')) expect(saved).toContain('Following paragraph.')
      })
    })

    it.each([
      ['bulletList', '- Important **editable** item\n\n  [ref]: ../photo.png'],
      ['blockquote', '> Important **editable** quote\n>\n> [ref]: ../photo.png'],
    ])('keeps reference-bearing %s content native and editable', (kind, container) => {
      const instance = open(frame('![Photo][ref]') + '\n\n' + container)
      expect(instance.state.doc.content.content.some((node) => node.type.name === kind)).toBe(true)
      let edit = -1
      instance.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'editable') edit = pos
      })
      expect(edit).toBeGreaterThan(0)
      instance.view.dispatch(instance.state.tr.insertText('still ', edit))
      const saved = instance.getMarkdown()
      expect(saved).toContain('still ')
      instance.destroy()
      roundtrip(saved, (reopened) => {
        expect(reopened.state.doc.content.content.some((node) => node.type.name === kind)).toBe(
          true,
        )
        expect(imageSources(reopened)).toEqual(['../photo.png'])
      })
    })

    it.each([false, true])(
      'keeps first-definition precedence in opaque source, closed=%s',
      (closed) => {
        const opaque =
          '<!-- holi:figure -->\n\nUnsupported body.\n\n[ref]: https://example.com/right' +
          (closed ? '\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->' : '\n\nAfter.')
        const source =
          '[Label][ref]\n\n' +
          frame('![Photo](../photo.png)') +
          '\n\n' +
          opaque +
          '\n\n[ref]: https://example.com/wrong'
        roundtrip(source, (instance, saved) => {
          expect(hrefs(instance)).toEqual(['https://example.com/right'])
          expect(saved).toContain(opaque)
          expect(saved.match(/\[ref\]:/g)).toHaveLength(2)
        })
      },
    )

    it.each([false, true])(
      'binds image ranges after duplicate definitions, captioned=%s',
      (captioned) => {
        const body = captioned ? frame('![Photo][ref]') : '![Photo][ref]'
        const source =
          '[ref]: ../photo.png\n[ref]: ../wrong.png\n\n' +
          body +
          '\n\n[ref]: ../third.png\n\n![Second](../second.png)'
        roundtrip(source, (instance, saved) => {
          expect(imageSources(instance)).toEqual(['../photo.png', '../second.png'])
          expect(saved.match(/\[ref\]:/g)).toHaveLength(3)
          expect(saved).toContain(body)
        })
      },
    )

    it.each(['pre', 'script', 'style'])(
      'preserves closing tags in nested protected <%s>',
      (tag) => {
        const nested = `<${tag}>\n${frame('![Photo](../protected.png)')}\n</${tag}>`
        const source =
          '![First](../first.png)\n\n- Before\n\n' +
          nested
            .split('\n')
            .map((line) => '  ' + line)
            .join('\n')
        roundtrip(source, (instance, saved) => {
          expect(saved).toContain(`</${tag}>`)
          expect(imageSources(instance)).toEqual(['../first.png'])
          expect(saved).toContain('../protected.png')
          expect(
            instance.state.doc.content.content.some((node) => node.type.name === 'bulletList'),
          ).toBe(true)
        })
      },
    )
  })

  it('parses and serializes a portable code caption without changing its fence', () => {
    expect(readMarkdownCodeCaptions(captioned)).toHaveLength(1)
    const instance = open(captioned)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(instance.state.doc.firstChild?.childCount).toBe(2)
    expect(instance.getMarkdown()).toBe(captioned)
  })

  it.each([
    ['image', 1],
    ['whole figure', 0],
  ] as const)(
    'blocks readonly %s cuts without changing content or clipboard, but allows copy',
    (_selection, position) => {
      const instance = open(
        '<!-- holi:figure -->\n\n![Photo](../photo.png)\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->',
      )
      const initial = instance.getMarkdown()
      const selectedPosition =
        position === 0
          ? 0
          : (() => {
              let imagePosition = -1
              instance.state.doc.descendants((node, pos) => {
                if (node.type.name === 'image') imagePosition = pos
              })
              return imagePosition
            })()
      instance.commands.setNodeSelection(selectedPosition)
      instance.setEditable(false)
      expect(instance.view.editable).toBe(false)
      const initialDoc = instance.state.doc.toJSON()
      const setData = vi.fn()
      const clipboardData = { clearData: vi.fn(), setData }
      const cut = new Event('cut', { bubbles: true, cancelable: true })
      Object.defineProperty(cut, 'clipboardData', { value: clipboardData })
      instance.view.dom.dispatchEvent(cut)
      expect(cut.defaultPrevented).toBe(true)
      expect(setData).not.toHaveBeenCalled()
      expect(instance.state.doc.toJSON()).toEqual(initialDoc)
      expect(instance.getMarkdown().trimEnd()).toBe(initial.trimEnd())

      const copy = new Event('copy', { bubbles: true, cancelable: true })
      Object.defineProperty(copy, 'clipboardData', { value: clipboardData })
      instance.view.dom.dispatchEvent(copy)
      expect(copy.defaultPrevented).toBe(true)
      expect(setData).toHaveBeenCalledWith('text/html', expect.any(String))
      expect(setData).toHaveBeenCalledWith('text/plain', expect.any(String))
      expect(instance.getMarkdown().trimEnd()).toBe(initial.trimEnd())
    },
  )

  it('opens and saves image captions with inline syntax and document-wide reference definitions', () => {
    const cases = [
      ['![A cat](../assets/cat%20one.png "Title")', '![A cat](../assets/cat%20one.png "Title")'],
      ['![A cat][cat]', '![A cat][cat]'],
      ['![cat][]', '![cat][]'],
      ['![cat]', '![cat]'],
    ] as const
    for (const [body, expected] of cases) {
      const definitions = body.includes('(') ? '' : '\n\n[cat]: ../assets/cat.png "Title"'
      const source = `<!-- holi:figure -->\n\n${body}\n\n<!-- holi:caption -->\n\nA **bold** and _italic_ [label](https://example.com/a).\n\n<!-- /holi:figure -->${definitions}`
      const instance = open(source)
      expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
      expect(instance.state.doc.firstChild?.firstChild?.type.name).toBe('image')
      expect(instance.state.doc.firstChild?.firstChild?.attrs.src).toContain('cat')
      const saved = instance.getMarkdown()
      expect(saved).toContain(expected)
      expect(saved).toContain('A **bold** and *italic* [label](https://example.com/a).')
      const reopened = open(saved)
      expect(reopened.state.doc.firstChild?.type.name, saved).toBe('documentFigure')
      expect(reopened.state.doc.firstChild?.lastChild?.textContent).toBe('A bold and italic label.')
      expect(reopened.getMarkdown().trimEnd()).toBe(saved.trimEnd())
      reopened.destroy()
      instance.destroy()
      editor = null
    }
  })

  it('adds captions to reference images without replacing reference syntax or definitions', () => {
    const source = '  ![Photo][photo]\n\n[photo]: ../assets/photo%20one.png "Photo title"'
    const instance = open(source)
    expect(instance.state.doc.firstChild?.type.name).toBe('image')
    expect(instance.state.doc.firstChild?.attrs.sourceMarkdown).toBe('  ![Photo][photo]')
    expect(addImageCaption(instance, 0)).toBe(true)
    instance.commands.insertContent('Photo caption')
    const saved = instance.getMarkdown()
    expect(saved).toContain('  ![Photo][photo]')
    expect(saved).toContain('[photo]: ../assets/photo%20one.png "Photo title"')
    const reopened = open(saved)
    expect(reopened.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(reopened.state.doc.firstChild?.firstChild?.attrs.src).toContain('photo%20one.png')
  })

  it('keeps reference image spelling through add and remove when its attributes are unchanged', () => {
    const source = '  ![Photo][photo]\n\n[photo]: ../assets/photo%20one.png "Photo title"'
    const instance = open(source)
    expect(instance.getMarkdown().trimEnd()).toBe(source)
    expect(addImageCaption(instance, 0)).toBe(true)
    instance.commands.insertContent('Photo caption')
    const captionedSource = instance.getMarkdown()
    expect(captionedSource).toContain('  ![Photo][photo]')
    expect(captionedSource).toContain('[photo]: ../assets/photo%20one.png "Photo title"')
    expect(removeCodeCaption(instance, 0)).toBe(true)
    expect(instance.getMarkdown().trimEnd()).toBe(source)
    const image = instance.state.doc.firstChild!
    instance.view.dispatch(
      instance.state.tr.setNodeMarkup(0, undefined, { ...image.attrs, alt: 'Edited photo' }),
    )
    expect(instance.getMarkdown()).toContain(
      '![Edited photo](../assets/photo%20one.png "Photo title")',
    )
  })

  it('adds and removes captions for remote images without rebuilding their visible attrs', () => {
    const instance = open('![A cat](https://example.com/cat.png "remote title")')
    const image = instance.state.doc.firstChild!
    expect(image.type.name).toBe('image')
    const imagePos = 0
    expect(addImageCaption(instance, imagePos)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(instance.state.doc.firstChild?.firstChild?.attrs).toMatchObject({
      src: 'https://example.com/cat.png',
      alt: 'A cat',
      title: 'remote title',
    })
    expect(instance.getMarkdown()).toContain('![A cat](https://example.com/cat.png "remote title")')
    instance.commands.undo()
    expect(instance.state.doc.firstChild?.type.name).toBe('image')
    instance.commands.redo()
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(removeCodeCaption(instance, 0)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('image')
  })

  it('keeps an image and its caption together through duplicate, undo, redo, delete, and clipboard paste', () => {
    const source =
      '<!-- holi:figure -->\n\n![cat](../assets/cat.png)\n\n<!-- holi:caption -->\n\nA **cat**\n\n<!-- /holi:figure -->'
    const instance = open(source)
    const target = blockTargetAtPos(instance.state.doc, 0)!
    instance.view.dispatch(duplicateBlock(instance.state, target)!)
    expect(
      instance.state.doc.content.content.filter((node) => node.type.name === 'documentFigure'),
    ).toHaveLength(2)
    const images: string[] = []
    const captions: string[] = []
    instance.state.doc.descendants((node) => {
      if (node.type.name === 'image') images.push(node.type.name)
      if (node.type.name === 'documentCaption') captions.push(node.type.name)
    })
    expect(images).toHaveLength(2)
    expect(captions).toHaveLength(2)
    instance.commands.undo()
    expect(
      instance.state.doc.content.content.filter((node) => node.type.name === 'documentFigure'),
    ).toHaveLength(1)
    instance.commands.redo()
    expect(
      instance.state.doc.content.content.filter((node) => node.type.name === 'documentFigure'),
    ).toHaveLength(2)
    const slice = instance.state.doc.slice(0, instance.state.doc.firstChild!.nodeSize)
    const clipboard = instance.view.serializeForClipboard(slice)
    const pasted = open('')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: {
        getData: (type: string) =>
          type === 'text/html'
            ? clipboard.dom.innerHTML
            : type === 'text/plain'
              ? 'clipboard fallback'
              : '',
      },
    })
    pasted.view.dom.dispatchEvent(event)
    expect(pasted.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(pasted.state.doc.firstChild?.childCount).toBe(2)
    expect(pasted.getMarkdown()).toContain('A **cat**')
    expect(pasted.getMarkdown()).toContain('![cat](../assets/cat.png)')
    instance.view.dispatch(
      instance.state.tr.setSelection(NodeSelection.create(instance.state.doc, 1)),
    )
    instance.view.dom.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }))
    expect(instance.state.selection).toBeInstanceOf(NodeSelection)
    expect((instance.state.selection as NodeSelection).node.type.name).toBe('documentFigure')
    instance.view.dispatch(
      instance.state.tr.setSelection(NodeSelection.create(instance.state.doc, 1)),
    )
    expect((instance.state.selection as NodeSelection).node.type.name).toBe('image')
    expect(instance.commands.deleteSelection()).toBe(true)
    expect(
      instance.state.doc.content.content.filter((node) => node.type.name === 'documentFigure'),
    ).toHaveLength(1)
    const remainingCaptions: string[] = []
    instance.state.doc.descendants((node) => {
      if (node.type.name === 'documentCaption') remainingCaptions.push(node.textContent)
    })
    expect(remainingCaptions).toEqual(['A cat'])
    expect(removeCodeCaption(instance, 0)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('image')
  })

  it('leaves empty and malformed image captions as their original image source', () => {
    const empty = open('![empty](../assets/empty.png)')
    expect(addImageCaption(empty, 0)).toBe(true)
    expect(empty.getMarkdown()).toContain('![empty](../assets/empty.png)')
    expect(empty.getMarkdown()).not.toContain('holi:figure')

    const malformed =
      '<!-- holi:figure -->\n\n![missing][not-defined]\n\n<!-- holi:caption -->\n\ncaption\n\n<!-- /holi:figure -->\n\nAfter.'
    const preserved = open(malformed)
    expect(preserved.state.doc.firstChild?.type.name).not.toBe('documentFigure')
    expect(preserved.getMarkdown()).toContain('![missing][not-defined]')
    expect(preserved.getMarkdown()).toContain('<!-- holi:caption -->')
    preserved.commands.setTextSelection(preserved.state.doc.content.size - 2)
    preserved.commands.insertContent('!')
    expect(preserved.getMarkdown()).toContain('<!-- /holi:figure -->')
    expect(preserved.getMarkdown()).toContain('After!')
  })

  it('parses captioned images through markdown insertion, paste, and external reload', () => {
    const source =
      '<!-- holi:figure -->\n\n![ref][asset]\n\n<!-- holi:caption -->\n\nFigure caption\n\n<!-- /holi:figure -->\n\n[asset]: ../assets/photo.png'
    const inserted = open('')
    inserted.commands.insertContent(source, { contentType: 'markdown' })
    expect(inserted.state.doc.firstChild?.type.name).toBe('documentFigure')
    const pasted = open('')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? source : '') },
    })
    pasted.view.dom.dispatchEvent(event)
    expect(pasted.state.doc.firstChild?.type.name).toBe('documentFigure')
    const reloaded = open('old')
    expect(applyReload(reloaded, source)).toBe(true)
    expect(reloaded.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(reloaded.getMarkdown().trimEnd()).toBe(source.trimEnd())
  })

  it('rejects stale image source metadata from HTML clipboard when visible attrs differ', () => {
    const instance = open('')
    instance.commands.setContent(
      '<figure data-holi-code-figure="" data-source-body="![hidden](../assets/hidden.png)" data-holi-source-image="[&quot;../assets/hidden.png&quot;,&quot;hidden&quot;,null]"><img src="https://example.com/visible.png" alt="visible"><figcaption>Caption</figcaption></figure>',
    )
    expect(instance.getMarkdown()).toContain('https://example.com/visible.png')
    expect(instance.getMarkdown()).not.toContain('hidden.png')
  })

  it('parses indented source fences on open, insertion, and reload without changing their bytes', () => {
    for (const indent of [' ', '  ', '   ']) {
      const source = `<!-- holi:figure -->\n\n${indent}~~~typescript extra\n${indent}const value = 1\n${indent}~~~\n\n<!-- holi:caption -->\n\ncaption\n\n<!-- /holi:figure -->`
      const instance = open(source)
      expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
      expect(instance.state.doc.firstChild?.firstChild?.textContent).toBe('const value = 1')
      expect(instance.getMarkdown()).toBe(source)
      expect(instance.getMarkdown()).not.toContain('holi-private-caption')

      const inserted = open('')
      inserted.commands.insertContent(source, { contentType: 'markdown' })
      expect(inserted.state.doc.firstChild?.type.name).toBe('documentFigure')

      const reloaded = open('ordinary')
      expect(applyReload(reloaded, source)).toBe(true)
      expect(reloaded.state.doc.firstChild?.type.name).toBe('documentFigure')
      expect(reloaded.getMarkdown()).toContain(
        `${indent}~~~typescript extra\n${indent}const value = 1\n${indent}~~~`,
      )
      expect(reloaded.getMarkdown()).not.toContain('holi-private-caption')
      instance.destroy()
      inserted.destroy()
      reloaded.destroy()
      editor = null
    }
  })

  it('uses the same caption codec for markdown insertion and plain-text paste', () => {
    const inserted = open('')
    inserted.commands.insertContent(captioned, { contentType: 'markdown' })
    expect(JSON.stringify(inserted.state.doc.toJSON())).toContain('documentFigure')

    const pasted = open('')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? captioned : '') },
    })
    pasted.view.dom.dispatchEvent(event)
    expect(JSON.stringify(pasted.state.doc.toJSON())).toContain('documentFigure')

    const locked = open('')
    locked.setEditable(false)
    const lockedPaste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(lockedPaste, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? captioned : '') },
    })
    locked.view.dom.dispatchEvent(lockedPaste)
    expect(JSON.stringify(locked.state.doc.toJSON())).not.toContain('documentFigure')
  })

  it('preserves trailing blank lines in code across repeated save and reopen cycles', () => {
    const source =
      '<!-- holi:figure -->\n\n```ts\nconst value = 1\n\n\n```\n\n<!-- holi:caption -->\n\ncaption\n\n<!-- /holi:figure -->'
    let current = source
    for (let cycle = 0; cycle < 3; cycle++) {
      const instance = open(current)
      expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
      current = instance.getMarkdown()
      expect(current).toContain('const value = 1\n\n\n```')
      instance.destroy()
      editor = null
    }
  })

  it('keeps edited code fenced and grows delimiters around embedded fence runs', () => {
    const instance = open(captioned)
    const code = instance.state.doc.firstChild!.firstChild!
    const from = 1 + 1
    instance.view.dispatch(instance.state.tr.insertText('new ``` line', from + code.content.size))
    const serialized = instance.getMarkdown()
    expect(serialized).toContain('```` typescript extra')
    expect(serialized).toContain('const value = 1new ``` line')
    expect(readMarkdownCodeCaptions(serialized)).toHaveLength(1)
    const reopened = open(serialized)
    expect(reopened.getMarkdown()).toBe(serialized)
    expect(reopened.state.doc.firstChild?.firstChild?.textContent).toContain('```')
  })

  it('saves captions on source fences with a framing newline and reopens them', () => {
    const source = '~~~ts\nconst value = 1\n~~~\n'
    const instance = open(source)
    expect(addCodeCaption(instance, 0)).toBe(true)
    instance.commands.insertContent('saved caption')
    const saved = instance.getMarkdown()
    expect(readMarkdownCodeCaptions(saved)).toHaveLength(1)
    const reopened = open(saved)
    expect(reopened.state.doc.firstChild?.lastChild?.textContent).toBe('saved caption')
    expect(reopened.state.doc.firstChild?.firstChild?.textContent).toBe('const value = 1')
  })

  it('round-trips an authored caption with leading spaces and literal brackets', () => {
    const instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    instance.commands.insertContent('  [name]')
    const markdown = instance.getMarkdown()
    expect(readMarkdownCodeCaptions(markdown), markdown).toHaveLength(1)
    const reopened = open(markdown)
    expect(reopened.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(reopened.state.doc.firstChild?.lastChild?.textContent).toBe('  [name]')
  })

  it('round-trips brackets and backslashes inside inline code across repeated saves', () => {
    let instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    const text = '[name] \\\\[nested\\\\] &#91;'
    const code = instance.schema.marks.code
    expect(code).toBeDefined()
    instance.view.dispatch(
      instance.state.tr
        .insertText(text, captionStart)
        .addMark(captionStart, captionStart + text.length, code!.create()),
    )
    for (let cycle = 0; cycle < 3; cycle++) {
      const markdown = instance.getMarkdown()
      expect(markdown).toContain('`[name] \\\\[nested\\\\] &#91;`')
      instance.destroy()
      editor = null
      instance = open(markdown)
      expect(instance.state.doc.firstChild?.lastChild?.textContent).toBe(text)
      expect(
        instance.state.doc.firstChild?.lastChild?.firstChild?.marks.map((mark) => mark.type.name),
      ).toContain('code')
    }
  })

  it('round-trips inline code with single and double backtick runs', () => {
    let instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    const text = 'single ` and double `` ticks'
    const code = instance.schema.marks.code!.create()
    instance.view.dispatch(
      instance.state.tr
        .insertText(text, captionStart)
        .addMark(captionStart, captionStart + text.length, code),
    )
    for (let cycle = 0; cycle < 3; cycle++) {
      const markdown = instance.getMarkdown()
      expect(readMarkdownCodeCaptions(markdown)).toHaveLength(1)
      instance.destroy()
      editor = null
      instance = open(markdown)
      const caption = instance.state.doc.firstChild!.lastChild!
      expect(caption.textContent).toBe(text)
      expect(caption.firstChild?.marks.map((mark) => mark.type.name)).toContain('code')
    }
  })

  it('keeps link destinations with brackets and adjacent supported formatting', () => {
    const instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    const text = 'label and bold'
    const linkMark = instance.schema.marks.link
    const boldMark = instance.schema.marks.bold
    expect(linkMark).toBeDefined()
    expect(boldMark).toBeDefined()
    const link = linkMark!.create({ href: 'https://example.com/[part]' })
    const bold = boldMark!.create()
    instance.view.dispatch(
      instance.state.tr
        .insertText(text, captionStart)
        .addMark(captionStart, captionStart + 5, link)
        .addMark(captionStart + 10, captionStart + text.length, bold),
    )
    let markdown = instance.getMarkdown()
    expect(markdown).toContain('[label](https://example.com/%5Bpart%5D)')
    expect(markdown).not.toContain('&#91;')
    expect(markdown).not.toContain('&#93;')
    expect(markdown).toContain('**bold**')
    for (let cycle = 0; cycle < 3; cycle++) {
      const reopened = open(markdown)
      expect(reopened.state.doc.firstChild?.lastChild?.textContent).toBe(text)
      const reopenedCaption = reopened.state.doc.firstChild?.lastChild
      const reopenedLink = reopenedCaption?.firstChild?.marks.find(
        (mark) => mark.type.name === 'link',
      )
      expect(reopenedLink?.attrs.href).toBe('https://example.com/%5Bpart%5D')
      markdown = reopened.getMarkdown()
      expect(markdown).toContain('[label](https://example.com/%5Bpart%5D)')
      expect(markdown).not.toMatch(/&#(?:91|93);/)
    }
  })

  it('round-trips nested linked and unlinked brackets without changing link coverage', () => {
    let instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    const text = 'outer [inner] and [linked [nested]]'
    const link = instance.schema.marks.link!.create({ href: 'https://example.com/path' })
    instance.view.dispatch(
      instance.state.tr
        .insertText(text, captionStart)
        .addMark(captionStart + 18, captionStart + text.length, link),
    )
    for (let cycle = 0; cycle < 3; cycle++) {
      const markdown = instance.getMarkdown()
      expect(readMarkdownCodeCaptions(markdown)).toHaveLength(1)
      instance.destroy()
      editor = null
      instance = open(markdown)
      const caption = instance.state.doc.firstChild!.lastChild!
      expect(caption.textContent).toBe(text)
      expect(caption.childCount).toBe(2)
      const linked = caption.child(1)
      expect(linked.text).toBe('[linked [nested]]')
      expect(linked.marks.map((mark) => mark.type.name)).toContain('link')
    }
  })

  it('does not replace bracket tokens inside link destinations', () => {
    const instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    const text = '[label]'
    const href = 'https://example.com/HOLICAPBRACKET0X'
    instance.view.dispatch(
      instance.state.tr
        .insertText(text, captionStart)
        .addMark(
          captionStart,
          captionStart + text.length,
          instance.schema.marks.link!.create({ href }),
        ),
    )
    const reopened = open(instance.getMarkdown())
    const caption = reopened.state.doc.firstChild!.lastChild!
    expect(caption.textContent).toBe(text)
    expect(caption.firstChild?.marks.find((mark) => mark.type.name === 'link')?.attrs.href).toBe(
      href,
    )
  })

  it('preserves authored literal entity text over repeated save and reopen cycles', () => {
    let instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    instance.view.dispatch(instance.state.tr.insertText('&#32;', captionStart))
    for (let cycle = 0; cycle < 3; cycle++) {
      const markdown = instance.getMarkdown()
      instance.destroy()
      editor = null
      instance = open(markdown)
      expect(instance.state.doc.firstChild?.lastChild?.textContent).toBe('&#32;')
    }
  })

  it('supports native strike marks in captions and preserves them on save and reopen', () => {
    const instance = open('```ts\nx\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const strike = instance.schema.marks.strike
    expect(strike).toBeDefined()
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    instance.view.dispatch(
      instance.state.tr
        .insertText('struck', captionStart)
        .addMark(captionStart, captionStart + 6, strike!.create()),
    )
    const markdown = instance.getMarkdown()
    expect(markdown).toContain('~~struck~~')
    const reopened = open(markdown)
    const text = reopened.state.doc.firstChild!.lastChild!.firstChild!
    expect(text.text).toBe('struck')
    expect(text.marks.map((mark) => mark.type.name)).toContain('strike')
  })

  it('joins multiline plain-text paste inside a caption without splitting its figure', () => {
    const instance = open(captioned)
    const caption = instance.state.doc.firstChild!.lastChild!
    const captionStart = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 1
    instance.commands.setTextSelection(captionStart + caption.content.size)
    expect(instance.state.selection.$from.parent.type.name).toBe('documentCaption')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: {
        getData: (type: string) => (type === 'text/plain' ? ' first line\nsecond line ' : ''),
      },
    })
    instance.view.dom.dispatchEvent(event)
    const figures = instance.state.doc.content.content.filter(
      (node) => node.type.name === 'documentFigure',
    )
    expect(figures).toHaveLength(1)
    expect(figures[0]?.childCount).toBe(2)
    expect(figures[0]?.firstChild?.textContent).toBe('const value = 1')
    expect(figures[0]?.lastChild?.type.name).toBe('documentCaption')
    expect(figures[0]?.lastChild?.textContent).toBe('A portable caption. first line second line ')
  })

  it('keeps the original code fence when the caption is edited', () => {
    const instance = open(captioned)
    const paragraph = instance.state.doc.firstChild!.lastChild!
    const from = 1 + instance.state.doc.firstChild!.firstChild!.nodeSize + 2
    instance.view.dispatch(
      instance.state.tr.insertText(' Updated', from + paragraph.content.size - 1),
    )
    const serialized = instance.getMarkdown()
    expect(serialized).toContain('~~~typescript extra\nconst value = 1\n~~~')
    expect(serialized).toContain('A **portable** caption. Updated')
  })

  it('preserves source fence style when a caption is added and removed', () => {
    for (const fence of ['~~~typescript extra', '````typescript extra']) {
      let instance = open(
        `${fence}\nconst value = 1\n${fence.slice(0, fence.startsWith('~') ? 3 : 4)}\n`,
      )
      expect(addCodeCaption(instance, 0)).toBe(true)
      instance.commands.insertContent('A caption')
      let markdown = instance.getMarkdown()
      expect(markdown).toContain(
        `${fence}\nconst value = 1\n${fence.slice(0, fence.startsWith('~') ? 3 : 4)}`,
      )
      expect(removeCodeCaption(instance, 0)).toBe(true)
      markdown = instance.getMarkdown()
      expect(markdown).toContain(
        `${fence}\nconst value = 1\n${fence.slice(0, fence.startsWith('~') ? 3 : 4)}`,
      )
      instance.destroy()
      editor = null
    }
  })

  it('preserves a parsed source fence when a caption is added to an existing code block', () => {
    const instance = open('~~~typescript extra\nconst value = 1\n~~~')
    expect(addCodeCaption(instance, 0)).toBe(true)
    instance.commands.insertContent('A caption')
    const markdown = instance.getMarkdown()
    expect(markdown).toContain('~~~typescript extra\nconst value = 1\n~~~')
    expect(readMarkdownCodeCaptions(markdown)).toHaveLength(1)
  })

  it('wraps and unwraps a code block as one block operation', () => {
    const original = '~~~typescript extra\nconst value = 1\n~~~'
    const instance = open(original)
    expect(addCodeCaption(instance, 0)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    instance.commands.undo()
    expect(instance.state.doc.firstChild?.type.name).toBe('codeBlock')
    instance.commands.redo()
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(removeCodeCaption(instance, 0)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('codeBlock')
    expect(instance.getMarkdown().trimEnd()).toBe(original)
  })

  it('uses a safe fence when removing a forged or edited figure fence', () => {
    const forged = `<figure data-holi-code-figure=""><pre data-holi-source-fence="HIDDEN REPLACEMENT" data-holi-source-fence-language="ts"><code class="language-ts">visiblecode</code></pre><figcaption>caption</figcaption></figure>`
    const forgedEditor = new Editor({
      extensions: createDocumentExtensions({
        folder: 'notes',
        placeholder: '',
        onOpenLink: () => undefined,
      }),
      content: forged,
      contentType: 'html',
    })
    expect(removeCodeCaption(forgedEditor, 0)).toBe(true)
    expect(forgedEditor.getMarkdown()).toContain('``` ts\nvisiblecode\n```')
    expect(forgedEditor.getMarkdown()).not.toContain('HIDDEN REPLACEMENT')
    forgedEditor.destroy()

    const instance = open(captioned)
    const code = instance.state.doc.firstChild!.firstChild!
    instance.view.dispatch(instance.state.tr.insertText('```\nAFTER', 2 + code.content.size))
    expect(removeCodeCaption(instance, 0)).toBe(true)
    const serialized = instance.getMarkdown()
    expect(serialized).toContain('```` typescript extra')
    const reopened = open(serialized)
    expect(reopened.state.doc.firstChild?.textContent).toContain('AFTER')
  })

  it('rejects clipboard fence metadata with a premature closing delimiter', () => {
    const visible = 'visible code\n```\nNOT PROSE'
    const source = `\`\`\`ts\n${visible}\n\`\`\``
    const attribute = source.replaceAll('\n', '&#10;')
    const instance = open('')
    instance.commands.setContent(
      `<figure data-holi-code-figure=""><pre data-holi-source-fence="${attribute}" data-holi-source-fence-language="ts"><code class="language-ts">${visible}</code></pre><figcaption>Caption</figcaption></figure>`,
    )
    expect(readMarkdownCodeCaptions(instance.getMarkdown())).toHaveLength(1)
    expect(removeCodeCaption(instance, 0)).toBe(true)
    const reopened = open(instance.getMarkdown())
    expect(reopened.state.doc.firstChild?.type.name).toBe('codeBlock')
    expect(reopened.state.doc.firstChild?.textContent).toBe(visible)
  })

  it('removes an imported caption without changing its source fence', () => {
    const instance = open(captioned)
    expect(removeCodeCaption(instance, 0)).toBe(true)
    expect(instance.getMarkdown().trimEnd()).toBe(`~~~typescript extra
const value = 1
~~~`)
  })

  it('parses captions through external reload and preserves Mermaid framing', () => {
    const instance = open('A paragraph.')
    expect(applyReload(instance, captioned)).toBe(true)
    expect(instance.state.doc.firstChild?.type.name).toBe('documentFigure')
    const mermaid =
      '<!-- holi:figure -->\n\n```Mermaid\ngraph TD\n```\n\n<!-- holi:caption -->\n\nDiagram\n\n<!-- /holi:figure -->'
    const mermaidEditor = open(mermaid)
    expect(mermaidEditor.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(mermaidEditor.getMarkdown()).toContain(mermaid)
  })

  it('intercepts Mod-Enter throughout figure code without changing the document', () => {
    const instance = open(captioned)
    const code = instance.state.doc.firstChild!.firstChild!
    for (const offset of [0, Math.floor(code.content.size / 2), code.content.size]) {
      instance.commands.setTextSelection(2 + offset)
      const beforeKey = instance.state.doc.toJSON()
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      instance.view.dom.dispatchEvent(event)
      expect(instance.state.doc.toJSON()).toEqual(beforeKey)
    }
    const ordinary = open('```ts\ncode\n```')
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    ordinary.view.dom.dispatchEvent(event)
    expect(ordinary.state.doc.firstChild?.type.name).toBe('codeBlock')
  })

  it('does not allow caption actions on locked documents or stale positions', () => {
    const instance = open('```ts\nlet x = 1\n```')
    instance.setEditable(false)
    expect(addCodeCaption(instance, 0)).toBe(false)
    expect(removeCodeCaption(instance, 0)).toBe(false)
    const image = open('![image](../image.png)')
    image.setEditable(false)
    expect(addImageCaption(image, 0)).toBe(false)
    image.setEditable(true)
    expect(addImageCaption(image, 1000)).toBe(false)
    image.destroy()
    editor = instance
    instance.setEditable(true)
    expect(removeCodeCaption(instance, 0)).toBe(false)
    expect(addCodeCaption(instance, 1000)).toBe(false)
  })

  it('leaves nested envelopes ordinary and rejects a valid inner envelope under malformed outer syntax', () => {
    const nested = `> ${captioned.replace(/\n/g, '\n> ')}`
    const quoted = open(nested)
    expect(JSON.stringify(quoted.state.doc.toJSON())).not.toContain('documentFigure')
    const listed = load(`- ${captioned.replace(/\n/g, '\n  ')}`)
    expect(JSON.stringify(listed.state.doc.toJSON())).not.toContain('documentFigure')

    const valid =
      '<!-- holi:figure -->\n\n```js\nx\n```\n\n<!-- holi:caption -->\n\nok\n\n<!-- /holi:figure -->'
    const malformedOuter = `<!-- holi:figure -->\n\nouter\n\n${valid}`
    const recovered = open(malformedOuter)
    expect(
      recovered.state.doc.content.content.filter((node) => node.type.name === 'documentFigure'),
    ).toHaveLength(1)
  })

  it('loads an envelope in a list item as valid ordinary blocks (#1396)', () => {
    const source = `- ${captioned.replace(/\n/g, '\n  ')}`
    const listed = open(source)
    listed.state.doc.check()
    expect(JSON.stringify(listed.state.doc.toJSON())).not.toContain('documentFigure')
    const saved = listed.getMarkdown()
    listed.destroy()
    const reopened = open(saved)
    reopened.state.doc.check()
    expect(reopened.getMarkdown()).toBe(saved)
  })

  it('authors Mermaid captions and does not turn malformed envelopes into figures', () => {
    const instance = open('```mermaid\ngraph TD\n```')
    expect(addCodeCaption(instance, 0)).toBe(true)
    const uppercase = open('```MERMAID\ngraph TD\n```')
    expect(addCodeCaption(uppercase, 0)).toBe(true)
    uppercase.destroy()
    instance.destroy()
    editor = null
    const malformed = '<!-- holi:figure -->\n\nhello\n\n<!-- /holi:figure -->'
    expect(open(malformed).getMarkdown()).toContain(malformed)
  })

  it('does not parse HTML figures nested in a list', () => {
    const source = open(captioned)
    const html = `<ul><li>${source.getHTML()}</li></ul>`
    const nested = new Editor({
      extensions: createDocumentExtensions({
        folder: 'notes',
        placeholder: '',
        onOpenLink: () => undefined,
      }),
      content: html,
      contentType: 'html',
    })
    expect(JSON.stringify(nested.state.doc.toJSON())).not.toContain('documentFigure')
    nested.destroy()
  })

  it('keeps caption envelopes pasted into ordinary code as literal code', () => {
    const instance = open('```md\n\n```')
    instance.commands.setTextSelection(3)
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? captioned : '') },
    })
    instance.view.dom.dispatchEvent(event)
    expect(instance.state.doc.firstChild?.type.name).toBe('codeBlock')
    expect(instance.state.doc.textContent).toContain('holi:figure')
  })

  it('parses an actual ProseMirror HTML clipboard slice without losing its caption', () => {
    const source = open(captioned)
    const slice = source.state.doc.slice(0, source.state.doc.content.size)
    const clipboard = source.view.serializeForClipboard(slice)
    const pasted = open('')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: {
        getData: (type: string) =>
          type === 'text/html'
            ? clipboard.dom.innerHTML
            : type === 'text/plain'
              ? 'clipboard fallback'
              : '',
      },
    })
    pasted.view.dom.dispatchEvent(event)
    expect(pasted.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(pasted.getMarkdown()).toContain('A **portable** caption.')
  })

  it('preserves full multiline reference definitions without activating protected examples', () => {
    const source = [
      '![Photo][photo]',
      '',
      '[photo]:',
      '  ../right.png',
      '  "right title"',
      '',
      '```md',
      '[photo]: ../wrong.png "wrong title"',
      '```',
    ].join('\n')
    const instance = open(source)
    expect(instance.state.doc.firstChild?.type.name).toBe('image')
    expect(instance.state.doc.firstChild?.attrs.src).toBe('../right.png')
    const saved = instance.getMarkdown()
    expect(saved).toContain('[photo]:\n  ../right.png\n  "right title"')
    expect(saved).toContain('[photo]: ../wrong.png "wrong title"')
    const reopened = open(saved)
    expect(reopened.state.doc.firstChild?.attrs.src).toBe('../right.png')
  })

  it('keeps envelopes in raw HTML opaque and restores their original bytes after edits', () => {
    const source = `<pre>\n${captioned}\n</pre>\n\nAfter.`
    const instance = open(source)
    expect(JSON.stringify(instance.state.doc.toJSON())).not.toContain('documentFigure')
    expect(instance.getMarkdown()).toContain(source)
    instance.commands.setTextSelection(instance.state.doc.content.size - 2)
    instance.commands.insertContent('!')
    expect(instance.getMarkdown()).toContain(`<pre>\n${captioned}\n</pre>`)
    expect(instance.getMarkdown()).not.toContain('holi-private-caption')
  })

  it('leaves envelopes with multiple body blocks entirely opaque', () => {
    const malformed = [
      '<!-- holi:figure -->',
      '',
      '![Photo](../photo.png)',
      '',
      'Important text that must survive.',
      '',
      '<!-- holi:caption -->',
      '',
      'Caption',
      '',
      '<!-- /holi:figure -->',
    ].join('\n')
    const instance = open(malformed)
    expect(JSON.stringify(instance.state.doc.toJSON())).not.toContain('documentFigure')
    expect(instance.getMarkdown()).toContain('Important text that must survive.')
  })

  it('promotes direct image copy and cut to the containing figure selection', () => {
    const instance = open(
      '<!-- holi:figure -->\n\n![Photo](../photo.png)\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->',
    )
    instance.view.dispatch(
      instance.state.tr.setSelection(NodeSelection.create(instance.state.doc, 1)),
    )
    instance.view.dom.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }))
    expect(instance.state.selection).toBeInstanceOf(NodeSelection)
    expect((instance.state.selection as NodeSelection).node.type.name).toBe('documentFigure')
    const copied = instance.view.serializeForClipboard(instance.state.selection.content())
    expect(copied.dom.innerHTML).toContain('figcaption')
    expect(copied.text).toContain('Caption')
    instance.view.dispatch(
      instance.state.tr.setSelection(NodeSelection.create(instance.state.doc, 1)),
    )
    instance.view.dom.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    expect(
      instance.state.doc.content.content.some((node) => node.type.name === 'documentFigure'),
    ).toBe(false)
    expect(instance.getMarkdown()).not.toContain('Caption')
  })

  it('rebases copied vault image URLs from the source note folder to the destination folder', () => {
    const source = open(
      '<!-- holi:figure -->\n\n![Photo](../assets/photo%20one.png "Title")\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->',
    )
    const html = source.getHTML()
    const target = open('', 'notes/deep')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/html' ? html : '') },
    })
    target.view.dom.dispatchEvent(event)
    const markdown = target.getMarkdown()
    expect(markdown).toContain('![Photo](../../assets/photo%20one.png "Title")')
    expect(markdown).not.toContain('holi-vault:')
    const reopened = open(markdown, 'notes/deep')
    expect(reopened.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(reopened.state.doc.firstChild?.firstChild?.attrs.src).toBe(
      '../../assets/photo%20one.png',
    )
    reopened.destroy()
    target.destroy()
  })

  it('materializes copied references so an empty document reopens the whole figure', () => {
    const source =
      '<!-- holi:figure -->\n\n![Photo][photo]\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->\n\n[photo]: ../photo.png "Title"'
    const instance = open(source)
    const clipboard = instance.view.serializeForClipboard(
      instance.state.doc.slice(0, instance.state.doc.firstChild!.nodeSize),
    )
    const target = open('')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/html' ? clipboard.dom.innerHTML : '') },
    })
    target.view.dom.dispatchEvent(event)
    const saved = target.getMarkdown()
    expect(saved).toContain('![Photo](../photo.png "Title")')
    expect(saved).not.toContain('![Photo][photo]')
    expect(saved).not.toContain('[photo]:')
    const reopened = open(saved)
    expect(reopened.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(reopened.state.doc.firstChild?.firstChild?.attrs.src).toBe('../photo.png')
  })

  it('retains validated reference metadata when removing a caption after reopen', () => {
    const source =
      '<!-- holi:figure -->\n\n  ![Photo][photo]\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->\n\n[photo]: ../photo.png "Title"'
    const reopened = open(open(source).getMarkdown())
    expect(removeCodeCaption(reopened, 0)).toBe(true)
    expect(reopened.getMarkdown()).toContain('  ![Photo][photo]')
    expect(reopened.getMarkdown()).toContain('[photo]: ../photo.png "Title"')
  })

  it('does not reuse image provenance after image attributes change', () => {
    const instance = open('![Old](../old.png)')
    instance.view.dispatch(
      instance.state.tr.setNodeMarkup(0, undefined, {
        ...instance.state.doc.firstChild!.attrs,
        src: '../new.png',
        alt: 'New',
      }),
    )
    expect(addImageCaption(instance, 0)).toBe(true)
    instance.commands.insertContent('Caption')
    expect(instance.getMarkdown()).toContain('![New](../new.png)')
    expect(instance.getMarkdown()).not.toContain('old.png')
  })

  it('rejects conflicting source-body claims in clipboard HTML', () => {
    const instance = open('')
    instance.commands.setContent(
      '<figure data-holi-code-figure="" data-source-body="![Hidden](../hidden.png)" data-holi-source-image="[&quot;../hidden.png&quot;,&quot;Hidden&quot;,null]"><img src="https://example.com/visible.png" alt="Visible"><figcaption>Caption</figcaption></figure>',
    )
    expect(instance.getMarkdown()).toContain('https://example.com/visible.png')
    expect(instance.getMarkdown()).not.toContain('hidden.png')
  })

  it('retains portable caption formatting through HTML clipboard serialization', () => {
    const instance = open(captioned)
    const html = instance.getHTML()
    expect(html).toContain('data-holi-code-figure')
    expect(html).toContain('<strong>portable</strong>')
    const reparsed = new Editor({
      extensions: createDocumentExtensions({
        folder: 'notes',
        placeholder: '',
        onOpenLink: () => undefined,
      }),
      content: html.replace('>const value = 1</code>', '>const value = 2</code>'),
      contentType: 'html',
    })
    expect(reparsed.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(reparsed.state.doc.firstChild?.lastChild?.textContent).toContain('portable')
    expect(reparsed.getMarkdown()).toContain('const value = 2')
    expect(reparsed.getMarkdown()).not.toContain('const value = 1')
    expect(readMarkdownCodeCaptions(reparsed.getMarkdown())).toHaveLength(1)
    reparsed.destroy()
  })
})

describe('image markdown destinations', () => {
  it('delimits valid destinations with spaces and encodes angle delimiters', () => {
    expect(renderImageMarkdown({ src: 'assets/my image (draft).png', alt: 'chart' })).toBe(
      '![chart](<assets/my image (draft).png>)',
    )
    expect(renderImageMarkdown({ src: 'assets/a<b>.png' })).toBe('![](<assets/a%3Cb%3E.png>)')
    expect(renderImageMarkdown({ src: 'assets/chart.png' })).toBe('![](assets/chart.png)')
  })
})

describe('figure clipboard markdown', () => {
  it('keeps partial caption text, marks, and following paragraphs', () => {
    const instance = open(
      '<!-- holi:figure -->\n\n![first](first.png)\n\n<!-- holi:caption -->\n\nA **bold** caption.\n\n<!-- /holi:figure -->\n\nFollowing paragraph.',
    )
    let captionPos = -1
    instance.state.doc.descendants((node, pos) => {
      if (node.type.name === 'documentCaption') captionPos = pos
    })
    const start = captionPos + 1 + 'A '.length
    const end = instance.state.doc.content.size
    const clipboard = instance.view.serializeForClipboard(instance.state.doc.slice(start, end))

    expect(clipboard.text).toContain('**bold** caption.')
    expect(clipboard.text).toContain('Following paragraph.')
    expect(clipboard.text).not.toContain('holi:figure')
  })

  it('copies complete images with spaced paths as portable markdown and reopens them', () => {
    const source =
      '<!-- holi:figure -->\n\n![Photo](<assets/my photo (draft).png> "Title")\n\n<!-- holi:caption -->\n\nCaption\n\n<!-- /holi:figure -->'
    const instance = open(source)
    const figure = instance.state.doc.firstChild!
    const clipboard = instance.view.serializeForClipboard(
      instance.state.doc.slice(0, figure.nodeSize),
    )

    expect(clipboard.text).toContain('![Photo](<assets/my photo (draft).png> "Title")')
    expect(clipboard.text).not.toContain('data-holi-')
    const reopened = open(clipboard.text)
    expect(reopened.state.doc.firstChild?.type.name).toBe('documentFigure')
    expect(reopened.state.doc.firstChild?.firstChild?.attrs).toMatchObject({
      src: 'assets/my photo (draft).png',
      alt: 'Photo',
      title: 'Title',
    })
  })

  it('keeps complete figures whole in a mixed slice with a partial figure edge', () => {
    const instance = open(
      '<!-- holi:figure -->\n\n![first](first.png)\n\n<!-- holi:caption -->\n\nFirst caption.\n\n<!-- /holi:figure -->\n\n<!-- holi:figure -->\n\n![second](second.png)\n\n<!-- holi:caption -->\n\nSecond **bold** caption.\n\n<!-- /holi:figure -->',
    )
    const figures: Array<{ pos: number; nodeSize: number }> = []
    let captionPos = -1
    instance.state.doc.descendants((node, pos) => {
      if (node.type.name === 'documentFigure') figures.push({ pos, nodeSize: node.nodeSize })
      if (node.type.name === 'documentCaption' && captionPos < 0) captionPos = pos
    })
    const from = captionPos + 1 + 'First '.length
    const to = figures[1]!.pos + figures[1]!.nodeSize
    const clipboard = instance.view.serializeForClipboard(instance.state.doc.slice(from, to))

    expect(clipboard.text).toContain('caption.')
    expect(clipboard.text).toContain('<!-- holi:figure -->')
    expect(clipboard.text).toContain('![second](second.png)')
    expect(clipboard.text).toContain('Second **bold** caption.')
  })
})
