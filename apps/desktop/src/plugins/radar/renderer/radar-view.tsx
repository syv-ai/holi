/**
 * The Radar app (docs/features/radar.md) in three tabs, the one in front
 * kept on this machine:
 *
 * - Overview: every project side by side with its work, each card saying
 *   who it is for and how urgent it is; adding a task or a project; the
 *   focus block while one runs; what Radar suggests tidying, and how far to
 *   trust it (each source's health).
 * - Focus: only what needs the person now, a few tasks at a time, what came
 *   back from the agents, and a chat for changing the tasks
 *   (`focus/focus-tab.tsx`).
 * - Time: where the day and the week went, per project.
 *
 * Beside the Overview and Time, on the right, the Radar chat
 * (`radar-chat.tsx`); Focus has its own. The conversations and the commands
 * are kept in step with the agent's sessions here, whichever tab is in front.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { activeRemoteAtom, useNow } from '@/plugin-api'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmptyState } from '@/composites/empty-state'
import { IconButton } from '@/composites/icon-button'
import { ViewHeader, ViewHeaderTitle } from '@/composites/view-header'
import { radarCap } from './radar-cap'
import { OverviewPanel } from './overview-panel'
import { CaseSheet } from './case-sheet'
import { DoneNoteDialog } from './done-note-dialog'
import { ItemSheet } from './item-sheet'
import { StartDialog } from './start-dialog'
import { NewProjectDialog } from './new-project-dialog'
import { NewTaskDialog } from './new-task-dialog'
import { useCommandUpkeep } from './commands'
import { FocusTab } from './focus/focus-tab'
import { RadarChat } from './radar-chat'
import {
  loadRadarAtom,
  projectChoices,
  radarAtom,
  radarErrorAtom,
  radarTabAtom,
  type RadarTab,
} from './state'
import { useThreadUpkeep } from './threads'
import { TimePanel } from './time-panel'

function Loading(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2 p-4" aria-busy>
      <Skeleton className="h-4 w-24" />
      {[0, 1, 2].map((n) => (
        <Skeleton key={n} className="h-12 w-full" />
      ))}
    </div>
  )
}

/** "Standup in 25 min" */
function NextMeeting(): React.JSX.Element | null {
  const meeting = useAtomValue(radarAtom)?.view.nextMeeting ?? null
  const now = useNow(60_000)
  if (meeting === null) return null
  const minutes = Math.max(0, Math.round((Date.parse(meeting.start) - now) / 60_000))
  const when =
    minutes < 90
      ? `in ${minutes} min`
      : `at ${new Date(meeting.start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
  return (
    <span className="truncate">
      {meeting.title} {when}
    </span>
  )
}

export function RadarView(): React.JSX.Element {
  const radar = useAtomValue(radarAtom)
  const error = useAtomValue(radarErrorAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const reload = useSetAtom(loadRadarAtom)
  const setRadar = useSetAtom(radarAtom)
  const [tab, setTab] = useAtom(radarTabAtom)
  const focus = tab === 'focus'
  const [sweeping, setSweeping] = useState(false)
  useThreadUpkeep()
  useCommandUpkeep()

  const sweep = async () => {
    if (remote === null) return
    setSweeping(true)
    try {
      setRadar(await radarCap.sweep(remote, {}))
    } finally {
      setSweeping(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewHeader>
        <ViewHeaderTitle title="Radar" meta={<NextMeeting />} />
        <IconButton
          label="Read every source now"
          disabled={sweeping || remote === null}
          onClick={() => void sweep()}
        >
          <RefreshCw aria-hidden className={sweeping ? 'motion-pulse' : undefined} />
        </IconButton>
      </ViewHeader>
      {/* The board or the week on the left, the Radar chat on the right,
          folded or open; Focus across the whole surface with its own. */}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!focus && error !== null && radar === null ? (
            <EmptyState
              role="alert"
              title="Radar could not be read"
              description={error}
              action={{ label: 'Retry', onClick: () => void reload() }}
            />
          ) : !focus && radar === null ? (
            <Loading />
          ) : (
            <Tabs
              value={tab}
              onValueChange={(v) => setTab(v as RadarTab)}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="shrink-0 border-b border-divider px-4 py-2">
                <TabsList>
                  <TabsTrigger value="overview">
                    Overview
                    {radar !== null && (
                      <span className="tabular-nums text-muted-foreground">
                        {radar.view.now.length + radar.view.next.length}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="focus">Focus</TabsTrigger>
                  <TabsTrigger value="time">Time</TabsTrigger>
                </TabsList>
              </div>
              {focus ? (
                <TabsContent value="focus" className="flex min-h-0 flex-1">
                  <FocusTab />
                </TabsContent>
              ) : (
                radar !== null && (
                  <ScrollArea className="min-h-0 flex-1">
                    {/* The board takes the pane's width; the rest reads in a column. */}
                    <div className="flex w-full flex-col p-4">
                      <TabsContent value="overview">
                        <OverviewPanel radar={radar} />
                      </TabsContent>
                      <TabsContent value="time">
                        <div className="mx-auto w-full max-w-3xl">
                          <TimePanel radar={radar} />
                        </div>
                      </TabsContent>
                    </div>
                  </ScrollArea>
                )
              )}
            </Tabs>
          )}
        </div>
        {!focus && <RadarChat />}
      </div>
      {/* The sheets and dialogs an item or case opens, from the board or the
          chat's Next up or Focus, whichever tab is in front. */}
      {radar !== null && (
        <>
          <NewTaskDialog projects={projectChoices(radar)} />
          <NewProjectDialog />
          <ItemSheet />
          <DoneNoteDialog />
          <CaseSheet />
          <StartDialog />
        </>
      )}
    </div>
  )
}
