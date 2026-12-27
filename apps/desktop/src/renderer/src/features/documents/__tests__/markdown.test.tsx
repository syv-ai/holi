import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'

import { RichTextTable } from '@/features/documents/rich-text/rich-text-table'

import { createDocumentExtensions } from '../document-extensions'
import { joinDocument, splitDocument } from '../markdown'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

function roundTrip(markdown: string): string {
  editor = new Editor({
    extensions: [
      ...createDocumentExtensions({
        folder: 'notes',
        placeholder: '',
        onOpenLink: () => undefined,
      }),
      RichTextTable,
    ],
    content: markdown,
    contentType: 'markdown',
  })
  return checkedEditor(editor).getMarkdown()
}

function listItems(): string[] {
  const items: string[] = []
  editor!.state.doc.descendants((node) => {
    if (node.type.name !== 'listItem' && node.type.name !== 'taskItem') return
    const children: string[] = []
    node.forEach((child) =>
      children.push(
        child.type.name === 'paragraph' || child.isText
          ? `${child.type.name}:${child.textContent}`
          : child.type.name,
      ),
    )
    items.push(`${node.type.name}(${children.join(' ')})`)
  })
  return items
}

describe('splitDocument', () => {
  it('keeps the frontmatter verbatim and joins it back', () => {
    const text = '---\ntitle: Plan\ntags: [a, b]\n---\n\n# Plan\n\nBody\n'
    const { head, body } = splitDocument(text)
    expect(head).toBe('---\ntitle: Plan\ntags: [a, b]\n---\n\n')
    expect(body).toBe('# Plan\n\nBody\n')
    expect(joinDocument(head, body)).toBe(text)
  })

  it('treats a file without a fence as all body', () => {
    expect(splitDocument('# Hi\n')).toEqual({ head: '', body: '# Hi\n' })
  })
})

