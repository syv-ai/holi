/**
 * The Meetings app's part of the shell's sidebar. The header holds the one
 * Record, which starts with the title, profile and audio set below it, and
 * Stop with the time while a meeting records. The body has that setup
 * (`MeetingHeader` stacked), then the meetings:
 * what is still under way, then the history by day (`groupMeetings`). Picking
 * one shows it in the view.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { AudioLines, Circle, Square } from 'lucide-react'
import { useState } from 'react'
import { useNow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { EmptyState } from '@/composites/empty-state'
import { clock } from '../shared/scribe-prompt'
import type { MeetingPhase } from '../shared/meeting'
import { groupMeetings } from '../shared/meeting-history'
import { MeetingMenu, TitleEditor } from './meeting-actions'
import {
  recordingAtom,
  selectedRecorderAtom,
  startRecordingAtom,
  stopRecordingAtom,
} from './recorder'
import { SpeechKeyDialog } from './speech-key'
import {
  loadMeetingsAtom,
  meetingsAtom,
  meetingsErrorAtom,
  recordSourcesAtom,
  recordTitleAtom,
  selectedProfileIdAtom,
  shownMeetingIdAtom,
  speechKeyAtom,
} from './state'

/** The phases worth a word beside a meeting's title. */
const PHASE_BADGE: Partial<Record<MeetingPhase, string>> = {
  recording: 'Recording',
  finishing: 'Finishing',
  failed: 'Failed',
}

const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })

export function MeetingsSidebarHeader({ visible }: { visible: boolean }): React.JSX.Element {
  const rec = useAtomValue(selectedRecorderAtom)
  const captureBusy = useAtomValue(recordingAtom)
  const profileId = useAtomValue(selectedProfileIdAtom)
  const sources = useAtomValue(recordSourcesAtom)
  const [title, setTitle] = useAtom(recordTitleAtom)
  const speech = useAtomValue(speechKeyAtom)
  const start = useSetAtom(startRecordingAtom)
  const stop = useSetAtom(stopRecordingAtom)
  const [keyOpen, setKeyOpen] = useState(false)

  const record = () => {
    if (speech?.ready === false) return setKeyOpen(true)
    void start({
      profileId,
      title,
      microphone: sources.includes('microphone'),
      system: sources.includes('system'),
    })
  }

  return (
    <div className="flex min-w-0 items-center gap-2 ps-1">
      <h2 className="type-body min-w-0 flex-1 truncate font-semibold">Meetings</h2>
      {rec.phase === 'recording' && rec.startedAt !== null ? (
        <Elapsed since={rec.startedAt} />
      ) : null}
      {rec.phase === 'idle' ? (
        <Button size="sm" disabled={sources.length === 0 || captureBusy} onClick={record}>
          <Circle aria-hidden className="text-destructive fill-current" />
          Record
        </Button>
      ) : (
        <Button
          size="sm"
          variant="destructive"
          disabled={rec.phase !== 'recording'}
          onClick={() => void stop().then(() => setTitle(''))}
        >
          {rec.phase === 'recording' ? <Square aria-hidden /> : <Spinner />}
          {rec.phase === 'starting' ? 'Starting…' : rec.phase === 'stopping' ? 'Stopping…' : 'Stop'}
        </Button>
      )}
      <SpeechKeyDialog
        open={keyOpen}
        visible={visible}
        onOpenChange={(open) => visible && setKeyOpen(open)}
      />
    </div>
  )
}

function Elapsed({ since }: { since: number }): React.JSX.Element {
  const now = useNow(1000)
  return (
    <span className="type-label tabular-nums" aria-label="Recording time">
      {clock((now - since) / 1000)}
    </span>
  )
}

export function MeetingsSidebarBody(): React.JSX.Element {
  const meetings = useAtomValue(meetingsAtom)
  const error = useAtomValue(meetingsErrorAtom)
  const reload = useSetAtom(loadMeetingsAtom)
  const [shown, setShown] = useAtom(shownMeetingIdAtom)
  const [renaming, setRenaming] = useState<string | null>(null)
  const now = useNow(60_000)

  if (error !== null && meetings === null) {
    return (
      <div className="p-2">
        <EmptyState
          role="alert"
          title="The meetings didn’t load"
          description={error}
          action={{ label: 'Retry', onClick: () => void reload() }}
        />
      </div>
    )
  }
  if (meetings === null) {
    return (
      <div role="status" aria-label="Loading meetings" className="flex flex-col gap-2 p-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    )
  }
  if (meetings.length === 0) {
    return (
      <div className="p-2">
        <EmptyState
          icon={AudioLines}
          title="No meetings yet"
          description="Press Record when the call starts."
        />
      </div>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      {groupMeetings(meetings, now).map((group) => (
        <SidebarGroup key={group.label}>
          <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
          <SidebarMenu>
            {group.meetings.map((m) => (
              <SidebarMenuItem key={m.id}>
                <div className="group/meeting flex items-center gap-1">
                  {renaming === m.id ? (
                    <div className="flex min-w-0 flex-1 py-1">
                      <TitleEditor meeting={m} onDone={() => setRenaming(null)} />
                    </div>
                  ) : (
                    <SidebarMenuButton
                      isActive={shown === m.id}
                      onClick={() => setShown(m.id)}
                      className="min-w-0 flex-1"
                    >
                      <span className="min-w-0 flex-1 truncate">{m.title}</span>
                      {PHASE_BADGE[m.phase] !== undefined ? (
                        <Badge variant={m.phase === 'finishing' ? 'info' : 'destructive'}>
                          {PHASE_BADGE[m.phase]}
                        </Badge>
                      ) : (
                        <span className="type-caption tabular-nums">
                          {group.label === 'Earlier'
                            ? day.format(new Date(m.startedAt))
                            : time.format(new Date(m.startedAt))}
                        </span>
                      )}
                    </SidebarMenuButton>
                  )}
                  <span className="motion-respond shrink-0 opacity-0 group-focus-within/meeting:opacity-100 group-hover/meeting:opacity-100 has-data-[state=open]:opacity-100">
                    <MeetingMenu meeting={m} onRename={() => setRenaming(m.id)} />
                  </span>
                </div>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </div>
  )
}
