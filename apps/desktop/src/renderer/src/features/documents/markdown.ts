import type { JSONContent } from '@tiptap/react'
import { Markdown } from '@tiptap/markdown'
import { installFootnoteMarkdown } from './footnotes'
import { Lexer, Marked, Tokenizer, type TokensList } from 'marked'
import { installHtmlBlockMarkdown } from './html-block-markdown'
import {
  isPortableInlineCaption,
  readMarkdownCaptionEnvelopes,
  readMarkdownCodeCaptions,
  readMarkdownTableCaptions,
  readMergeConflicts,
} from '@holi/shared'

export const AGENT_MARKER = '<!-- holi:agent -->'

function referenceMarkdown(references?: () => TokensList['links']) {
  const instance = new Marked()
  instance.Lexer = class<ParserOutput = string, RendererOutput = string> extends Lexer<
    ParserOutput,
    RendererOutput
  > {
    lex(source: string) {
      if (references) Object.assign(this.tokens.links, references())
      return super.lex(source)
    }
  }
  const definitionTokenizer = new Tokenizer({ gfm: true })
  new Lexer({ gfm: true, tokenizer: definitionTokenizer })
  instance.use({
    extensions: [
      {
        name: 'holiReferenceDefinition',
        level: 'block',
        tokenizer(source) {
          const definition = definitionTokenizer.def(source)
          if (!definition) return
          this.lexer.tokens.links[definition.tag] ??= {
            href: definition.href,
            title: definition.title,
          }
          return { type: 'html', block: true, raw: definition.raw, text: definition.raw }
        },
      },
    ],
  })
  installFootnoteMarkdown(instance)
  installHtmlBlockMarkdown(instance)
  return instance
}
const sourceMarkdown = referenceMarkdown()

function markdownImageFromSource(body: string, source: string) {
  const paragraph = sourceMarkdown.lexer(`${body}\n\n${source}`)[0]
  if (paragraph?.type !== 'paragraph') return null
  const image = paragraph.tokens?.find((token) => token.type === 'image')
  if (image?.type !== 'image' || image.raw.trim() !== body.trim()) return null
  return {
    type: 'image',
    attrs: { src: image.href, alt: image.text, title: image.title ?? null },
  }
}

function protectedMarkdownRanges(source: string) {
  const ranges: Array<{ from: number; to: number }> = []
  let offset = 0
  for (const token of sourceMarkdown.lexer(source)) {
    if (
      token.type === 'code' ||
      token.type === 'list' ||
      token.type === 'blockquote' ||
      (token.type === 'html' && !/^<!--\s*\/?holi:(?:figure|caption)\s*-->$/.test(token.raw.trim()))
    )
      ranges.push({ from: offset, to: offset + token.raw.length })
    offset += token.raw.length
  }
  return ranges
}

function standaloneImageBlocks(source: string, consumed: Array<{ from: number; to: number }>) {
  const images: Array<{ from: number; to: number; node: any }> = []
  let offset = 0
  for (const token of sourceMarkdown.lexer(source)) {
    const from = offset
    offset += token.raw.length
    if (consumed.some((range) => from >= range.from && from < range.to)) continue
    if (token.type !== 'paragraph') continue
    const image = token.tokens?.find((part) => part.type === 'image')
    if (image?.type !== 'image' || token.raw.trim() !== image.raw.trim()) continue
    const body = token.raw.trimEnd()
    const attrs = { src: image.href, alt: image.text, title: image.title ?? null }
    images.push({
      from,
      to: from + body.length,
      node: {
        type: 'image',
        attrs: {
          ...attrs,
          sourceMarkdown: body,
          sourceMarkdownImageAttrs: JSON.stringify([attrs.src, attrs.alt, attrs.title]),
        },
      },
    })
  }
  return images
}

function unhandledCaptionRanges(
  source: string,
  supported: Array<{ from: number; to: number }>,
  protectedRanges: Array<{ from: number; to: number }>,
) {
  const ranges: Array<{ from: number; to: number }> = []
  const open: number[] = []
  let offset = 0
  for (const token of sourceMarkdown.lexer(source)) {
    const from = offset
    offset += token.raw.length
    if (token.type !== 'html') continue
    if (protectedRanges.some((range) => from >= range.from && from < range.to)) continue
    if (token.raw.trim() === '<!-- holi:figure -->') open.push(from)
    else if (token.raw.trim() === '<!-- /holi:figure -->' && open.length)
      ranges.push({ from: open.pop()!, to: from + token.raw.trimEnd().length })
  }
  for (const from of open) ranges.push({ from, to: source.length })
  const outermost: typeof ranges = []
  for (const range of ranges
    .filter(
      (range) => !supported.some((frame) => frame.from >= range.from && frame.from < range.to),
    )
    .sort((left, right) => left.from - right.from || right.to - left.to)) {
    const previous = outermost.at(-1)
    if (!previous || range.from >= previous.to) outermost.push(range)
  }
  return outermost
}