describe('markdown round trip', () => {
  const cases: [string, string][] = [
    ['headings and paragraphs', '# Title\n\n## Section\n\nA paragraph.'],
    ['inline marks', 'Some **bold**, *italic*, ~~struck~~ and `code`.'],
    ['links', 'A [link](https://holi.app) here.'],
    ['bullet list', '- one\n- two\n  - nested'],
    ['ordered list', '1. first\n2. second'],
    ['task list', '- [ ] open\n- [x] done'],
    ['blockquote', '> quoted'],
    ['code fence', '```ts\nconst a = 1\n```'],
    ['wiki link', 'See [[Project plan]] and [[notes/Ideas|ideas]].'],
    ['image', '![A chart](assets/chart.png)'],
    ['rule', 'Above\n\n---\n\nBelow'],
    ['highlight', 'Some ==marked== text.'],
    ['html block', '<details>\n<summary>More</summary>\nHidden\n</details>'],
    ['hard break', 'line one  \nline two'],
  ]
  for (const [name, markdown] of cases) {
    it(name, () => {
      expect(roundTrip(markdown).trim()).toBe(markdown)
    })
  }

  it.each([
    '1. a\n   <div>\n   html\n   </div>',
    '1. ```\n   code\n   ```',
    '- # h\n  tail',
    '- > q\n\n  tail',
    '- - a\n    tail',
    '- ```\n  code\n  ```',
    '1. > a',
    '1. a\n\n   ---\n\n   b',
    '1. a\n\n   ![img](x.png)',
    '- a\n  - b\n\n  ![alt](x.png)',
    '- a\n  \\- esc',
    '- a\n  1\\. literal',
    '- \\- literal',
    '1. [x] done\n2. [ ] pending',
    '1. [x] done\n2. plain',
    '0. zero',
    '1. first\n10. tenth',
    '1. first\n\n2. next',
    '- one\n\n- two',
    '1. a\n   - b\n     1. c\n        d',
  ])('preserves list structure and markers: %s', (source) => {
    const saved = roundTrip(source)
    const shape = listItems()
    expect(saved).toBe(source)
    editor?.destroy()
    expect(roundTrip(saved)).toBe(saved)
    expect(listItems()).toEqual(shape)
  })

  it.each([
    ['a continuation line', '1. a\n   b'],
    ['three paragraphs', '1. a\n\n   b\n\n   c\n2. d'],
    ['a continuation line under a two-digit marker', '10. a\n    b'],
    ['three paragraphs under a two-digit marker', '10. a\n\n    b\n\n    c'],
    ['a continuation line in a nested item', '1. a\n   1. x\n      y'],
    ['a paragraph after a code block', '1. a\n   ```ts\n   code\n   ```\n\n   after'],
    ['a paragraph after a nested list', '1. a\n\n   b\n   - one\n   - two\n\n   c'],
    ['a continuation line in a bullet item', '- a\n  b'],
    ['a hard break', '1. a  \n   b'],
    ['a continuation line inside a quote', '> 1. a\n>    b'],
    ['three paragraphs inside a quote', '> 1. a\n>\n>    b\n>\n>    c'],
    ['three paragraphs in a task item', '- [ ] a\n\n  b\n\n  c'],
  ])('saves a list item with %s unchanged, however often', (_, markdown) => {
    const saved = roundTrip(markdown)
    expect(saved).toBe(markdown)
    editor?.destroy()
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    [
      'three paragraphs in a nested ordered item',
      '1. a\n   1. x\n\n      y\n\n      z',
      '1. a\n   1. x\n\n      y\n\n      z',
    ],
    [
      'a second paragraph in a task under an ordered item',
      '1. a\n   - [ ] t1\n\n     second',
      '1. a\n   - [ ] t1\n\n     second',
    ],
    [
      'text after a code fence in an ordered item under a bullet',
      '- a\n  1. b\n     ```\n     c\n     ```\n     tail',
      '- a\n  1. b\n     ```\n     c\n     ```\n\n     tail',
    ],
    ['a continuation line under a parenthesis marker', '1) a\n   b', '1) a\n   b'],
    ['nested first with lazy continuation', '- - a\n  tail', '- - a\n    tail'],
    ['rule first in bullet', '- ***\n  tail', '- ***\n\n  tail'],
    ['rule in bullet', '- a\n  ***\n  tail', '- a\n\n  ---\n\n  tail'],
    ['a continuation line at the margin', '1. a\nb', '1. a\n   b'],
  ])('settles %s after one save', (_, markdown, settled) => {
    const saved = roundTrip(markdown)
    expect(saved).toBe(settled)
    editor?.destroy()
    expect(roundTrip(saved)).toBe(saved)
  })

  it('preserves a standalone image after a nested ordered-list code fence across saves', () => {
    const source = '- **a**\n  1. b\n     ```\n     c\n     ```\n\n     ![alt](x.png)'
    let saved = source
    for (let cycle = 0; cycle < 3; cycle++) {
      saved = roundTrip(saved)
      expect(listItems()).toEqual([
        'listItem(paragraph:a orderedList)',
        'listItem(paragraph:b codeBlock image)',
      ])
      expect(saved).toContain('**a**')
      expect(saved).toContain('![alt](x.png)')
    }
  })

  it('keeps merge-conflict alternatives inside a fenced block with its language', () => {
    const source =
      'Before.\n\n```md\n<<<<<<< local\nlocal version\n=======\nincoming version\n>>>>>>> incoming\n```\n\nAfter.'
    const saved = roundTrip(source)
    expect(saved).toContain(
      '```md\n<<<<<<< local\nlocal version\n=======\nincoming version\n>>>>>>> incoming\n```',
    )
    expect(saved).toContain('Before.')
    expect(saved).toContain('After.')
  })

  it('table', () => {
    expect(roundTrip('| Name | Role |\n| --- | --- |\n| Ada | Lead |').trim()).toBe(
      '| Name | Role |\n| ---- | ---- |\n| Ada  | Lead |',
    )
  })

  it.each([
    [
      'a second paragraph in a task under a bullet',
      '- a\n  - [ ] t1\n\n    second',
      ['listItem(paragraph:a taskList)', 'taskItem(paragraph:t1 paragraph:second)'],
    ],
    [
      'three paragraphs in a task under a bullet',
      '- a\n  - [ ] t1\n\n    second\n\n    third',
      ['listItem(paragraph:a taskList)', 'taskItem(paragraph:t1 paragraph:second paragraph:third)'],
    ],
    [
      'a line continuing a bullet after its task',
      '- a\n  - [ ] t1\ncont',
      ['listItem(paragraph:a taskList paragraph:cont)', 'taskItem(paragraph:t1)'],
    ],
    [
      'text after a code fence in a bullet',
      '- a\n  ```\n  c\n  ```\n  tail',
      ['listItem(paragraph:a codeBlock paragraph:tail)'],
    ],
    [
      'a bullet paragraph after a task with two paragraphs',
      '- a\n  - [ ] t1\n\n    second\n\n  tail',
      ['listItem(paragraph:a taskList paragraph:tail)', 'taskItem(paragraph:t1 paragraph:second)'],
    ],
    [
      'marks in a line continuing a bullet',
      '- a\n  - [ ] t1\n\n  **bold** tail',
      ['listItem(paragraph:a taskList paragraph:bold tail)', 'taskItem(paragraph:t1)'],
    ],
    [
      'a second paragraph in an ordered item under a bullet',
      '- a\n  1. b\n\n     second',
      ['listItem(paragraph:a orderedList)', 'listItem(paragraph:b paragraph:second)'],
    ],
    [
      'marks in a second paragraph in an ordered item under a bullet',
      '- a\n  1. b\n\n     **bold** tail',
      ['listItem(paragraph:a orderedList)', 'listItem(paragraph:b paragraph:bold tail)'],
    ],
    ['text under an ordered marker alone on its line', '1.\n   foo', ['listItem(paragraph:foo)']],
    [
      'an image after a code fence in a bullet',
      '- a\n  ```\n  c\n  ```\n  ![alt](x.png)',
      ['listItem(paragraph:a codeBlock image)'],
    ],
    [
      'an image after a code fence in an ordered item under a bullet',
      '- **a**\n  1. b\n     ```\n     c\n     ```\n\n     ![alt](x.png)',
      ['listItem(paragraph:a orderedList)', 'listItem(paragraph:b codeBlock image)'],
    ],
  ])('keeps %s as blocks across save and reload', (_name, markdown, items) => {
    const saved = roundTrip(markdown)
    expect(listItems()).toEqual(items)
    editor!.destroy()
    expect(roundTrip(saved)).toBe(saved)
    expect(listItems()).toEqual(items)
  })

  it('renders footnote definitions as formatted notes while preserving their markdown', () => {
    const source = 'A statement with a footnote[^note].\n\n[^note]: A note with **emphasis**.'
    const saved = roundTrip(source)
    const rendered = editor!.view.dom

    const note = rendered.querySelector('ol li')
    expect(note).not.toBeNull()
    expect(note?.textContent).toContain('A note with emphasis.')
    expect(rendered.textContent).not.toContain('[^note]:')
    expect(rendered.querySelector('strong')?.textContent).toBe('emphasis')
    expect(rendered.querySelector('a[href^="#"]')).not.toBeNull()
    expect(saved).toContain('footnote[^note]')
    expect(saved).toContain('[^note]: A note with **emphasis**.')
  })

  it('keeps reference definitions intact across CRLF and mixed newlines', () => {
    const source =
      '---\r\ntitle: Kept\r\n---\r\n\r\n![Alt][chart]\r\n\r\n<!-- holi:figure -->\n![Fig](images/a.png)\n<!-- /holi:figure -->\r\n\r\n[chart]: images/chart.png \"chart title\"\r\n'
    const { head, body } = splitDocument(source)
    expect(head).toBe('---\ntitle: Kept\n---\n\n')
    const saved = roundTrip(body)
    expect(saved).toContain('[chart]: images/chart.png \"chart title\"')
    expect(saved).toContain('<!-- holi:figure -->')
    expect(saved).toContain('images/a.png')
  })

  it('does not duplicate definitions retained inside malformed envelopes on repeated saves', () => {
    let saved =
      '![Other][ref]\n\n<!-- holi:figure -->\n\n![Photo](../photo.png)\n\n[ref]: ../other.png "Title"\n\nAfter.'
    for (let cycle = 0; cycle < 3; cycle++) saved = roundTrip(saved)
    expect(saved.match(/\[ref\]:/g)).toHaveLength(1)
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['blockquote', '> [photo]: ../photo.png "Nested title"'],
    ['list item', '- label\n\n  [photo]: ../photo.png "Nested title"'],
  ])(
    'keeps %s reference definitions in place through repeated reopen-save cycles',
    (_, definition) => {
      const source = `![Photo][photo]\n\n${definition}`
      let saved = source
      for (let cycle = 0; cycle < 3; cycle++) {
        saved = roundTrip(saved)
        expect(saved.replace(/^ +$/gm, '')).toContain(definition)
        expect(editor?.state.doc.firstChild?.type.name).toBe('image')
        expect(editor?.state.doc.firstChild?.attrs.src).toBe('../photo.png')
      }
      expect(saved).toMatch(/> \[photo\]:|  \[photo\]:/)
    },
  )

  it('preserves first-definition precedence when an earlier opaque envelope has a duplicate', () => {
    const opaque =
      '<!-- holi:figure -->\n\n![Other](../other.png)\n\n[photo]: ../wrong.png\n\nAfter.'
    const source = `![Photo][photo]\n\n[photo]: ../right.png\n\n${opaque}`
    let saved = source
    for (let cycle = 0; cycle < 3; cycle++) {
      saved = roundTrip(saved)
      expect(editor?.state.doc.firstChild?.type.name).toBe('image')
      expect(editor?.state.doc.firstChild?.attrs.src).toBe('../right.png')
    }
    expect(saved.indexOf('[photo]: ../right.png')).toBeLessThan(
      saved.indexOf('[photo]: ../wrong.png'),
    )
    expect(saved).toContain(opaque)
  })
})
