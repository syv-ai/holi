import { getSearchQuery, search, SearchQuery, setSearchQuery } from '@codemirror/search'
import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'

import type { FindCount, FindOptions } from '../../composites/find-bar'

const COUNT_LIMIT = 1000

export function codeQuery(options: FindOptions): SearchQuery {
  return new SearchQuery({
    search: options.search,
    caseSensitive: options.caseSensitive,
    wholeWord: options.wholeWord,
    regexp: options.regexp,
    replace: options.replace,
    literal: true,
  })
}

const setCodeFindOpen = StateEffect.define<boolean>()

const findOpen = StateField.define<boolean>({
  create: () => false,
  update(open, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setCodeFindOpen)) open = effect.value
    }
    return open
  },
})

const match = Decoration.mark({ class: 'cm-searchMatch' })
const current = Decoration.mark({
  class: 'cm-searchMatch cm-searchMatch-selected',
})

function highlight(view: EditorView): DecorationSet {
  const query = getSearchQuery(view.state)
  if (!view.state.field(findOpen) || !query.valid) return Decoration.none
  const { from: selFrom, to: selTo } = view.state.selection.main
  const builder = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    const cursor = query.getCursor(view.state, from, to)
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      const hit = next.value
      builder.add(hit.from, hit.to, hit.from === selFrom && hit.to === selTo ? current : match)
    }
  }
  return builder.finish()
}

const highlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = highlight(view)
    }
    update(update: ViewUpdate) {
      this.decorations = highlight(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

export function codeFind(): Extension {
  return [search(), findOpen, highlighter]
}

export function setCodeQuery(view: EditorView, options: FindOptions, open: boolean): void {
  view.dispatch({
    effects: [setSearchQuery.of(codeQuery(options)), setCodeFindOpen.of(open)],
  })
}

export function codeFindCount(state: EditorState): FindCount {
  const query = getSearchQuery(state)
  if (!state.field(findOpen, false) || !query.valid) {
    return { total: 0, current: null }
  }
  const { from: selFrom, to: selTo } = state.selection.main
  const cursor = query.getCursor(state)
  let total = 0
  let at: number | null = null
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    total++
    if (next.value.from === selFrom && next.value.to === selTo) at = total
    if (total >= COUNT_LIMIT) break
  }
  return { total, current: at }
}
