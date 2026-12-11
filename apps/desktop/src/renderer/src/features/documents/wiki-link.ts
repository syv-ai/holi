import { InputRule, mergeAttributes, Node, PasteRule } from '@tiptap/react'

const WIKI_LINK = /^\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/
const TYPED = /\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]$/
const PASTED = /\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/g

const attrsOf = (match: RegExpMatchArray) => ({
  target: match[1]!.trim(),
  label: match[2]?.trim() ?? null,
})

export interface WikiLinkOptions {
  onOpen: (target: string) => void
}

export const WikiLink = Node.create<WikiLinkOptions>({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return { onOpen: () => undefined }
  },

  addAttributes() {
    return {
      target: { default: '' },
      label: { default: null },
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-wiki-link]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-wiki-link': node.attrs.target,
        class:
          'text-brand cursor-pointer rounded-sm underline decoration-current/30 underline-offset-2 hover:decoration-current',
      }),
      node.attrs.label ?? node.attrs.target,
    ]
  },

  addInputRules() {
    return [
      new InputRule({
        find: TYPED,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, this.type.create(attrsOf(match)))
        },
      }),
    ]
  },

  addPasteRules() {
    return [
      new PasteRule({
        find: PASTED,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, this.type.create(attrsOf(match)))
        },
      }),
    ]
  },

  renderText({ node }) {
    return node.attrs.label ?? node.attrs.target
  },

  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: (src: string) => src.indexOf('[['),
    tokenize(src: string) {
      const match = WIKI_LINK.exec(src)
      if (!match) return undefined
      return {
        type: 'wikiLink',
        raw: match[0],
        target: match[1]!.trim(),
        label: match[2]?.trim() ?? null,
      }
    },
  },

  parseMarkdown(token) {
    return {
      type: 'wikiLink',
      attrs: { target: token.target, label: token.label ?? null },
    }
  },

  renderMarkdown(node) {
    const { target, label } = node.attrs ?? {}
    return label ? `[[${target}|${label}]]` : `[[${target}]]`
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span')
      dom.dataset.wikiLink = node.attrs.target
      dom.className =
        'text-brand cursor-pointer rounded-sm underline decoration-current/30 underline-offset-2 hover:decoration-current'
      dom.textContent = node.attrs.label ?? node.attrs.target
      dom.addEventListener('mousedown', (event) => {
        event.preventDefault()
        this.options.onOpen(node.attrs.target)
      })
      return { dom }
    }
  },
})
