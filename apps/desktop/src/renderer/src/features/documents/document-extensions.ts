/**
 * What a document's editor runs: the rich-text block's preset and table,
 * plus what a vault's markdown needs and the block lacks: wiki-links, images
 * that load from the vault, raw HTML kept verbatim, and the markdown codec.
 *
 * Text alignment is left out: markdown has no way to say it, so it would look
 * applied and vanish on the next open.
 */
import Image from '@tiptap/extension-image'
import { createElement } from 'react'
import { mergeAttributes, Node, ReactNodeViewRenderer } from '@tiptap/react'
import { DocumentImageView } from './rich-text/document-image-view'
import { displaySrc, portableImageSrc } from './media-src'

import { createRichTextExtensions } from '@/features/documents/rich-text/rich-text-extensions'

import { AgentTrigger } from './agent-trigger'
import { DocumentFind } from './document-find'
import { AGENT_MARKER, DocumentMarkdown } from './markdown'
import { MultiCursor } from './multi-cursor'
import { WikiLink } from './wiki-link'
import { MemberMention } from './member-mention'
import { MermaidCodeBlock } from './rich-text/mermaid-code-block'
import { FootnoteDefinition, FootnoteList, FootnoteReference } from './footnotes'
import { DocumentCaption, DocumentFigure, renderImageMarkdown } from './rich-text/document-figure'

/** An image at its natural size up to the column's width, never scaled up.
 *  Its height is capped at 70% of the window but never below the column's
 *  widest (48rem, `max-w-3xl`), so a square figure always fills the column
 *  and only a tall portrait one is held to the screen; in a table cell it
 *  stays thumbnail-sized. */
const DocumentImage = Image.extend<{ folder: string }>({
  addOptions() {
    return { ...this.parent!(), folder: '' }
  },
  addAttributes() {
    const folder = this.options.folder
    const parent = this.parent?.() ?? {}
    const sourceAttribute = (parent as { src?: Record<string, unknown> }).src ?? {}
    return {
      ...parent,
      src: {
        ...sourceAttribute,
        parseHTML: (element: HTMLElement) => {
          const source = element.getAttribute('data-holi-source-src')
          const sourceFolder = element.getAttribute('data-holi-source-folder')
          const visible = element.getAttribute('src') ?? ''
          if (!source || sourceFolder === null) return visible
          try {
            if (displaySrc(source, sourceFolder) === visible)
              return portableImageSrc(source, sourceFolder, folder)
          } catch {
            // Clipboard provenance is untrusted. A malformed encoded path must
            // not prevent the visible image (and the rest of the paste) loading.
          }
          return visible
        },
      },
      sourceMarkdown: {
        default: null,
        parseHTML: () => null,
        renderHTML: () => ({}),
      },
      sourceMarkdownImageAttrs: {
        default: null,
        parseHTML: () => null,
        renderHTML: () => ({}),
      },
    }
  },
  addNodeView() {
    const folder = this.options.folder
    return ReactNodeViewRenderer((props) => createElement(DocumentImageView, { ...props, folder }))
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'img',
      mergeAttributes(HTMLAttributes, {
        'data-holi-source-src': String(HTMLAttributes.src ?? ''),
        'data-holi-source-folder': this.options.folder,
        src: displaySrc(String(HTMLAttributes.src ?? ''), this.options.folder),
      }),
    ]
  },
  renderMarkdown(node) {
    const source = node.attrs?.sourceMarkdown
    const sourceAttrs = node.attrs?.sourceMarkdownImageAttrs
    const currentAttrs = JSON.stringify([
      node.attrs?.src ?? '',
      node.attrs?.alt ?? null,
      node.attrs?.title ?? null,
    ])
    if (typeof source === 'string' && sourceAttrs === currentAttrs) return source
    return renderImageMarkdown(node.attrs ?? {})
  },
})

/** A block of raw HTML from the file, shown as its source and written back
 *  unchanged. */
