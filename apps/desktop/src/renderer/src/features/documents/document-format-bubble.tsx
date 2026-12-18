import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { EditorState } from '@tiptap/pm/state'
import { isTextSelection, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { ChevronDownIcon, MessageSquarePlusIcon, SparklesIcon } from 'lucide-react'

import { RichTextBubbleBar } from '@/features/documents/rich-text/rich-text-bubble-bar'
import {
  RichTextBlockTypeMenu,
  RichTextMarkToggles,
} from '@/features/documents/rich-text/rich-text-controls'
import { RichTextHighlightPopover } from '@/features/documents/rich-text/rich-text-highlight'
import { RichTextLinkPopover } from '@/features/documents/rich-text/rich-text-link'
import {
  useRichTextSelector,
  useRichTextState,
} from '@/features/documents/rich-text/rich-text-state'
import {
  RichTextToolbarGroup,
  RichTextToolbarSeparator,
} from '@/features/documents/rich-text/rich-text-toolbar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'

import { AgentPrompt } from './agent-prompt'
import { useAgentLabel } from '@/state/document-runs'
import { agentProviderSettingAtom } from '@/state/settings'
import { useAtomValue } from 'jotai'
import { extraSelections } from './multi-cursor'
import { useEditorActivity } from '@/hooks/use-editor-activity'

const FORMAT_BUBBLE_KEY = 'documentFormatBubble'

const FORMAT_BUBBLE_OPTIONS = { placement: 'top', offset: 8 } as const

const QUICK_COMMANDS = [
  {
    id: 'improve',
    label: 'Improve writing',
    instruction: 'Improve the writing',
  },
  {
    id: 'grammar',
    label: 'Fix spelling and grammar',
    instruction: 'Fix the spelling and grammar',
  },
  {
    id: 'simplify',
    label: 'Simplify',
    instruction: 'Simplify the language',
  },
  { id: 'shorter', label: 'Make shorter', instruction: 'Make it shorter' },
] as const

interface ShouldShowProps {
  editor: Editor
  element: HTMLElement
  state: EditorState
  from: number
  to: number
}

interface DocumentFormatBubbleProps {
  editor: Editor
  linkOpen: boolean
  onLinkOpenChange: (open: boolean) => void
  onQuickCommand: ((instruction: string, passage: string) => void) | null
  onAddToBatch?: ((instruction: string, passage: string) => void) | null
  onStartChat?: ((passage: string) => void) | null
  onComment?: (() => void) | null
}

export function DocumentFormatBubble({
  editor,
  linkOpen,
  onLinkOpenChange,
  onQuickCommand,
  onAddToBatch = null,
  onStartChat = null,
  onComment = null,
}: DocumentFormatBubbleProps) {
  const activity = useEditorActivity(editor)
  const [customDraft, setCustomDraft] = useState('')
  const agentLabel = useAgentLabel(useAtomValue(agentProviderSettingAtom)) ?? 'AI'
  const state = useRichTextState(editor)
  const singleTextBlock = useRichTextSelector(editor, (current) => {
    if (!current) return false
    const { $from, $to } = current.state.selection
    return $from.parent.isTextblock && $from.sameParent($to)
  })
  const [customPassage, setCustomPassage] = useState<string | null>(null)
  const openingCustomRef = useRef(false)
  const [addingToBatch, setAddingToBatch] = useState(false)
  const batchTargetRef = useRef<{
    bookmark: ReturnType<Editor['state']['selection']['getBookmark']>
    passage: string
  } | null>(null)
  const [batchTargetChanged, setBatchTargetChanged] = useState(false)
  const [batchTargetError, setBatchTargetError] = useState(false)

  useLayoutEffect(() => {
    const updateTarget = ({
      transaction,
    }: {
      transaction: import('@tiptap/pm/state').Transaction
    }) => {
      const target = batchTargetRef.current
      if (!target || !transaction.docChanged) return
      if (transaction.getMeta('externalDocumentReload') === true) {
        setBatchTargetChanged(true)
      }
      const before = target.bookmark.resolve(transaction.before)
      const touched =
        transaction.mapping.mapResult(before.from, 1).deleted ||
        transaction.mapping.mapResult(before.to, -1).deleted
      const bookmark = target.bookmark.map(transaction.mapping)
      batchTargetRef.current = { ...target, bookmark }
      if (touched) setBatchTargetChanged(true)
      try {
        const selection = bookmark.resolve(transaction.doc)
        const passage = transaction.doc.textBetween(selection.from, selection.to, '\n\n').trim()
        if (passage !== target.passage) setBatchTargetChanged(true)
      } catch {
        setBatchTargetChanged(true)
      }
    }
    editor.on('transaction', updateTarget)
    return () => {
      editor.off('transaction', updateTarget)
    }
  }, [editor])
  const dismissedOutsideRef = useRef(false)
  if (onQuickCommand === null && customPassage !== null) setCustomPassage(null)
  const holdOpen = linkOpen || customPassage !== null
  const holdOpenRef = useRef(holdOpen)

  useLayoutEffect(() => {
    holdOpenRef.current = holdOpen
  }, [holdOpen])

  const shouldShow = useCallback(
    ({ editor: current, element, state: doc, from, to }: ShouldShowProps) => {
      if (!activity.focused || current.isDestroyed || !current.isEditable) return false
      if (holdOpenRef.current) return true
      if (!isTextSelection(doc.selection) || doc.selection.empty) return false
      if (extraSelections(doc).length > 0) return false
      if (!doc.doc.textBetween(from, to).trim()) return false
      if (current.isActive('codeBlock') || current.isActive('table') || current.isActive('link')) {
        return false
      }
      return current.view.hasFocus() || element.contains(document.activeElement)
    },
    [activity],
  )

  const selectedPassage = () => {
    const { from, to } = editor.state.selection
    return editor.state.doc.textBetween(from, to, '\n\n').trim()
  }

  const runCommand = (instruction: string) => {
    const passage = selectedPassage()
    if (passage !== '') onQuickCommand?.(instruction, passage)
  }

  const startChat = () => {
    const passage = selectedPassage()
    if (passage !== '') onStartChat?.(passage)
  }

  const openCustom = () => {
    const passage = selectedPassage()
    if (passage === '') return
    openingCustomRef.current = true
    setAddingToBatch(false)
    setBatchTargetError(false)
    setCustomPassage(passage)
  }

  const submitCustom = (instruction: string) => {
    const passage = customPassage
    if (passage !== null) {
      if (addingToBatch) {
        const target = batchTargetRef.current
        if (!batchTargetChanged && target && !editor.isDestroyed) {
          try {
            const selection = target.bookmark.resolve(editor.state.doc)
            const current = editor.state.doc
              .textBetween(selection.from, selection.to, '\n\n')
              .trim()
            if (current === target.passage) {
              editor.commands.setTextSelection({ from: selection.from, to: selection.to })
              onAddToBatch?.(instruction, target.passage)
            } else {
              setBatchTargetChanged(true)
              setBatchTargetError(true)
              return
            }
          } catch {
            setBatchTargetChanged(true)
            setBatchTargetError(true)
            return
          }
        } else {
          setBatchTargetChanged(true)
          setBatchTargetError(true)
          return
        }
      } else {
        onQuickCommand?.(instruction, passage)
      }
    }
    setCustomPassage(null)
    setCustomDraft('')
    setAddingToBatch(false)
  }

  return (
    <BubbleMenu
      editor={editor}
      pluginKey={FORMAT_BUBBLE_KEY}
      shouldShow={shouldShow}
      options={FORMAT_BUBBLE_OPTIONS}
      className="z-50"
    >
      <RichTextBubbleBar
        editor={editor}
        pluginKey={FORMAT_BUBBLE_KEY}
        label="Format"
        holdOpen={holdOpen}
      >
        {onQuickCommand ? (
          <>
            <Popover
              open={customPassage !== null}
              onOpenChange={(open) => {
                if (!open) setCustomPassage(null)
              }}
            >
              <DropdownMenu>
                <PopoverAnchor asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Ask ${agentLabel}`}
                      className="text-primary shrink-0"
                      data-toolbar-item=""
                    >
                      <SparklesIcon aria-hidden="true" />
                      Ask {agentLabel}
                      <ChevronDownIcon aria-hidden="true" className="opacity-60" />
                    </Button>
                  </DropdownMenuTrigger>
                </PopoverAnchor>
                <DropdownMenuContent
                  align="start"
                  className="w-56"
                  onCloseAutoFocus={(event) => {
                    if (openingCustomRef.current) event.preventDefault()
                    openingCustomRef.current = false
                  }}
                >
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Rewrite the selection</DropdownMenuLabel>
                    {QUICK_COMMANDS.map((command) => (
                      <DropdownMenuItem
                        key={command.id}
                        onClick={() => runCommand(command.instruction)}
                      >
                        {command.label}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuItem onClick={openCustom}>Custom instruction…</DropdownMenuItem>
                    {onAddToBatch ? (
                      <DropdownMenuItem
                        disabled={!singleTextBlock}
                        onClick={() => {
                          const passage = selectedPassage()
                          if (passage === '') return
                          batchTargetRef.current = {
                            bookmark: editor.state.selection.getBookmark(),
                            passage,
                          }
                          setBatchTargetChanged(false)
                          setBatchTargetError(false)
                          setAddingToBatch(true)
                          openingCustomRef.current = true
                          setCustomPassage(passage)
                        }}
                      >
                        Add to batch…
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuGroup>
                  {onStartChat ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={startChat}>Start chat</DropdownMenuItem>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
              <PopoverContent
                align="start"
                side="top"
                variant="flush"
                aria-label="Custom instruction"
                onOpenAutoFocus={() => {
                  dismissedOutsideRef.current = false
                }}
                onInteractOutside={() => {
                  dismissedOutsideRef.current = true
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault()
                  if (!dismissedOutsideRef.current && !editor.isDestroyed && activity.focused) {
                    editor.view.focus()
                  }
                }}
              >
                {}
                {batchTargetError ? (
                  <p role="alert">
                    The passage changed. Reselect it and add it to the batch again.
                  </p>
                ) : null}
                <AgentPrompt
                  submitLabel={addingToBatch ? 'Add to batch' : undefined}
                  value={customDraft}
                  onValueChange={setCustomDraft}
                  task="change the selection"
                  placeholder="Make it more formal, turn it into a list…"
                  onSubmit={submitCustom}
                  onCancel={() => setCustomPassage(null)}
                />
              </PopoverContent>
            </Popover>
            <RichTextToolbarSeparator />
          </>
        ) : null}
        <RichTextBlockTypeMenu editor={editor} state={state} />
        <RichTextToolbarSeparator />
        <RichTextMarkToggles editor={editor} state={state} />
        <RichTextToolbarSeparator />
        <RichTextToolbarGroup label="Annotate">
          <RichTextHighlightPopover editor={editor} state={state} />
          <RichTextLinkPopover
            editor={editor}
            state={state}
            open={linkOpen}
            onOpenChange={onLinkOpenChange}
          />
          {onComment ? (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              data-toolbar-item=""
              onClick={onComment}
            >
              <MessageSquarePlusIcon aria-hidden="true" />
              Comment
            </Button>
          ) : null}
        </RichTextToolbarGroup>
      </RichTextBubbleBar>
    </BubbleMenu>
  )
}
