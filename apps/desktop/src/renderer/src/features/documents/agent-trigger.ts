import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { Extension, type Editor } from '@tiptap/react'

export interface AgentTriggerOptions {
  onTrigger: (pos: number) => void
  container: HTMLElement | null
}

export const agentPromptKey = new PluginKey<number | null>('agentPrompt')

export function onEmptyLine(editor: Editor): boolean {
  const { selection } = editor.state
  if (!selection.empty) return false
  const { $from } = selection
  return (
    $from.depth === 1 && $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0
  )
}

export function setAgentPrompt(editor: Editor, pos: number | null): void {
  editor.view.dispatch(editor.state.tr.setMeta(agentPromptKey, { pos }))
}

export function agentPromptPos(state: EditorState): number | null {
  return agentPromptKey.getState(state) ?? null
}

export const AgentTrigger = Extension.create<AgentTriggerOptions>({
  name: 'agentTrigger',

  addOptions() {
    return { onTrigger: () => undefined, container: null }
  },

  addKeyboardShortcuts() {
    return {
      Space: ({ editor }) => {
        if (!editor.isEditable || !onEmptyLine(editor)) return false
        this.options.onTrigger(editor.state.selection.from)
        return true
      },
      'Mod-b': ({ editor }) => {
        editor.commands.toggleBold()
        return true
      },
    }
  },

  addProseMirrorPlugins() {
    const container = this.options.container
    return [
      new Plugin<number | null>({
        key: agentPromptKey,
        state: {
          init: () => null,
          apply(tr, pos) {
            const meta = tr.getMeta(agentPromptKey) as { pos: number | null } | undefined
            if (meta !== undefined) return meta.pos
            return pos === null ? null : tr.mapping.map(pos)
          },
        },
        props: {
          decorations(state) {
            const pos = agentPromptKey.getState(state)
            if (pos == null || container === null) return null
            const $pos = state.doc.resolve(pos)
            if ($pos.depth < 1) return null
            const before = $pos.before(1)
            const after = $pos.after(1)
            return DecorationSet.create(state.doc, [
              Decoration.widget(before, container, {
                side: -1,
                key: 'agent-prompt',
                ignoreSelection: true,
                stopEvent: () => true,
              }),
              Decoration.node(before, after, { class: 'hidden' }),
            ])
          },
        },
      }),
    ]
  },
})

export function onEmptyLineAt(doc: import('@tiptap/pm/model').Node, pos: number): boolean {
  const $pos = doc.resolve(pos)
  return $pos.depth === 1 && $pos.parent.type.name === 'paragraph' && $pos.parent.content.size === 0
}
