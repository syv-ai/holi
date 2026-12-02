import { editorActivity, useEditorActivity } from '@/hooks/use-editor-activity'
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type Ref,
} from 'react'
import { ReactRenderer, type Editor } from '@tiptap/react'
import type { PluginKey } from '@tiptap/pm/state'
import { exitSuggestion, type SuggestionOptions, type SuggestionProps } from '@tiptap/suggestion'
import { cn } from '@/lib/cn'

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from '@/components/ui/command'

import { keepEditorFocus } from './rich-text-toolbar'

/** What the editor calls while a suggestion list is open. */
export interface RichTextSuggestionHandle {
  onKeyDown: (event: KeyboardEvent) => boolean
}

export interface RichTextSuggestionGroup<T> {
  heading: string
  items: T[]
}

// The list owns these keys while open; everything else keeps typing the query.
const LIST_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Enter'])

// The caret stays in the text, so the editor carries the combobox wiring.
const EDITOR_ARIA = [
  'aria-haspopup',
  'aria-autocomplete',
  'aria-controls',
  'aria-activedescendant',
] as const

interface RichTextSuggestionMenuProps<T> {
  ref?: Ref<RichTextSuggestionHandle>
  editor: Editor
  label: string
  empty: string
  groups: RichTextSuggestionGroup<T>[]
  getKey: (item: T) => string
  renderItem: (item: T) => ReactNode
  onSelect: (item: T) => void
  className?: string
}

/** A caret-anchored listbox on the shadcn Command, driven by the editor's keys. */
export function RichTextSuggestionMenu<T>({
  ref,
  editor,
  label,
  empty,
  groups,
  getKey,
  renderItem,
  onSelect,
  className,
}: RichTextSuggestionMenuProps<T>) {
  const activity = useEditorActivity(editor)
  const rootRef = useRef<HTMLDivElement>(null)
  const keys = groups.flatMap((group) => group.items.map(getKey))
  const signature = keys.join('\n')
  const [value, setValue] = useState(keys[0] ?? '')
  const [shown, setShown] = useState(signature)

  // A new query restarts the highlight at the first match.
  if (shown !== signature) {
    setShown(signature)
    setValue(keys[0] ?? '')
  }

  useImperativeHandle(
    ref,
    () => ({
      onKeyDown(event) {
        if (!activity.focused || !LIST_KEYS.has(event.key) || keys.length === 0) return false

        // Command listens on its root, so the key is replayed there.
        rootRef.current?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: event.key,
            bubbles: true,
            cancelable: true,
          }),
        )
        return true
      },
    }),
    [keys.length, activity],
  )

  useEffect(() => {
    const dom = editor.view.dom
    // Command marks the active option after this commit, so read it a task later.
    const current = activity.capture()
    const timer = window.setTimeout(() => {
      if (!current() || editor.isDestroyed) return
      const list = rootRef.current?.querySelector('[cmdk-list]')
      const active = list?.querySelector('[aria-selected="true"]')?.id

      dom.setAttribute('aria-haspopup', 'listbox')
      dom.setAttribute('aria-autocomplete', 'list')
      if (list?.id) dom.setAttribute('aria-controls', list.id)
      if (active) dom.setAttribute('aria-activedescendant', active)
      else dom.removeAttribute('aria-activedescendant')
    })

    return () => window.clearTimeout(timer)
  })

  useEffect(
    () => () => {
      for (const name of EDITOR_ARIA) editor.view.dom.removeAttribute(name)
    },
    [editor],
  )

  return (
    <Command
      ref={rootRef}
      value={value}
      onValueChange={setValue}
      shouldFilter={false}
      loop
      onMouseDown={keepEditorFocus}
      className={cn('w-72', className)}
    >
      {/* The list ships its bar hidden; the fade marks the cut-off rows. A short
          reveal keeps it full when the list overflows by only a row or two. */}
      <CommandList label={label}>
        <CommandEmpty>{empty}</CommandEmpty>
        {groups.map((group) =>
          group.items.length ? (
            <CommandGroup key={group.heading} heading={group.heading}>
              {group.items.map((item) => (
                // A translucent highlight, so the row's tile still reads on it.
                <CommandItem
                  key={getKey(item)}
                  value={getKey(item)}
                  onSelect={() => onSelect(item)}
                  className="data-selected:bg-input/50"
                >
                  {renderItem(item)}
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null,
        )}
      </CommandList>
    </Command>
  )
}

type SuggestionListProps<I, S> = SuggestionProps<I, S> & {
  ref?: Ref<RichTextSuggestionHandle>
}

/**
 * A list opened in a dialog joins the dialog's layer. On the body, a modal
 * takes a press on the list for one outside it and closes. A modal also hears
 * Escape first (capturing on the document), so Escape is taken a step earlier,
 * on the window, and closes the list alone. Returns what undoes both.
 */
function joinDialog(editor: Editor, element: HTMLElement, pluginKey: PluginKey): () => void {
  const dialog = editor.view.dom.closest('[role="dialog"]')
  if (!dialog) return () => undefined
  dialog.append(element)
  const takeEscape = (event: KeyboardEvent) => {
    // A list that shows nothing leaves Escape to the dialog.
    if (event.key !== 'Escape' || event.isComposing || !element.firstElementChild) return
    event.preventDefault()
    event.stopPropagation()
    exitSuggestion(editor.view, pluginKey)
  }
  window.addEventListener('keydown', takeEscape, true)
  return () => {
    window.removeEventListener('keydown', takeEscape, true)
    element.remove()
  }
}

/** Mounts a list at the caret for one Suggestion plugin (`pluginKey`, the
 *  key it was created with) and tears it down on exit. */
export function createRichTextSuggestionRender<I, S>(
  List: ComponentType<SuggestionListProps<I, S>>,
  pluginKey: PluginKey,
): NonNullable<SuggestionOptions<I, S>['render']> {
  return () => {
    let renderer: ReactRenderer<RichTextSuggestionHandle, SuggestionListProps<I, S>> | null = null
    let unmount: (() => void) | null = null
    let unsubscribe: (() => void) | null = null
    let current = () => false
    const dispose = () => {
      unsubscribe?.()
      unsubscribe = null
      unmount?.()
      unmount = null
      renderer?.destroy()
      renderer = null
    }

    return {
      onStart: (props) => {
        const activity = editorActivity(props.editor)
        current = activity.capture()
        if (!current()) return
        unsubscribe = activity.subscribe(() => {
          if (!current()) dispose()
        })
        renderer = new ReactRenderer(List, {
          editor: props.editor,
          props,
          className: 'z-50',
        })
        const leaveDialog = joinDialog(props.editor, renderer.element, pluginKey)
        const unmountList = props.mount(renderer.element)
        unmount = () => {
          unmountList()
          leaveDialog()
        }
      },
      // A lookup in flight resends the stale list; wait for its result.
      onUpdate: (props) => {
        if (current() && !props.loading) renderer?.updateProps(props)
      },
      onKeyDown: ({ event }) =>
        !current() || event.isComposing ? false : (renderer?.ref?.onKeyDown(event) ?? false),
      onExit: dispose,
    }
  }
}