function inlineImagesInParagraphs(node: JSONContent) {
  for (const child of node.content ?? []) {
    if (node.type === 'paragraph' && child.type === 'image') child.type = 'inlineDocumentImage'
    else inlineImagesInParagraphs(child)
  }
}

function splitHeadingImages(source: string) {
  let offset = 0
  const replacements: Array<{ from: number; to: number; value: string }> = []
  for (const token of sourceMarkdown.lexer(source)) {
    const from = offset
    offset += token.raw.length
    if (token.type !== 'heading') continue
    const image = token.tokens?.find((part) => part.type === 'image')
    if (image?.type !== 'image') continue
    const heading = token.raw.replace(image.raw, '').trimEnd()
    replacements.push({ from, to: offset, value: `${heading}\n\n${image.raw}` })
  }
  for (const replacement of replacements.reverse())
    source = source.slice(0, replacement.from) + replacement.value + source.slice(replacement.to)
  return source
}

function withDocumentFigures(manager: { parse: (source: string) => any }, source: string) {
  source = splitHeadingImages(source.replace(/\r\n?/g, '\n'))
  const protectedRanges = protectedMarkdownRanges(source)
  const codeFrames = readMarkdownCodeCaptions(source).filter(
    (frame) =>
      !protectedRanges.some(
        (range) => frame.envelope.from >= range.from && frame.envelope.from < range.to,
      ),
  )
  const codeRanges = new Set(codeFrames.map((frame) => frame.envelope.from))
  const tableFrames = readMarkdownTableCaptions(source).filter(
    (frame) =>
      !protectedRanges.some(
        (range) => frame.envelope.from >= range.from && frame.envelope.from < range.to,
      ),
  )
  const imageFrames = readMarkdownCaptionEnvelopes(source).flatMap((frame) => {
    if (
      protectedRanges.some(
        (range) => frame.envelope.from >= range.from && frame.envelope.from < range.to,
      )
    )
      return []
    if (codeRanges.has(frame.envelope.from)) return []
    const body = source.slice(frame.body.from, frame.body.to)
    const caption = source.slice(frame.caption.from, frame.caption.to)
    if (!isPortableInlineCaption(caption)) return []
    try {
      const image = markdownImageFromSource(body, source)
      if (!image || typeof image.attrs?.src !== 'string' || !image.attrs.src) return []
      return [
        {
          ...frame,
          image: {
            ...image,
            attrs: {
              ...image.attrs,
              sourceMarkdown: body,
              sourceMarkdownImageAttrs: JSON.stringify([
                image.attrs.src ?? '',
                image.attrs.alt ?? null,
                image.attrs.title ?? null,
              ]),
            },
          },
        },
      ]
    } catch {
      return []
    }
  })
  const frames = [...codeFrames, ...imageFrames, ...tableFrames].sort(
    (left, right) => left.envelope.from - right.envelope.from,
  )
  const opaqueRanges = unhandledCaptionRanges(
    source,
    frames.map((frame) => frame.envelope),
    protectedRanges,
  )
  const standaloneImages = standaloneImageBlocks(source, [
    ...frames.map((frame) => frame.envelope),
    ...opaqueRanges,
  ])
  const items = [
    ...frames.map((frame, frameIndex) => ({
      from: frame.envelope.from,
      to: frame.envelope.to,
      frameIndex,
      node: null as any,
    })),
    ...opaqueRanges.map((range) => ({
      ...range,
      frameIndex: null as number | null,
      node: { type: 'htmlBlock', attrs: { html: source.slice(range.from, range.to) } },
    })),
    ...standaloneImages.map((image) => ({ ...image, frameIndex: null as number | null })),
  ].sort((left, right) => left.from - right.from)
  if (!items.length) return manager.parse(source)
  const placeholders = items.map((_, index) => {
    let token = `<!-- holi-private-caption-${index} -->`
    let suffix = 0
    while (source.includes(token)) token = `<!-- holi-private-caption-${index}-${++suffix} -->`
    return token
  })
  let substituted = source
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!
    substituted = substituted.slice(0, item.from) + placeholders[index] + substituted.slice(item.to)
  }
  const parsed = manager.parse(substituted)
  const figures = frames.map((frame) => {
    try {
      const imageFrame = imageFrames.find(
        (candidate) => candidate.envelope.from === frame.envelope.from,
      )
      if (imageFrame) {
        const captionMarkdown = source.slice(frame.caption.from, frame.caption.to)
        const captionDocument = manager.parse(captionMarkdown)
        const caption = captionDocument.content?.find((node: any) => node.type === 'paragraph')
        if (!caption) return null
        return {
          type: 'documentFigure',
          attrs: {
            sourceBody: source.slice(frame.body.from, frame.body.to),
            sourceImageAttrs: JSON.stringify([
              imageFrame.image.attrs.src ?? '',
              imageFrame.image.attrs.alt ?? null,
              imageFrame.image.attrs.title ?? null,
            ]),
          },
          content: [imageFrame.image, { type: 'documentCaption', content: caption.content }],
        }
      }
      if (tableFrames.some((candidate) => candidate.envelope.from === frame.envelope.from)) {
        const tableDocument = manager.parse(source.slice(frame.body.from, frame.body.to))
        const table = tableDocument.content?.find((node: any) => node.type === 'table')
        const captionMarkdown = source.slice(frame.caption.from, frame.caption.to)
        const captionDocument = manager.parse(captionMarkdown)
        const caption = captionDocument.content?.find((node: any) => node.type === 'paragraph')
        if (!table || !caption) return null
        return {
          type: 'documentFigure',
          content: [table, { type: 'documentCaption', content: caption.content }],
        }
      }
      const fence = source.slice(frame.body.from, frame.body.to)
      const openingIndent = /^( {0,3})(?:`{3,}|~{3,})/.exec(fence)?.[1]?.length ?? 0
      const parserFence =
        openingIndent === 0
          ? fence
          : fence
              .split('\n')
              .map((line) => line.replace(new RegExp(`^ {0,${openingIndent}}`), ''))
              .join('\n')
      const codeDocument = manager.parse(parserFence)
      const code = codeDocument.content?.find((node: any) => node.type === 'codeBlock')
      const captionMarkdown = source.slice(frame.caption.from, frame.caption.to)
      const captionDocument = manager.parse(captionMarkdown)
      const caption = captionDocument.content?.find((node: any) => node.type === 'paragraph')
      if (!code || !caption) return null
      const text = code.content?.map((part: any) => part.text ?? '').join('') ?? ''
      code.attrs = {
        ...code.attrs,
        sourceFence: fence,
        sourceFenceText: text,
        sourceFenceLanguage: String(code.attrs?.language ?? ''),
      }
      return {
        type: 'documentFigure',
        content: [code, { type: 'documentCaption', content: caption.content }],
      }
    } catch {
      return null
    }
  })
  const byPlaceholder = new Map(
    placeholders.map((placeholder, index) => [placeholder, items[index]!]),
  )
  parsed.content = (parsed.content ?? []).flatMap((node: any) => {
    if (node.type !== 'htmlBlock') return [node]
    const html = String(node.attrs?.html ?? '').trim()
    const item = byPlaceholder.get(html)
    if (item) {
      if (item.frameIndex !== null) {
        const figure = figures[item.frameIndex]
        if (figure) return [figure]
        return [{ ...node, attrs: { ...node.attrs, html: source.slice(item.from, item.to) } }]
      }
      return [item.node]
    }
    let restored = String(node.attrs?.html ?? '')
    for (const [placeholder, range] of byPlaceholder)
      if (restored.includes(placeholder))
        restored = restored.replaceAll(placeholder, source.slice(range.from, range.to))
    return [{ ...node, attrs: { ...node.attrs, html: restored } }]
  })
  return parsed
}

export const DocumentMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    const initial = this.editor.options.content
    const initialType = this.editor.options.contentType
    let references: TokensList['links'] = Object.create(null)
    const instance = referenceMarkdown(() => references)
    this.options.marked = instance as unknown as NonNullable<typeof this.options.marked>
    this.parent?.(event)
    const manager = this.editor.markdown
    if (!manager) return
    const parse = manager.parse.bind(manager)
    const parseDocument = (source: string) => {
      const previous = references
      source = source.replace(/\r\n?/g, '\n')
      references = sourceMarkdown.lexer(source).links
      try {
        const conflicts = readMergeConflicts(source)
        if (!conflicts.length) return withDocumentFigures({ parse }, source)
        const blocks: Array<{ from: number; to: number }> = []
        let offset = 0
        for (const token of sourceMarkdown.lexer(source)) {
          const from = offset
          offset += token.raw.length
          if (
            ['code', 'list', 'blockquote', 'html'].includes(token.type) &&
            conflicts.some((range) => range.from >= from && range.to <= offset)
          )
            blocks.push({ from, to: offset })
        }
        const opaque = [
          ...blocks.map((range) => ({ ...range, conflict: false as const })),
          ...conflicts
            .filter(
              (conflict) =>
                !blocks.some((range) => conflict.from >= range.from && conflict.to <= range.to),
            )
            .map((range) => ({ ...range, conflict: true as const })),
        ].sort((left, right) => left.from - right.from)
        const placeholders = opaque.map((_, index) => {
          let token = `<!-- holi-private-merge-conflict-${index} -->`
          let suffix = 0
          while (source.includes(token))
            token = `<!-- holi-private-merge-conflict-${index}-${++suffix} -->`
          return token
        })
        let masked = source
        for (let index = opaque.length - 1; index >= 0; index--) {
          const range = opaque[index]!
          masked = masked.slice(0, range.from) + placeholders[index] + masked.slice(range.to)
        }
        const parsed = withDocumentFigures({ parse }, masked)
        const replacements = new Map(
          placeholders.map((placeholder, index) => [
            placeholder,
            {
              text: source.slice(opaque[index]!.from, opaque[index]!.to),
              conflict: opaque[index]!.conflict,
            },
          ]),
        )
        parsed.content = (parsed.content ?? []).flatMap((node: any) => {
          if (node.type !== 'htmlBlock') return [node]
          const html = String(node.attrs?.html ?? '').trim()
          const replacement = replacements.get(html)
          return replacement === undefined
            ? [node]
            : replacement.conflict
              ? [{ type: 'mergeConflict', content: [{ type: 'text', text: replacement.text }] }]
              : [{ type: 'htmlBlock', attrs: { html: replacement.text } }]
        })
        return parsed
      } finally {
        references = previous
      }
    }
    manager.parse = (source) => {
      const parsed = parseDocument(source)
      inlineImagesInParagraphs(parsed)
      const linkedImages = [...source.matchAll(/\[(!\[[^\]]*\]\([^)]*\))\]\(([^)]+)\)/g)]
      for (const match of linkedImages) {
        const imageSource = /\]\(([^)]+)\)/.exec(match[1]!)?.[1]
        if (!imageSource) continue
        const findImage = (node: any): boolean => {
          if (node.type === 'inlineDocumentImage' && node.attrs?.src === imageSource) {
            node.attrs.sourceMarkdownLinkHref = match[2]
            return true
          }
          return (node.content ?? []).some(findImage)
        }
        findImage(parsed)
      }
      return parsed
    }
    if (typeof initial !== 'string') return
    if (
      initialType === 'markdown' &&
      (readMarkdownCaptionEnvelopes(initial).length ||
        standaloneImageBlocks(initial, []).length ||
        Object.keys(sourceMarkdown.lexer(initial).links).length ||
        readMergeConflicts(initial).length ||
        initial.includes('!['))
    ) {
      this.editor.options.content = manager.parse(initial)
      this.editor.options.contentType = 'json'
    }
  },
}).configure({
  indentation: { style: 'space', size: 2 },
  markedOptions: { gfm: true },
})

export function splitDocument(text: string): { head: string; body: string } {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return { head: '', body: normalized }
  const close = normalized.indexOf('\n---', 3)
  if (close === -1) return { head: '', body: normalized }
  const lineEnd = normalized.indexOf('\n', close + 4)
  if (lineEnd === -1) return { head: `${normalized}\n`, body: '' }
  let start = lineEnd + 1
  while (normalized[start] === '\n') start++
  return { head: normalized.slice(0, start), body: normalized.slice(start) }
}

export function joinDocument(head: string, body: string): string {
  const trimmed = body.replace(/\s+$/, '')
  return trimmed === '' ? head : `${head}${trimmed}\n`
}

export function documentTitle(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}
