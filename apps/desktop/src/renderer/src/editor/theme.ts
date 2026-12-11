import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { EditorView } from '@codemirror/view'
import {
  BLOCK_OPTION_CLASS,
  COMPLETION_CLASS,
  EMPTY_OPTION_CLASS,
  OPTION_CLASS,
} from './completion'

const MONO = 'ui-monospace, SF Mono, monospace'

const POPUP = `.cm-tooltip.cm-tooltip-autocomplete.${COMPLETION_CLASS}`

/** @public */
export const completionChrome = {
  [POPUP]: {
    animation: 'cm-completion-in var(--motion-arrive, 300ms) var(--ease-settle, ease-out) both',
    transformOrigin: 'top left',
    background: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: 'none',
    borderRadius: 'var(--radius-lg, 8px)',
    boxShadow: 'var(--shadow-popover)',
    padding: '4px',
  },
  [`${POPUP} > ul`]: {
    fontFamily: 'inherit',
    fontSize: 'var(--text-nav, 13px)',
    maxHeight: '18em',
    minWidth: '220px',
    padding: '0',
  },
  [`${POPUP} > ul:has(> li.${BLOCK_OPTION_CLASS})`]: { width: '18rem', maxHeight: '22rem' },
  [`${POPUP} > ul > li`]: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '4px 6px',
    borderRadius: 'var(--radius-md, 6px)',
    lineHeight: 'calc(18 / 13)',
    color: 'var(--popover-foreground)',
    transition: 'background var(--motion-respond, 150ms) var(--ease-settle, ease-out)',
  },
  [`${POPUP} > ul > li:hover:not([aria-selected])`]: {
    background: 'color-mix(in srgb, var(--accent) 55%, transparent)',
  },
  [`${POPUP} > ul > li[aria-selected]`]: {
    background: 'var(--accent)',
    color: 'var(--accent-foreground)',
  },
  [`${POPUP} > ul > completion-section`]: {
    borderBottom: 'none',
    borderTop: 'none',
    marginTop: '4px',
    padding: '6px 6px 4px',
    fontSize: '12px',
    fontWeight: '500',
    color: 'var(--muted-foreground)',
    opacity: '1',
  },
  [`${POPUP} > ul > completion-section:first-child`]: {
    marginTop: '0',
  },
  [`${POPUP} .cm-completionLabel`]: {
    flex: '1',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  [`${POPUP} .cm-completionDetail`]: {
    color: 'var(--muted-foreground)',
    fontStyle: 'normal',
    fontSize: '12px',
    flex: 'none',
  },
  [`${POPUP} > ul > li[aria-selected] .cm-completionDetail`]: { color: 'inherit' },
  [`${POPUP} .cm-completionMatchedText`]: {
    color: 'var(--brand)',
    textDecoration: 'none',
    fontWeight: '600',
  },
  [`${POPUP} > ul > li[aria-selected] .cm-completionMatchedText`]: { color: 'inherit' },
  [`${POPUP} > ul > li.${OPTION_CLASS} .cm-completionIcon`]: { display: 'none' },
  [`${POPUP} .cm-holi-icon`]: {
    width: 'var(--icon-sm)',
    height: 'var(--icon-sm)',
    strokeWidth: 'var(--icon-stroke)',
    flex: 'none',
    color: 'var(--muted-foreground)',
  },
  [`${POPUP} .cm-holi-icon-holi-task-todo`]: { color: 'var(--task-todo)' },
  [`${POPUP} .cm-holi-icon-holi-task-doing`]: { color: 'var(--task-doing)' },
  [`${POPUP} .cm-holi-icon-holi-task-done`]: { color: 'var(--task-done)' },
  [`${POPUP} .cm-holi-emoji`]: {
    fontSize: '13px',
    lineHeight: '1',
    textAlign: 'center',
    display: 'inline-block',
  },
  [`${POPUP} .cm-holi-meta`]: {
    flex: 'none',
    fontSize: 'var(--text-xs, 12px)',
    color: 'var(--muted-foreground)',
  },
  [`${POPUP} > ul > li[aria-selected] .cm-holi-meta`]: { color: 'inherit' },
  [`${POPUP} .cm-holi-enter`]: {
    flex: 'none',
    fontSize: 'var(--text-xs, 12px)',
    color: 'var(--muted-foreground)',
    opacity: '0',
  },
  [`${POPUP} > ul > li[aria-selected] .cm-holi-enter`]: { opacity: '1', color: 'inherit' },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS}`]: {
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    columnGap: '8px',
    alignItems: 'center',
  },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS} .cm-holi-icon`]: {
    gridColumn: '1',
    gridRow: '1 / span 2',
    boxSizing: 'content-box',
    width: 'var(--icon-md, 16px)',
    height: 'var(--icon-md, 16px)',
    padding: '5px',
    color: 'var(--foreground)',
    background: 'var(--background)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-md, 6px)',
    boxShadow: '0 1px 2px color-mix(in oklab, var(--foreground) 6%, transparent)',
  },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS} .cm-completionLabel`]: {
    gridColumn: '2',
    gridRow: '1',
  },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS} .cm-completionDetail`]: {
    gridColumn: '2',
    gridRow: '2',
    marginLeft: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS} .cm-holi-meta`]: {
    gridColumn: '3',
    gridRow: '1 / span 2',
    fontSize: '12px',
    letterSpacing: '0.1em',
  },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS}[aria-selected] .cm-completionDetail, ${POPUP} > ul > li.${BLOCK_OPTION_CLASS}[aria-selected] .cm-holi-meta`]:
    { color: 'var(--muted-foreground)' },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS} .cm-holi-enter`]: { display: 'none' },
  [`${POPUP} > ul > li.${BLOCK_OPTION_CLASS} > .cm-completionIcon`]: { display: 'none' },
  [`${POPUP} > ul > li.${EMPTY_OPTION_CLASS}`]: {
    justifyContent: 'center',
    padding: '20px 8px',
    color: 'var(--muted-foreground)',
  },
  [`${POPUP} > ul > li.${EMPTY_OPTION_CLASS}[aria-selected]`]: {
    background: 'transparent',
    color: 'var(--muted-foreground)',
  },
  [`${POPUP} > ul > li.${EMPTY_OPTION_CLASS} .cm-completionLabel`]: { flex: 'none' },
  [`${POPUP} > ul > li.${EMPTY_OPTION_CLASS} .cm-holi-enter`]: { display: 'none' },
  [`${POPUP}.cm-tooltip-above`]: { transformOrigin: 'bottom left' },
  '@keyframes cm-completion-in': {
    from: { opacity: '0', transform: 'translateY(-4px) scale(0.97)' },
    to: { opacity: '1', transform: 'none' },
  },
}

/** @public */
export const editorThemeSpec = {
  ...completionChrome,
  '&': {
    height: '100%',
    fontSize: '14px',
    '--tbl-style-font-family': MONO,
    '--editor-inset': '24px',
  },
  '.cm-scroller': { fontFamily: MONO, lineHeight: '1.6' },
  '.cm-content': { padding: '16px 0', maxWidth: '48rem', caretColor: 'var(--foreground)' },
  '.cm-line': { padding: '0 var(--editor-inset)' },
  '.cm-content div.tbl-table-widget': {
    marginLeft: 'calc(var(--editor-inset) - 10px)',
    marginRight: 'calc(var(--editor-inset) - 10px)',
  },
  '.cm-content div.tbl-table-wrapper': { marginInline: 'auto' },

  '.cm-cursor, .cm-cursor-primary': {
    borderLeftColor: 'var(--foreground)',
    borderLeftWidth: '2px',
  },
  '&.cm-editor .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'color-mix(in srgb, var(--selection) 60%, transparent)',
  },
  '&.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--selection)',
  },
  '@keyframes cm-tip-in': { from: { opacity: '0' }, to: { opacity: '1' } },

  '.cm-panels, .cm-panels-bottom': { background: 'transparent', border: 'none' },
  '.cm-validity': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: '0.4rem',
    padding: '3px 12px',
    borderTop: '1px solid var(--divider)',
    fontFamily: MONO,
    fontSize: 'var(--text-xs, 12px)',
    color: 'var(--muted-foreground)',
  },
  '.cm-validity-dot': {
    width: '7px',
    height: '7px',
    borderRadius: '9999px',
    background: 'var(--muted-foreground)',
  },
  '.cm-validity-invalid': { color: 'var(--syntax-invalid)' },
  '.cm-validity-invalid .cm-validity-dot': { background: 'var(--syntax-invalid)' },
}

export const editorTheme = EditorView.baseTheme(editorThemeSpec)

const codeHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.moduleKeyword, t.operatorKeyword], color: 'var(--syntax-keyword)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--syntax-property)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syntax-string)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.literal], color: 'var(--syntax-number)' },
  { tag: [t.typeName, t.className, t.tagName], color: 'var(--syntax-type)' },
  { tag: [t.variableName, t.definition(t.variableName)], color: 'var(--syntax-variable)' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    color: 'var(--syntax-function)',
  },
  {
    tag: [t.comment, t.lineComment, t.blockComment],
    color: 'var(--syntax-comment)',
    fontStyle: 'italic',
  },
  { tag: [t.escape, t.special(t.brace)], color: 'var(--syntax-number)' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: 'var(--syntax-punctuation)' },
  { tag: [t.meta, t.processingInstruction], color: 'var(--syntax-punctuation)' },
  { tag: t.invalid, color: 'var(--syntax-invalid)' },
])

export const codeHighlighting = syntaxHighlighting(codeHighlightStyle)
