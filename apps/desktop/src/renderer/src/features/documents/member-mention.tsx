/**
 * `@` completes a vault member's login and writes it as the text `@login`,
 * the form a comment's mention takes (docs/features/note-comments.md) and the
 * one GitHub reads. Only people offered by `members` are listed; an `@` that
 * names no one stays as typed.
 */
import type { Ref } from 'react'
import { PluginKey } from '@tiptap/pm/state'
import { Extension } from '@tiptap/react'
import { Suggestion, type SuggestionProps } from '@tiptap/suggestion'

import { PersonAvatar } from '@/composites/person-avatar'
import { editorActivity } from '@/hooks/use-editor-activity'
import {
  createRichTextSuggestionRender,
  RichTextSuggestionMenu,
  type RichTextSuggestionHandle,
} from './rich-text/rich-text-suggestion'

const MAX_SUGGESTIONS = 5
const MEMBER_MENTION_KEY = new PluginKey('memberMention')

type MentionMenuProps = SuggestionProps<string, string> & {
  ref?: Ref<RichTextSuggestionHandle>
}

function MentionMenu({ ref, editor, items, command }: MentionMenuProps) {
  // Nobody by that name: the `@` is just text.
  if (items.length === 0) return null
  return (
    <RichTextSuggestionMenu
      ref={ref}
      editor={editor}
      label="Mention someone"
      empty="No one by that name"
      groups={[{ heading: 'People', items }]}
      getKey={(login) => login}
      onSelect={command}
      renderItem={(login) => (
        <>
          <PersonAvatar login={login} />
          <span className="truncate">{login}</span>
        </>
      )}
    />
  )
}

interface MemberMentionOptions {
  /** The people to offer, asked on every keystroke of the query. */
  members: () => readonly string[]
}

export const MemberMention = Extension.create<MemberMentionOptions>({
  name: 'memberMention',
  // Above StarterKit's 100, so Enter picks a person before a paragraph splits.
  priority: 200,

  addOptions() {
    return { members: () => [] }
  },

  addProseMirrorPlugins() {
    const { members } = this.options
    return [
      Suggestion<string, string>({
        editor: this.editor,
        char: '@',
        pluginKey: MEMBER_MENTION_KEY,
        allow: ({ editor, state, range }) =>
          editorActivity(editor).focused && !state.doc.resolve(range.from).parent.type.spec.code,
        items: ({ query }) => {
          const needle = query.toLowerCase()
          return members()
            .filter((login) => login.toLowerCase().startsWith(needle))
            .slice(0, MAX_SUGGESTIONS)
        },
        command: ({ editor, range, props: login }) => {
          if (editorActivity(editor).focused)
            editor.chain().focus().insertContentAt(range, `@${login} `).run()
        },
        render: createRichTextSuggestionRender(MentionMenu, MEMBER_MENTION_KEY),
      }),
    ]
  },
})
