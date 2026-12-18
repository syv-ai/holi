import { autocompletion, type Completion, type CompletionSource } from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import { createElement } from 'lucide'
import { GLYPHS } from './completion-icons'

export const COMPLETION_CLASS = 'cm-holi-completion'

export const OPTION_CLASS = 'cm-holi-option'

const HOLI_TYPE_PREFIX = 'holi-'

/** @public */
export interface HoliCompletion extends Completion {
  meta?: string
  emoji?: string
}

export const BLOCK_OPTION_CLASS = 'cm-holi-block'
export const EMPTY_OPTION_CLASS = 'cm-holi-empty'

/** @public */
export function holiOptionClass(completion: Completion): string {
  const type = completion.type ?? ''
  if (!type.startsWith(HOLI_TYPE_PREFIX)) return ''
  if (type.startsWith('holi-block-')) return `${OPTION_CLASS} ${BLOCK_OPTION_CLASS}`
  if (type === 'holi-empty') return `${OPTION_CLASS} ${EMPTY_OPTION_CLASS}`
  return OPTION_CLASS
}

/** @public */
export function holiIcon(completion: Completion): Node | null {
  const { emoji } = completion as HoliCompletion
  if (emoji !== undefined && emoji !== '') {
    const span = document.createElement('span')
    span.className = 'cm-holi-icon cm-holi-emoji'
    span.textContent = emoji
    return span
  }
  const glyph = completion.type === undefined ? undefined : GLYPHS[completion.type]
  if (glyph === undefined) return null
  return createElement(glyph, {
    class: `cm-holi-icon cm-holi-icon-${completion.type}`,
    'aria-hidden': 'true',
  })
}

/** @public */
export function holiMeta(completion: Completion): Node | null {
  const { meta } = completion as HoliCompletion
  if (meta === undefined || meta === '') return null
  const span = document.createElement('span')
  span.className = 'cm-holi-meta'
  span.textContent = meta
  return span
}

/** @public */
export function holiEnterHint(completion: Completion): Node | null {
  if (holiOptionClass(completion) === '') return null
  const span = document.createElement('span')
  span.className = 'cm-holi-enter'
  span.textContent = '↵'
  return span
}

export function holiCompletion(sources: CompletionSource[]): Extension {
  return autocompletion({
    override: sources,
    tooltipClass: () => COMPLETION_CLASS,
    optionClass: holiOptionClass,
    addToOptions: [
      { render: holiIcon, position: 20 },
      { render: holiMeta, position: 90 },
      { render: holiEnterHint, position: 95 },
    ],
  })
}
