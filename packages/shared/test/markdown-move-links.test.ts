import { describe, expect, it } from 'vitest'
import { rewriteMarkdownMoveLinks, rewriteNoteMoveLinks } from '../src/markdown-move-links'

describe('Markdown move targets', () => {
  it('relocates inline links/images without changing frontmatter, code or source layout', () => {
    const source =
      '\uFEFF---\r\ntitle: "[x](cover.png)"\r\n---\n![photo](../assets/a%20b.png?raw=1#part)\r\n[a](<sub/file.md> "title")\n`[x](code.md)`\n```md\n[x](example.md)\n```\r\n[web](https://example.com/a.md) [heading](#top) [root](/root.md)\n'
    expect(
      rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'archive/deep/note.md'),
    ).toBe(
      '\uFEFF---\r\ntitle: "[x](cover.png)"\r\n---\n![photo](../../assets/a%20b.png?raw=1#part)\r\n[a](<../../old/sub/file.md> "title")\n`[x](code.md)`\n```md\n[x](example.md)\n```\r\n[web](https://example.com/a.md) [heading](#top) [root](/root.md)\n',
    )
  })

  it('updates incoming targets and self-links without redirecting unrelated notes', () => {
    const source = '[target](../old/note.md?q=1#h) ![peer](peer.png) [other](../other.md)'
    expect(rewriteMarkdownMoveLinks(source, 'notes/in.md', 'old/note.md', 'new/note.md')).toBe(
      '[target](../new/note.md?q=1#h) ![peer](peer.png) [other](../other.md)',
    )
    expect(
      rewriteMarkdownMoveLinks(
        '[self](note.md#h) [peer](peer.md)',
        'old/note.md',
        'old/note.md',
        'old/renamed.md',
      ),
    ).toBe('[self](renamed.md#h) [peer](peer.md)')
  })

  it('retains destination semantics for escaped, encoded and nested names', () => {
    const source =
      '[escaped](a\\(b\\).md) [nested](dir/a(b).md) [encoded](a%23b%3Fc.md#part) [unicode](路径.md)'
    expect(
      rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/nested/note.md'),
    ).toBe(
      '[escaped](../../old/a%28b%29.md) [nested](../../old/dir/a%28b%29.md) [encoded](../../old/a%23b%3Fc.md#part) [unicode](../../old/%E8%B7%AF%E5%BE%84.md)',
    )
  })

  it('decodes Markdown entities without changing suffix spelling or encoded delimiters', () => {
    const source =
      '[amp](a&amp;b.md?x=1&amp;y=2) [hash](a&#35;part) [encoded](a%23b.md) [escaped](a\\&amp;b.md)'
    expect(rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/note.md')).toBe(
      '[amp](../old/a%26b.md?x=1&amp;y=2) [hash](../old/a&#35;part) [encoded](../old/a%23b.md) [escaped](../old/a%26amp%3Bb.md)',
    )
  })

  it('preserves escaped angle targets for outgoing and incoming links', () => {
    expect(
      rewriteMarkdownMoveLinks(
        '[asset](<a\\>b.png>) [other](<a\\<b.png>)',
        'old/note.md',
        'old/note.md',
        'new/note.md',
      ),
    ).toBe('[asset](<../old/a%3Eb.png>) [other](<../old/a%3Cb.png>)')
    expect(
      rewriteMarkdownMoveLinks(
        '[note](<../old/a\\>b.md>)',
        'notes/ref.md',
        'old/a>b.md',
        'new/a>b.md',
      ),
    ).toBe('[note](<../new/a%3Eb.md>)')
  })

  it('leaves malformed nesting untouched while relocating valid neighboring links', () => {
    const source = '[bad](a(b "title") [ok](a(b).md "title") [escaped](a\\(b\\).md)'
    expect(rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/note.md')).toBe(
      '[bad](a(b "title") [ok](../old/a%28b%29.md "title") [escaped](../old/a%28b%29.md)',
    )
  })

  it('relocates valid Unicode whitespace filenames in outgoing and incoming links', () => {
    expect(
      rewriteMarkdownMoveLinks(
        '[asset](a\u00a0b.png)',
        'old/note.md',
        'old/note.md',
        'new/note.md',
      ),
    ).toBe('[asset](../old/a%C2%A0b.png)')
    expect(
      rewriteMarkdownMoveLinks(
        '[note](../old/a\u00a0b.md)',
        'notes/ref.md',
        'old/a\u00a0b.md',
        'new/a\u00a0b.md',
      ),
    ).toBe('[note](../new/a%C2%A0b.md)')
  })

  it('leaves malformed titles untouched while relocating valid title variants', () => {
    const source =
      '[bad](a.png (ti(tle)) [escaped](asset.png (ti\\(tle)) [quoted](asset.png "ti(tle")'
    expect(rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/note.md')).toBe(
      '[bad](a.png (ti(tle)) [escaped](../old/asset.png (ti\\(tle)) [quoted](../old/asset.png "ti(tle")',
    )
  })

  it('relocates bare destinations containing noninitial angle characters', () => {
    expect(
      rewriteMarkdownMoveLinks(
        '[greater](a>b.png) [less](a<b.png)',
        'old/note.md',
        'old/note.md',
        'new/note.md',
      ),
    ).toBe('[greater](../old/a%3Eb.png) [less](../old/a%3Cb.png)')
    expect(
      rewriteMarkdownMoveLinks('[note](../old/a>b.md)', 'notes/ref.md', 'old/a>b.md', 'new/a>b.md'),
    ).toBe('[note](../new/a%3Eb.md)')
    expect(
      rewriteMarkdownMoveLinks('[note](../old/a<b.md)', 'notes/ref.md', 'old/a<b.md', 'new/a<b.md'),
    ).toBe('[note](../new/a%3Cb.md)')
  })

  it('rewrites reference definitions while preserving their labels and titles', () => {
    const source = '[target][note]\n\n[note]: ../old/note.md?raw=1 "title"\n'
    expect(rewriteMarkdownMoveLinks(source, 'notes/ref.md', 'old/note.md', 'new/note.md')).toBe(
      '[target][note]\n\n[note]: ../new/note.md?raw=1 "title"\n',
    )
  })

  it('changes only parsed reference destinations across reference usage forms and containers', () => {
    const source =
      '\uFEFF---\r\nvalue: x\r\n[meta]: peer.md\r\n---\r\n[full][A] [A][] [A] ![A]\r\n\r\n[A]: <a\\>b.md?x=1&amp;y=2#Part> "keep title"\r\n\r\n> [quoted]: a%20b.md\r\n\r\n- item\r\n\r\n  [nested]: a\\(b\\).md\r\n\r\n[split]:\r\n  peer.md\r\n  (keep title)\r\n'
    expect(rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/note.md')).toBe(
      '\uFEFF---\r\nvalue: x\r\n[meta]: peer.md\r\n---\r\n[full][A] [A][] [A] ![A]\r\n\r\n[A]: <../old/a%3Eb.md?x=1&amp;y=2#Part> "keep title"\r\n\r\n> [quoted]: ../old/a%20b.md\r\n\r\n- item\r\n\r\n  [nested]: ../old/a%28b%29.md\r\n\r\n[split]:\r\n  ../old/peer.md\r\n  (keep title)\r\n',
    )
  })

  it('matches encoded and escaped incoming references without touching unrelated destinations or usages', () => {
    const source =
      '[full][a] [a][] [a]\n\n[a]: ../old/a%20b.md?x=1&amp;y=2#Part "title"\n[unrelated]: ../old/other.md\n[external]: https://example.com/old/a%20b.md\n[heading]: #here\n'
    expect(rewriteMarkdownMoveLinks(source, 'notes/ref.md', 'old/a b.md', 'new/a b.md')).toBe(
      '[full][a] [a][] [a]\n\n[a]: ../new/a%20b.md?x=1&amp;y=2#Part "title"\n[unrelated]: ../old/other.md\n[external]: https://example.com/old/a%20b.md\n[heading]: #here\n',
    )
    expect(
      rewriteMarkdownMoveLinks(
        '[a]: <../old/a\\>b.md#Part>\n',
        'notes/ref.md',
        'old/a>b.md',
        'new/a>b.md',
      ),
    ).toBe('[a]: <../new/a%3Eb.md#Part>\n')
  })

  it('preserves reference-shaped nonlinks and malformed definitions byte for byte', () => {
    const source =
      '---\n[meta]: peer.md\n---not a fence\n[still meta]: peer.md\n---\n`[code]: peer.md`\n\n    [indented]: peer.md\n\n~~~md\n[fenced]: peer.md\n~~~\n\n<div>\n[html]: peer.md\n</div>\n\n<!--\n[comment]: peer.md\n-->\n\n[broken]: a(b.md\n[title]: peer.md "ti"tle"\n[angle]: <a<b.md>\n'
    expect(rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/note.md')).toBe(
      source,
    )
  })

  it.each(['\n', '\r\n', '\r'])(
    'retains the original line endings around moved references: %j',
    (ending) => {
      const source = [
        '\uFEFF---',
        'title: keep',
        '---',
        '[ref]',
        '',
        '[ref]: old/note.md?x=1#h "title"',
        '',
      ].join(ending)
      const expected = [
        '\uFEFF---',
        'title: keep',
        '---',
        '[ref]',
        '',
        '[ref]: new/note.md?x=1#h "title"',
        '',
      ].join(ending)
      expect(rewriteMarkdownMoveLinks(source, 'ref.md', 'old/note.md', 'new/note.md')).toBe(
        expected,
      )
    },
  )

  it('keeps reference destinations unchanged in the legacy inline mode', () => {
    const source = '\uFEFF[x](peer.md)\r\n\r\n[ref]: peer.md "title"\r\n'
    expect(
      rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/note.md', {
        references: false,
      }),
    ).toBe('\uFEFF[x](../old/peer.md)\r\n\r\n[ref]: peer.md "title"\r\n')
  })

  it('combines lossless wiki moves with inline and reference destination moves', () => {
    const source =
      '\uFEFF[[ old/note.md | label ]] [[old/note.md#Heading]] `[[old/note.md]]`\r\n[x](old/note.md#part) [x][ref] [ref][] [ref]\r\n\r\n[ref]: <old/note.md?raw=1#part> "title"\r\n'
    expect(rewriteNoteMoveLinks(source, 'ref.md', 'old/note.md', 'new/note.md')).toBe(
      '\uFEFF[[ new/note.md | label ]] [[old/note.md#Heading]] `[[new/note.md]]`\r\n[x](new/note.md#part) [x][ref] [ref][] [ref]\r\n\r\n[ref]: <new/note.md?raw=1#part> "title"\r\n',
    )
  })

  it('leaves HTML and unresolved paths untouched', () => {
    const source =
      '<a href="peer.md">html</a>\n[bad](%ZZ.md) [escape](../../../outside.md) [separator](a%2Fb.md)'
    expect(rewriteMarkdownMoveLinks(source, 'old/note.md', 'old/note.md', 'new/note.md')).toBe(
      source,
    )
  })
})