const HtmlBlock = Node.create({
  name: 'htmlBlock',
  group: 'block',
  atom: true,
  markdownTokenName: 'html',
  addAttributes() {
    return { html: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'pre[data-html-block]' }]
  },
  renderHTML({ node }) {
    // The agent's marker shows as where it is writing, not as a comment: a
    // live dot and a label over lines in the shape of the text to come,
    // framed as the region the agent will replace. Plain DOM, since the
    // editor draws it; the lines are `Skeleton`'s look. Its motion is
    // opacity and a small ping, both still under reduced motion, and the
    // selection ring the caret leaves on it after sending stays off.
    if (String(node.attrs.html).trim() === AGENT_MARKER) {
      const line = (width: string) => [
        'div',
        { class: `bg-primary/15 h-2.5 rounded-full ${width}` },
      ]
      return [
        'div',
        {
          'data-html-block': '',
          'data-agent-marker': '',
          role: 'status',
          'aria-label': 'Sonnet is writing here',
          class:
            'not-prose border-primary/30 bg-primary/5 my-3 flex flex-col gap-3 rounded-lg border border-dashed px-4 py-3 [&.ProseMirror-selectednode]:outline-none',
        },
        [
          'div',
          {
            class: 'text-primary flex items-center gap-2 text-sm font-medium',
            'aria-hidden': 'true',
          },
          [
            'span',
            { class: 'relative flex size-2 shrink-0' },
            [
              'span',
              {
                class:
                  'bg-primary absolute inline-flex size-full animate-ping rounded-full opacity-60 motion-reduce:animate-none',
              },
            ],
            ['span', { class: 'bg-primary relative inline-flex size-2 rounded-full' }],
          ],
          ['span', {}, 'Sonnet is writing here…'],
        ],
        [
          'div',
          {
            class: 'flex animate-pulse flex-col gap-2 motion-reduce:animate-none',
            'aria-hidden': 'true',
          },
          line('w-11/12'),
          line('w-4/5'),
          line('w-3/5'),
        ],
      ]
    }
    return [
      'pre',
      {
        'data-html-block': '',
        class:
          'text-muted-foreground bg-muted rounded-md px-3 py-2 font-mono text-xs whitespace-pre-wrap',
      },
      node.attrs.html,
    ]
  },
  parseMarkdown(token) {
    // Inline HTML (a `<br>` in a sentence) stays text; only a block is a node.
    if (!token.block) return { type: 'text', text: token.raw ?? '' }
    return { type: 'htmlBlock', attrs: { html: (token.raw ?? '').trimEnd() } }
  },
  renderMarkdown(node, _helpers, context) {
    const source = String(node.attrs?.html ?? '')
    // List items join blocks with a single newline. A reference definition
    // cannot interrupt a paragraph, so keep a blank separator before it.
    const needsSeparator =
      (context.parentType === 'listItem' || context.parentType === 'taskItem') &&
      context.index > 0 &&
      /^ {0,3}\[/.test(source)
    return needsSeparator ? `\n${source}` : source
  },
})

/** The rich-text block's preset as markdown can say it. */
const noteTextExtensions = (placeholder: string) =>
  createRichTextExtensions({ placeholder }).filter((extension) => extension.name !== 'textAlign')

/**
 * What a note field runs (`NoteField`): a document's text, wiki-links and
 * markdown codec, and `@` for a vault member, without its blocks (tables,
 * images, diagrams, footnotes), its slash menu or its agent. What it writes is
 * what the same text in a note would.
 */
export function createNoteFieldExtensions({
  placeholder,
  members,
}: {
  placeholder: string
  members: () => readonly string[]
}) {
  return [
    ...noteTextExtensions(placeholder),
    // A field has no page to open a link beside; the chip is only written.
    WikiLink,
    MemberMention.configure({ members }),
    DocumentMarkdown,
  ]
}

export function createDocumentExtensions({
  folder,
  placeholder,
  onOpenLink,
  onAgentTrigger,
  promptContainer = null,
}: {
  /** The document's folder, vault-relative: relative images resolve here. */
  folder: string
  placeholder: string
  onOpenLink: (target: string) => void
  /** Space on an empty line: open the agent prompt at `pos`. */
  onAgentTrigger?: (pos: number) => void
  /** Where the view renders the agent prompt, placed on its line. */
  promptContainer?: HTMLElement | null
}) {
  return [
    ...noteTextExtensions(placeholder)
      // Endnotes already contain editable content. Focusing a
      // reference must not append body content after the footnotes.
      .map((extension) =>
        extension.name === 'starterKit'
          ? extension.configure({ trailingNode: { notAfter: ['footnoteList'] } })
          : extension,
      ),
    MermaidCodeBlock,
    FootnoteReference,
    FootnoteDefinition,
    FootnoteList,
    DocumentCaption,
    DocumentFigure,
    WikiLink.configure({ onOpen: onOpenLink }),
    DocumentImage.configure({ folder }),
    HtmlBlock,
    AgentTrigger.configure({
      onTrigger: onAgentTrigger ?? (() => undefined),
      container: promptContainer,
    }),
    DocumentMarkdown,
    // ⌘F's find bar highlights through this; ⌘D adds the next occurrence.
    DocumentFind,
    MultiCursor,
  ]
}
