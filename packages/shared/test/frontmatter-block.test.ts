import { describe, expect, test } from 'vitest'
import { headYaml, withHeadYaml } from '../src/frontmatter'
import { isRowEditable, scalarFromText } from '../src/frontmatter-schema'
import { editYamlMapping, readYamlMapping } from '../src/yaml-document'

/** What the frontmatter block does with a document's head: read the YAML,
 *  edit one key, put the YAML back between the fences. */
const edit = (head: string, changes: Record<string, unknown>): string =>
  withHeadYaml(head, editYamlMapping(headYaml(head) ?? '', changes))

describe('the frontmatter block round trip', () => {
  test('a head read and put back unchanged is the same bytes', () => {
    const head = '---\n# about\ntitle: x   # trailing\nlist: [a, b]\n---\n\n\n'
    expect(withHeadYaml(head, headYaml(head)!)).toBe(head)
  })

  test('keys the block does not know, their order and comments survive an edit', () => {
    const head = '---\nzeta: 1\n# why\nsource: "https://x"\nalpha: true\ntags:\n  - a\n---\n\n'
    expect(edit(head, { tags: ['a', 'b'] })).toBe(
      '---\nzeta: 1\n# why\nsource: "https://x"\nalpha: true\ntags:\n  - a\n  - b\n---\n\n',
    )
  })

  test('quoting, flow lists and trailing comments of other keys survive an edit', () => {
    const head = "---\ntitle: x # trailing\nlist: [a, b]\nq: 'single'\n---\n"
    expect(edit(head, { tags: ['a'] })).toBe(
      "---\ntitle: x # trailing\nlist: [ a, b ]\nq: 'single'\ntags:\n  - a\n---\n",
    )
  })

  test('a multiline value keeps its block style when another key is edited', () => {
    const head = '---\nsummary: |\n  first line\n  second line\ntags: []\n---\n'
    const after = edit(head, { tags: ['x'] })
    expect(after).toContain('summary: |\n  first line\n  second line\n')
    expect(readYamlMapping(headYaml(after)!)).toEqual({
      summary: 'first line\nsecond line\n',
      tags: ['x'],
    })
  })

  test('aliases that cannot become safe property rows fall back to YAML', () => {
    expect(readYamlMapping('value: *missing')).toBeNull()
    expect(readYamlMapping('value: &self [*self]')).toBeNull()
  })

  test('an empty block reads as no keys and takes the first one', () => {
    expect(headYaml('---\n---\n')).toBe('')
    expect(readYamlMapping('')).toEqual({})
    expect(edit('---\n---\n', { tags: ['a'] })).toBe('---\ntags:\n  - a\n---\n')
  })

  test('a document with no head gains one only when a value is given', () => {
    expect(headYaml('')).toBeNull()
    expect(edit('', { tags: ['a'] })).toBe('---\ntags:\n  - a\n---\n\n')
    expect(edit('', { tags: undefined })).toBe('')
  })

  test('clearing the last key keeps the fences that were there', () => {
    expect(edit('---\ntags:\n  - a\n---\n\n', { tags: undefined })).toBe('---\n---\n\n')
  })
})

describe('reading a typed value', () => {
  test('a number or boolean stays one while the text still reads as one', () => {
    expect(scalarFromText('4', 3)).toBe(4)
    expect(scalarFromText('false', true)).toBe(false)
    expect(scalarFromText('four', 3)).toBe('four')
    expect(scalarFromText('4', 'x')).toBe('4')
  })

  test('nested maps and mixed lists are edited as YAML, not as rows', () => {
    expect([undefined, 'x', 3, ['a']].map(isRowEditable)).toEqual([true, true, true, true])
    expect([{ a: 1 }, [1, 'a']].map(isRowEditable)).toEqual([false, false])
  })
})
