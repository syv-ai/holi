import { TaskList } from '@tiptap/extension-list'
import { TextAlign } from '@tiptap/extension-text-align'
import { CharacterCount, Placeholder, Selection } from '@tiptap/extensions'
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { StarterKit } from '@tiptap/starter-kit'

import { RichTextHighlight } from './rich-text-highlight'
import { RichTextTaskItem } from './rich-text-task-item'
import { RichTextListItem } from './rich-text-list-item'
import { RichTextOrderedList } from './rich-text-ordered-list'
import { RichTextText } from './rich-text-text'
import { RichTextActivity } from './rich-text-activity'
import { editorActivity } from '@/hooks/use-editor-activity'

interface RichTextExtensionOptions {
  placeholder: string
}

const RichTextSelection = Selection.extend({
  addProseMirrorPlugins() {
    const { editor, options } = this
    let pressed: EditorState['selection'] | null = null
    let fallback: ReturnType<typeof setTimeout> | undefined
    const release = () => {
      clearTimeout(fallback)
      pressed = null
    }
    const settle = () => {
      if (!editor.isFocused) release()
      else fallback = setTimeout(release, 150)
    }
    const isRange = ({ selection }: EditorState) =>
      !selection.empty && !(selection instanceof NodeSelection) && editor.isEditable

    return [
      new Plugin({
        key: new PluginKey('selection'),
        view: () => ({
          update(view) {
            if (pressed && !pressed.eq(view.state.selection)) release()
          },
        }),
        props: {
          decorations(state) {
            if (!isRange(state) || editor.view.dragging) return null
            if (editor.isFocused && !pressed?.eq(state.selection)) return null
            return DecorationSet.create(state.doc, [
              Decoration.inline(state.selection.from, state.selection.to, {
                class: options.className,
              }),
            ])
          },
          handleDOMEvents: {
            mousedown(view, event) {
              if (view.hasFocus()) return false
              release()
              if (!isRange(view.state)) return false
              if (event.button !== 0 || event.shiftKey) return false
              pressed = view.state.selection
              window.addEventListener('mouseup', settle, {
                capture: true,
                once: true,
              })
              return false
            },
            blur(view) {
              release()
              if (isRange(view.state)) window.getSelection()?.removeAllRanges()
              return false
            },
            focus(view) {
              if (pressed || !isRange(view.state)) return false
              const current = editorActivity(editor).capture()
              requestAnimationFrame(() => {
                if (current() && !editor.isDestroyed && view.hasFocus()) view.focus()
              })
              return false
            },
          },
        },
      }),
    ]
  },
})

export function createRichTextExtensions({ placeholder }: RichTextExtensionOptions) {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      listItem: false,
      orderedList: false,
      link: { openOnClick: false, defaultProtocol: 'https' },
      codeBlock: false,
      text: false,
    }),
    RichTextText,
    RichTextListItem,
    RichTextOrderedList,
    TaskList,
    RichTextTaskItem.configure({ nested: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    RichTextHighlight.configure({ multicolor: true }),
    Placeholder.configure({
      placeholder: ({ node }) =>
        node.type.name === 'heading' ? `Heading ${node.attrs.level}` : placeholder,
    }),
    CharacterCount,
    RichTextSelection,
    RichTextActivity,
  ]
}
