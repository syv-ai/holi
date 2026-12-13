import { describe, expect, test } from 'vitest'
import { markdownBody } from '../src/markdown-body'

describe('Markdown body projection', () => {
  test('projects and restores unchanged text byte for byte', () => {
    for (const source of [
      '\ufeff---\r\ntitle: [invalid\r\n---\r\n\r\n# Note  \r\n',
      '---\n---\n',
      '\ufeff',
      '',
      'plain\rtext\n',
      '---\r\ntitle: x\r\n---\r\n',
      '---\r\ntitle: x\r\n---\r\nbody',
    ]) {
      const projection = markdownBody(source)
      expect(projection.replace(projection.text)).toBe(source)
    }
    expect(markdownBody('---\r\ntitle: x\r\n---\r\n').replace('one\ntwo')).toBe(
      '---\r\ntitle: x\r\n---\r\none\r\ntwo',
    )
  })

  test('adds a body separator only when editing frontmatter ending at EOF', () => {
    const source = '---\r\ntitle: x\r\n--- \t'
    const projection = markdownBody(source)
    expect(projection.text).toBe('')
    expect(projection.replace('')).toBe(source)
    expect(projection.replace('First\nsecond')).toBe(source + '\r\nFirst\r\nsecond')
    expect(markdownBody(projection.replace('First\nsecond')).text).toBe('First\nsecond')
  })

  test('keeps opaque opening metadata and rejects an unterminated envelope', () => {
    const source = '\ufeff---\nnot: [valid\n---\nBody'
    const projection = markdownBody(source)
    expect(projection.text).toBe('Body')
    expect(projection.replace('Changed')).toBe('\ufeff---\nnot: [valid\n---\nChanged')
    expect(() => markdownBody('\ufeff---\nopen: true\nBody')).toThrow()
  })

  test('protects the BOM with or without frontmatter', () => {
    for (const body of ['', 'Hello']) {
      const projection = markdownBody('\ufeff' + body)
      expect(projection.text).toBe(body)
      expect(projection.replace('Changed')).toBe('\ufeffChanged')
    }
  })

  test('accepts a closing fence with trailing whitespace verbatim', () => {
    const source = '---\ntitle: x\n--- \t\nBody\n---\n'
    const projection = markdownBody(source)
    expect(projection.text).toBe('Body\n---\n')
    expect(projection.replace(projection.text)).toBe(source)
  })

  test('preserves mixed original line endings around edits', () => {
    const source = '---\r\ntitle: x\n---\r\nA  \r\nkeep\nold\r\nend'
    const projection = markdownBody(source)
    expect(projection.replace('A  \nkeep\nnew\nend')).toBe(
      '---\r\ntitle: x\n---\r\nA  \r\nkeep\nnew\r\nend',
    )
  })

  test('does not fuse retained breaks when inserting adjacent to mixed endings', () => {
    const projection = markdownBody('a\rb\nc')
    expect(projection.replace('a\nbX\n\nc')).toBe('a\rbX\n\nc')
    expect(markdownBody(projection.replace('a\nbX\n\nc')).replace('a\nbX\nc')).toBe('a\rbX\nc')
  })

  test('inherits the first document newline for inserted breaks', () => {
    expect(markdownBody('one\r\ntwo').replace('one\ntwo\nthree')).toBe('one\r\ntwo\r\nthree')
    expect(markdownBody('one\rtwo').replace('one\ntwo\nthree')).toBe('one\rtwo\rthree')
  })

  test('preserves the requested native text across adjacent mixed breaks', () => {
    for (const first of ['\r', '\n', '\r\n']) {
      for (const second of ['\r', '\n', '\r\n']) {
        const source = `a${first}b${second}c`
        const projection = markdownBody(source)
        for (const next of ['a\n\nc', 'a\nbX\n\nc', 'a\n\nb\nc', 'a\nc', 'aX\nb\ncY']) {
          expect(markdownBody(projection.replace(next)).text).toBe(next)
        }
      }
    }
  })

  test('keeps unchanged spans between separated Unicode edits verbatim', () => {
    const projection = markdownBody('first 😀\r\n[[keep]]  \nlast é')
    expect(projection.replace('FIRST 界\n[[keep]]  \nLAST 🦊')).toBe(
      'FIRST 界\r\n[[keep]]  \nLAST 🦊',
    )
  })

  test('does not reinterpret body delimiters or Unicode as metadata', () => {
    const source = '---\ntitle: x\n---\n😀\n---\ncode\n---'
    const projection = markdownBody(source)
    expect(projection.text).toBe('😀\n---\ncode\n---')
    expect(projection.replace('😀\n---\nlink [x](a.md)')).toBe(
      '---\ntitle: x\n---\n😀\n---\nlink [x](a.md)',
    )
  })

  test('preserves retained markdown and terminal-newline choices through edits', () => {
    const source =
      '---\ntitle: "quoted: value"\nblock: |\n  opaque\n---\n[link](a.md)  \n```md\ntext\n```'
    const projection = markdownBody(source)
    expect(projection.replace('[link](b.md)  \n```md\ntext\n```\n😀')).toBe(
      '---\ntitle: "quoted: value"\nblock: |\n  opaque\n---\n[link](b.md)  \n```md\ntext\n```\n😀',
    )
  })
})
