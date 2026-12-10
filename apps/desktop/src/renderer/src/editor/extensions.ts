import { completionKeymap } from '@codemirror/autocomplete'
import { markdownTableAutocompleter, markdownTables } from 'codemirror-markdown-tables'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { yaml } from '@codemirror/lang-yaml'
import { emptyTaskMarker } from './empty-task'
import { bracketMatching, indentOnInput, indentUnit } from '@codemirror/language'
import { selectNextOccurrence } from '@codemirror/search'
import { drawSelection, dropCursor, EditorView, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { EditorState, type Extension } from '@codemirror/state'
import { holiCompletion } from './completion'
import { fenceLanguage } from './fence-languages'
import { formattingKeymap } from './formatting'
import { languageForPath, validityStatus } from './languages'
import { settingsCompletion } from './settings-completion'
import { colorModeAware } from './color-mode'
import { codeHighlighting, editorTheme } from './theme'

export function plainMarkdownExtensions(): Extension[] {
  return [
    history(),
    drawSelection(),
    dropCursor(),
    indentOnInput(),
    bracketMatching(),
    indentUnit.of('    '),
    EditorView.lineWrapping,
    markdown({
      base: markdownLanguage,
      codeLanguages: fenceLanguage,
      extensions: emptyTaskMarker,
    }),
    codeHighlighting,
    markdownTables(),
    holiCompletion([markdownTableAutocompleter()]),
    EditorState.allowMultipleSelections.of(true),
    formattingKeymap,
    keymap.of([
      ...completionKeymap,
      { key: 'Mod-d', run: selectNextOccurrence, preventDefault: true },
      indentWithTab,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    editorTheme,
    colorModeAware(),
  ]
}

export function frontmatterYamlExtensions(): Extension[] {
  return [
    yaml(),
    codeHighlighting,
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    indentUnit.of('  '),
    EditorView.lineWrapping,
    keymap.of([indentWithTab, ...historyKeymap, ...defaultKeymap]),
    editorTheme,
    colorModeAware(),
    EditorView.theme({
      '.cm-content': { padding: '6px 0' },
      '.cm-line': { padding: '0 8px' },
    }),
  ]
}

export function plainTextExtensions(path: string, readOnly = false): Extension[] {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    ...languageForPath(path),
    ...settingsCompletion(path),
    validityStatus(path),
    codeHighlighting,
    history(),
    drawSelection(),
    dropCursor(),
    indentOnInput(),
    bracketMatching(),
    indentUnit.of('    '),
    EditorView.lineWrapping,
    EditorState.allowMultipleSelections.of(true),
    keymap.of([
      ...completionKeymap,
      { key: 'Mod-d', run: selectNextOccurrence, preventDefault: true },
      indentWithTab,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    editorTheme,
    colorModeAware(),
  ]
}
