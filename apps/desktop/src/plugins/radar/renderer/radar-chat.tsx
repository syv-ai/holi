/**
 * The Radar chat (docs/features/radar.md, Ask Radar): one assistant session
 * per vault on Radar's right, which stays whatever is asked of it, so the
 * person never loses the conversation they were having about their work.
 * Folded, it is a rail with a button to open it; open, the session's own
 * terminal (the agent's session UI, through the agent service's `Window`);
 * wide, the same at twice the room. New chat starts a fresh session.
 *
 * Atop it stands what is next (`next-up.tsx`), so the person always sees
 * what to take and where the ball is. With no session yet, Ask Radar's
 * field at its foot starts one (`ask-radar.tsx`); after that the session's
 * own terminal is the field.
 *
 * Beside it, a chat about each item the person said something about in Next
 * up (`item-chats.ts`). While there is one, a row of chips over the
 * terminal picks which chat is shown, each with its session's state; the
 * Radar chat's chip has no close, an item's stops its chat.
 */
import { useAtom } from 'jotai'
import {
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  SquarePen,
  XIcon,
} from 'lucide-react'
import { cn, useAgentService, type AgentSessionRow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmptyState } from '@/composites/empty-state'
import { IconButton } from '@/composites/icon-button'
import { PanelHeader } from '@/composites/panel-header'
import { RADAR_CHAT, chatThatNeedsYou } from '../shared/item-chats'
import { AskRadar } from './ask-radar'
import { useRadarChat } from './chat-session'
import { useItemChatUpkeep, useItemChats, type ShownItemChat } from './item-chats'
import { NextUp } from './next-up'
import { chatSizeAtom, shownChatAtom } from './state'

const STATE_LABEL: Record<AgentSessionRow['state'], string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  idle: 'Ready',
}

function StateBadge({ row }: { row: AgentSessionRow }): React.JSX.Element {
  return (
    <Badge variant={row.state === 'needs-you' ? 'warning' : 'secondary'}>
      {STATE_LABEL[row.state]}
    </Badge>
  )
}

/** A chip in the row: the chat's name and its session's state. An item's
 *  has a close beside it, outside the trigger: a button cannot hold
 *  another. */
function Chip({
  value,
  label,
  row,
  onClose,
}: {
  value: string
  label: string
  row: AgentSessionRow | null
  onClose?: () => void
}): React.JSX.Element {
  return (
    <div className="group/tab relative flex h-full max-w-56 shrink-0">
      <TabsTrigger
        value={value}
        variant={onClose === undefined ? 'default' : 'tab'}
        className="w-full min-w-0"
      >
        <span className="truncate">{label}</span>
        {row !== null && <StateBadge row={row} />}
      </TabsTrigger>
      {onClose !== undefined && (
        <span className="absolute end-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/tab:opacity-100 group-has-data-active/tab:opacity-100 has-focus-visible:opacity-100">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Close the chat about ${label}`}
            onClick={onClose}
          >
            <XIcon aria-hidden />
          </Button>
        </span>
      )}
    </div>
  )
}

export function RadarChat(): React.JSX.Element | null {
  const agent = useAgentService()
  const [size, setSize] = useAtom(chatSizeAtom)
  const [shownId, setShown] = useAtom(shownChatAtom)
  const { available, session, fresh } = useRadarChat()
  const items = useItemChats()
  useItemChatUpkeep()
  if (!available || agent === null) return null
  const Window = agent.Window
  // An item's chat gone from the row leaves the Radar chat shown.
  const shownItem: ShownItemChat | null = items.chats.find((c) => c.id === shownId) ?? null
  const shown = shownItem === null ? session : shownItem.row

  if (size === 'folded') {
    const asks = chatThatNeedsYou(
      session,
      items.chats.map((c) => ({ id: c.id, state: c.row?.state })),
    )
    const askTitle = items.chats.find((c) => c.id === asks)?.title
    return (
      <aside
        aria-label="Radar chat"
        className="flex shrink-0 flex-col items-center gap-2 border-l border-divider py-2"
      >
        <IconButton label="Open the Radar chat" tooltipSide="left" onClick={() => setSize('open')}>
          <PanelRightOpen aria-hidden />
        </IconButton>
        {asks !== null && (
          <IconButton
            label={
              askTitle === undefined
                ? 'The Radar chat needs you'
                : `The chat about ${askTitle} needs you`
            }
            tooltipSide="left"
            onClick={() => {
              setShown(asks)
              setSize('open')
            }}
          >
            <MessageSquare aria-hidden className="text-warning" />
          </IconButton>
        )}
      </aside>
    )
  }

  const radarChat =
    session === null ? (
      <>
        <EmptyState
          icon={MessageSquare}
          title="Ask Radar here"
          description="One chat that stays beside your work: sum up, tidy up, or ask what needs you now."
          action={{ label: 'Start with an overview', onClick: () => void fresh() }}
        />
        <div className="border-t border-divider p-3">
          <AskRadar />
        </div>
      </>
    ) : (
      <div className="flex min-h-0 flex-1 flex-col">
        <Window session={session.id} />
      </div>
    )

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
          { icon: SquarePen, label: 'New chat', onSelect: () => void fresh() },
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
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="truncate font-medium">Radar chat</span>
          {shown !== null && (
            <span role="status" aria-label="Chat state">
              <StateBadge row={shown} />
            </span>
          )}
        </div>
      </PanelHeader>
      <NextUp />
      {/* With no item's chat there is nothing to pick: the Radar chat alone,
          as the header names it. */}
      {items.chats.length === 0 ? (
        radarChat
      ) : (
        <Tabs
          value={shownItem === null ? RADAR_CHAT : shownItem.id}
          onValueChange={setShown}
          className="min-h-0 flex-1"
        >
          {/* The row scrolls sideways once the chips outgrow the panel. */}
          <div className="shrink-0 px-3 pt-2">
            <ScrollArea>
              <TabsList aria-label="Chats" className="justify-start">
                <Chip value={RADAR_CHAT} label="Radar" row={session} />
                {items.chats.map((c) => (
                  <Chip
                    key={c.id}
                    value={c.id}
                    label={c.title}
                    row={c.row}
                    onClose={() => void items.close(c.id)}
                  />
                ))}
              </TabsList>
              <ScrollBar orientation="horizontal" />
            </ScrollArea>
          </div>
          <TabsContent value={RADAR_CHAT} className="flex min-h-0 flex-col">
            {radarChat}
          </TabsContent>
          {items.chats.map((c) => (
            <TabsContent key={c.id} value={c.id} className="flex min-h-0 flex-col">
              {c.row === null ? (
                <div className="flex flex-col gap-2 p-3" aria-busy>
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-24 w-full" />
                </div>
              ) : (
                <Window session={c.session} />
              )}
            </TabsContent>
          ))}
        </Tabs>
      )}
    </aside>
  )
}
