import Image from '@tiptap/extension-image'
import CodeBlock from '@tiptap/extension-code-block'
import { TableKit } from '@tiptap/extension-table'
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
import { MergeConflict } from './rich-text/merge-conflict'
import { FootnoteDefinition, FootnoteList, FootnoteReference } from './footnotes'
import {
  DocumentCaption,
  DocumentFigure,
  renderImageMarkdown,
  safeCodeFence,
} from './rich-text/document-figure'
import { HtmlBlockView } from './rich-text/html-block'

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
          } catch {}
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
      sourceMarkdownLinkTitle: { default: null, rendered: false },
      sourceMarkdownLinkHref: {
        default: null,
        parseHTML: () => null,
        renderHTML: () => ({}),
      },
    }
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode('image', {
      src: token.href,
      alt: token.text,
      title: token.title,
      sourceMarkdownLinkHref: token.imageLink ?? null,
      sourceMarkdownLinkTitle: token.imageLinkTitle ?? null,
    })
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
    const image =
      typeof source === 'string' && sourceAttrs === currentAttrs
        ? source
        : renderImageMarkdown(node.attrs ?? {})
    const href = node.attrs?.sourceMarkdownLinkHref
    const linkTitle = node.attrs?.sourceMarkdownLinkTitle
    if (typeof href !== 'string') return image
    const safeHref = href.replaceAll('\\', '\\\\').replaceAll(')', '\\)')
    const title =
      typeof linkTitle === 'string' && linkTitle ? ` "${linkTitle.replaceAll('"', '\\"')}"` : ''
    return `[${image}](${safeHref}${title})`
  },
})

const InlineDocumentImage = DocumentImage.extend({
  name: 'inlineDocumentImage',
  inline: true,
  group: 'inline',
  addCommands: () => ({}),
  addInputRules: () => [],
  parseHTML: () => [],
})

const HtmlBlock = Node.create({
  name: 'htmlBlock',
  group: 'block',
  atom: true,
  markdownTokenName: 'html',
  renderText({ node }) {
    return String(node.attrs.html ?? '')
  },
  addAttributes() {
    return {
      html: {
        default: '',
        parseHTML: (element: HTMLElement) => element.textContent ?? '',
        renderHTML: () => ({}),
      },
      rendered: {
        default: false,
        parseHTML: (element: HTMLElement) => element.hasAttribute('data-html-rendered'),
        renderHTML: (attributes: { rendered?: boolean }) =>
          attributes.rendered ? { 'data-html-rendered': '' } : {},
      },
    }
  },
  addNodeView() {
    return ReactNodeViewRenderer(HtmlBlockView)
  },
  parseHTML() {
    return [{ tag: 'pre[data-html-block]' }]
  },
  renderHTML({ node }) {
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
        ...(node.attrs.rendered ? { 'data-html-rendered': '' } : {}),
        class: 'type-caption bg-muted rounded-md px-3 py-2 font-mono whitespace-pre-wrap',
      },
      node.attrs.html,
    ]
  },
  parseMarkdown(token) {
    if (!token.block) return { type: 'text', text: token.raw ?? '' }
    return {
      type: 'htmlBlock',
      attrs: {
        html:
          (token as { holiStatic?: boolean }).holiStatic === true
            ? (token.text ?? token.raw ?? '')
            : (token.raw ?? '').trimEnd(),
        rendered: (token as { holiStatic?: boolean }).holiStatic === true,
      },
    }
  },
  renderMarkdown(node, _helpers, context) {
    const source = String(node.attrs?.html ?? '')
    const needsSeparator =
      (context.parentType === 'listItem' || context.parentType === 'taskItem') &&
      context.index > 0 &&
      /^ {0,3}\[/.test(source)
    return needsSeparator ? `\n${source}` : source
  },
})

const noteTextExtensions = (placeholder: string) =>
  createRichTextExtensions({ placeholder }).filter((extension) => extension.name !== 'textAlign')

export function createNoteFieldExtensions({
  placeholder,
  members,
}: {
  placeholder: string
  members: () => readonly string[]
}) {
  return [
    ...noteTextExtensions(placeholder),
    CodeBlock.extend({
      renderMarkdown(node) {
        const code = node.content?.map((part: { text?: string }) => part.text ?? '').join('') ?? ''
        return safeCodeFence(String(node.attrs?.language ?? ''), code)
      },
    }),
    TableKit,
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
  folder: string
  placeholder: string
  onOpenLink: (target: string) => void
  onAgentTrigger?: (pos: number) => void
  promptContainer?: HTMLElement | null
}) {
  return [
    ...noteTextExtensions(placeholder).map((extension) =>
      extension.name === 'starterKit'
        ? extension.configure({ trailingNode: { notAfter: ['footnoteList'] } })
        : extension,
    ),
    MermaidCodeBlock,
    MergeConflict,
    FootnoteReference,
    FootnoteDefinition,
    FootnoteList,
    DocumentCaption,
    DocumentFigure,
    WikiLink.configure({ onOpen: onOpenLink }),
    DocumentImage.configure({ folder }),
    InlineDocumentImage.configure({ folder }),
    HtmlBlock,
    AgentTrigger.configure({
      onTrigger: onAgentTrigger ?? (() => undefined),
      container: promptContainer,
    }),
    DocumentMarkdown,
    DocumentFind,
    MultiCursor,
  ]
}
