import { Extension } from '@tiptap/react'
import type { EditorState } from '@tiptap/pm/state'
import { getMatchHighlights, search, SearchQuery } from 'prosemirror-search'

import type { FindOptions } from '../../composites/find-bar'

export type { FindOptions }

export function findQuery(options: FindOptions): SearchQuery {
  return new SearchQuery({
    search: options.search,
    caseSensitive: options.caseSensitive,
    wholeWord: options.wholeWord,
    regexp: options.regexp,
    replace: options.replace,
    literal: true,
  })
}

export function findCount(state: EditorState): {
  total: number
  current: number | null
} {
  const matches = getMatchHighlights(state)
    .find()
    .sort((a, b) => a.from - b.from)
  const { from, to } = state.selection
  const index = matches.findIndex((match) => match.from === from && match.to === to)
  return { total: matches.length, current: index < 0 ? null : index + 1 }
}

export const DocumentFind = Extension.create({
  name: 'documentFind',

  addProseMirrorPlugins() {
    return [search()]
  },
})
