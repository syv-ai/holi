/**
 * The Radar chat docked on the right of the Overview and Time
 * (docs/features/radar.md, Ask Radar): folded to a rail, open, or wide.
 *
 * Open, top to bottom: what is next in the chosen scope (`next-up.tsx`); the
 * scope's conversation, the agent's own terminal, folding to its header
 * (`conversation.tsx`); and the one input with its scope chip
 * (`chat-input.tsx`), about Next up's item until told otherwise. Folded, the
 * rail says when a conversation or a command waits on the person, and opens
 * on it. Focus has its own chat, so this one stands beside the other tabs
 * only.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Maximize2, MessageSquare, Minimize2, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { activeRemoteAtom, cn } from '@/plugin-api'
import { IconButton } from '@/composites/icon-button'
import { PanelHeader } from '@/composites/panel-header'
import { threadThatNeedsYou } from '../shared/threads'
import { ChatInput } from './chat-input'
import { Conversation } from './conversation'
import { NextUp } from './next-up'
import {
  chatSizeAtom,
  commandsAtom,
  conversationOpenAtom,
  scopeAtom,
  shownSessionAtom,
  threadsAtom,
} from './state'
import { useSessionRows } from './threads'
import { useScope } from './use-scope'

/** The folded rail's flag: the first conversation, then command, that waits
 *  on the person. */
function NeedsYouFlag(): React.JSX.Element | null {
  const remote = useAtomValue(activeRemoteAtom)
  const threads = useAtomValue(threadsAtom)
  const commands = useAtomValue(commandsAtom)
  const rows = useSessionRows()
  const { scopes } = useScope()
  const setScope = useSetAtom(scopeAtom)
  const setShown = useSetAtom(shownSessionAtom)
  const setOpen = useSetAtom(conversationOpenAtom)
  const setSize = useSetAtom(chatSizeAtom)
  const scope = remote === null ? null : threadThatNeedsYou(threads[remote] ?? {}, rows)
  const command = commands.find((c) => c.seen === 'needs-you')
  if (scope === null && command === undefined) return null
  const title = scopes.find((s) => s.id === scope)?.title
  const label =
    scope === null
      ? 'A command waits for your permission'
      : scope === 'all'
        ? 'The Radar conversation needs you'
        : `The conversation about ${title ?? 'a scope'} needs you`
  return (
    <IconButton
      label={label}
      tooltipSide="left"
      onClick={() => {
        if (scope !== null) {
          setScope(scope)
          setShown(null)
        } else if (command !== undefined) setShown(command.id)
        setOpen(true)
        setSize('open')
      }}
    >
      <MessageSquare aria-hidden className="text-warning" />
    </IconButton>
  )
}

export function RadarChat(): React.JSX.Element {
  const [size, setSize] = useAtom(chatSizeAtom)
  const [talking, setTalking] = useAtom(conversationOpenAtom)
  if (size === 'folded') {
    return (
      <aside
        aria-label="Radar chat"
        className="flex shrink-0 flex-col items-center gap-2 border-l border-divider py-2"
      >
        <IconButton label="Open the Radar chat" tooltipSide="left" onClick={() => setSize('open')}>
          <PanelRightOpen aria-hidden />
        </IconButton>
        <NeedsYouFlag />
      </aside>
    )
  }
  return (
    <aside
      aria-label="Radar chat"
      className={cn(
        'flex min-h-0 shrink-0 flex-col border-l border-divider',
        size === 'wide' ? 'w-1/2' : 'w-md',
      )}
    >
      <PanelHeader
        actions={[
          size === 'wide'
            ? { icon: Minimize2, label: 'Make the chat narrower', onSelect: () => setSize('open') }
            : { icon: Maximize2, label: 'Make the chat wider', onSelect: () => setSize('wide') },
        ]}
        close={{
          icon: PanelRightClose,
          label: 'Fold the chat away',
          onSelect: () => setSize('folded'),
        }}
      >
        <span className="truncate text-sm font-medium">Radar</span>
      </PanelHeader>
      {/* Regions stack and never overlap: Next up keeps its size, the
          conversation takes the rest (its header alone while folded), the
          input pinned at the bottom. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <NextUp />
        <Conversation
          open={talking}
          onOpenChange={setTalking}
          {...(talking ? {} : { className: 'mb-auto' })}
        />
        <ChatInput place="docked" />
      </div>
    </aside>
  )
}
