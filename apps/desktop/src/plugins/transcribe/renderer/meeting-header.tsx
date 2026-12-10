/**
 * The meetings surface's top row, one line: back to the list while a meeting
 * is shown, the profile the next meeting starts with (this machine's first
 * unless another is picked; none is needed) and a menu for the profiles and
 * the speech service, the title (the recording meeting's own while it
 * records), which audio it records, how a recording meeting is doing
 * (`meeting-status.tsx`) with the reminder that it records, and on the right
 * the level, the timer and Record or Stop. While a meeting records, the
 * audio toggles show what is actually recorded. Record with transcription
 * not set up opens the speech service instead. Under the row, only while
 * something is wrong: the notice when transcription is not set up, a source
 * asked for that is not recorded, and a recording that failed.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import {
  ArrowLeft,
  Circle,
  Ellipsis,
  MicIcon,
  MonitorSpeaker,
  Square,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { cn, useNow } from '@/plugin-api'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { IconButton } from '@/composites/icon-button'
import { clock } from '../shared/scribe-prompt'
import { meetingName } from './meeting-claim'
import { MeetingStatus, RecordingPill } from './meeting-status'
import { ProfileDialog } from './profile-dialog'
import {
  clearRecorderErrorAtom,
  levelAtom,
  selectedRecorderAtom,
  recordingAtom,
  startRecordingAtom,
  stopRecordingAtom,
} from './recorder'
import { SpeechKeyDialog, SpeechKeyNotice } from './speech-key'
import {
  meetingStatesAtom,
  profilesAtom,
  recordSourcesAtom,
  recordTitleAtom,
  selectedProfileIdAtom,
  shownMeetingIdAtom,
  speechKeyAtom,
} from './state'

type Source = 'microphone' | 'system'

const SOURCES: ReadonlyArray<{ value: Source; label: string; icon: typeof MicIcon }> = [
  { value: 'microphone', label: 'Microphone', icon: MicIcon },
  { value: 'system', label: 'Computer audio', icon: MonitorSpeaker },
]

function Timer({ since }: { since: number }): React.JSX.Element {
  const now = useNow(1000)
  return (
    <span className="text-sm tabular-nums" aria-label="Recording time">
      {clock((now - since) / 1000)}
    </span>
  )
}

function LevelMeter(): React.JSX.Element {
  const level = useAtomValue(levelAtom)
  return (
    <Progress
      aria-label="Input level"
      value={Math.round(Math.min(1, level) * 100)}
      className="w-16"
    />
  )
}

/**
 * `path` is a meeting folder opened from the vault's tree: Record starts the
 * meeting there, under the folder's name, and there is no list to go back
 * to. `meetingId` is that folder's meeting once it records.
 */
export function MeetingHeader({
  path,
  meetingId,
  visible = true,
  layout = 'row',
  back = false,
}: {
  path?: string
  meetingId?: string
  visible?: boolean
  /** `row`, the view's header; `stack`, the setup in the Meetings sidebar. */
  layout?: 'row' | 'stack'
  /** Back to the list, where this view holds the list itself. */
  back?: boolean
}): React.JSX.Element {
  const stack = layout === 'stack'
  const profiles = useAtomValue(profilesAtom)
  const [profileId, setProfileId] = useAtom(selectedProfileIdAtom)
  const rec = useAtomValue(selectedRecorderAtom)
  const captureBusy = useAtomValue(recordingAtom)
  const start = useSetAtom(startRecordingAtom)
  const stop = useSetAtom(stopRecordingAtom)
  const clearError = useSetAtom(clearRecorderErrorAtom)
  const [shown, setShown] = useAtom(shownMeetingIdAtom)
  const states = useAtomValue(meetingStatesAtom)
  const recording = rec.meetingId === null ? undefined : states[rec.meetingId]
  // The meeting the person is looking at, else the one recording.
  const looked = meetingId ?? (path === undefined ? shown : null)
  const watched = (looked === null ? undefined : states[looked]) ?? recording
  const live = watched?.phase === 'recording' ? watched : undefined
  // The next meeting's title is shared with the sidebar's Record; a folder's
  // meeting is named after its folder.
  const [sharedTitle, setSharedTitle] = useAtom(recordTitleAtom)
  const [folderTitle, setFolderTitle] = useState(() =>
    path === undefined ? '' : meetingName(path).replace(/^\d{4}-\d{2}-\d{2} /, ''),
  )
  const title = path === undefined ? sharedTitle : folderTitle
  const setTitle = path === undefined ? setSharedTitle : setFolderTitle
  const [sources, setSources] = useAtom(recordSourcesAtom)
  const [editing, setEditing] = useState<'new' | 'edit' | null>(null)
  const [keyOpen, setKeyOpen] = useState(false)
  const [profileSelectOpen, setProfileSelectOpen] = useState(false)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  useEffect(() => {
    if (visible) return
    setProfileSelectOpen(false)
    setProfileMenuOpen(false)
  }, [visible])
  const speech = useAtomValue(speechKeyAtom)
  const busy = rec.phase !== 'idle'
  const profile = profiles?.find((p) => p.id === profileId)
  const microphone = sources.includes('microphone')
  const system = sources.includes('system')
  const canRecord = sources.length > 0
  // While it records, what is: a source the system refused is not shown on.
  const shownSources: readonly Source[] =
    busy && rec.sources !== null
      ? SOURCES.map((s) => s.value).filter((v) => rec.sources![v])
      : sources
  const record = () => {
    if (speech?.ready === false) return setKeyOpen(true)
    void start({ profileId, title, microphone, system, ...(path === undefined ? {} : { path }) })
  }

  const profileControls = (
    <>
      <div
        className={
          stack ? 'flex min-w-0 flex-1 items-center gap-1' : 'flex shrink-0 items-center gap-1'
        }
      >
        <Select
          open={visible && profileSelectOpen}
          onOpenChange={(open) => setProfileSelectOpen(visible && open)}
          value={profileId ?? ''}
          onValueChange={setProfileId}
          disabled={busy || profiles === null || profiles.length === 0}
        >
          <SelectTrigger
            size="sm"
            className={stack ? 'min-w-0 flex-1' : 'w-40'}
            aria-label="Profile"
          >
            <SelectValue placeholder={profiles === null ? 'Loading…' : 'Default'} />
          </SelectTrigger>
          <SelectContent>
            {(profiles ?? []).map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DropdownMenu
          open={visible && profileMenuOpen}
          onOpenChange={(open) => setProfileMenuOpen(visible && open)}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Profiles and speech service">
                  <Ellipsis aria-hidden />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Profiles and speech service</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start">
            {profile !== undefined && (
              <DropdownMenuItem onSelect={() => setEditing('edit')}>Edit profile…</DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => setEditing('new')}>New profile…</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setKeyOpen(true)}>Speech service…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  )
  const titleField = (
    <>
      {busy && recording !== undefined ? (
        <h1 className={cn('truncate text-sm font-medium', stack ? 'px-1' : 'max-w-sm min-w-24')}>
          {recording.title}
        </h1>
      ) : (
        <Input
          aria-label="Meeting title"
          placeholder="Meeting title"
          className={stack ? 'w-full' : 'max-w-sm min-w-24 flex-1'}
          value={title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
    </>
  )
  const sourceToggles = (
    <>
      <ToggleGroup
        type="multiple"
        variant="outline"
        size="sm"
        spacing={0}
        aria-label="Audio to record"
        value={[...shownSources]}
        disabled={busy}
        onValueChange={(v) => setSources(v as Source[])}
        className="shrink-0"
      >
        {SOURCES.map(({ value, label, icon: Icon }) => (
          <Tooltip key={value}>
            <TooltipTrigger asChild>
              <ToggleGroupItem value={value} aria-label={label}>
                <Icon aria-hidden />
              </ToggleGroupItem>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        ))}
      </ToggleGroup>
    </>
  )
  const liveParts = live !== undefined && (
    <>
      <MeetingStatus meeting={live} />
      <RecordingPill />
    </>
  )
  // In the row they sit among its controls; stacked, on a line of their own.
  const liveStatus =
    stack && live !== undefined ? (
      <div className="flex flex-wrap items-center gap-2">{liveParts}</div>
    ) : (
      liveParts
    )
  const recordControls = (
    <>
      <div className="ms-auto flex shrink-0 items-center gap-2">
        {visible && rec.phase === 'recording' && rec.startedAt !== null && (
          <>
            <LevelMeter />
            <Timer since={rec.startedAt} />
          </>
        )}
        {rec.phase === 'idle' ? (
          <Button size="sm" disabled={!canRecord || captureBusy} onClick={record}>
            <Circle aria-hidden className="fill-current text-destructive" />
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
            {rec.phase === 'starting'
              ? 'Starting…'
              : rec.phase === 'stopping'
                ? 'Stopping…'
                : 'Stop'}
          </Button>
        )}
      </div>
    </>
  )
  const notices = (
    <>
      <SpeechKeyNotice onSetUp={() => setKeyOpen(true)} narrow={stack} />
      {rec.warning !== null && (
        <Alert variant="warning" aria-label="Not recorded">
          <TriangleAlert aria-hidden />
          <AlertTitle>
            Only the {rec.sources?.microphone === true ? 'microphone' : 'computer audio'} is
            recording
          </AlertTitle>
          <AlertDescription>{rec.warning}</AlertDescription>
          <AlertAction>
            <IconButton label="Dismiss" size="icon-xs" onClick={() => clearError()}>
              <X aria-hidden />
            </IconButton>
          </AlertAction>
        </Alert>
      )}
      {rec.error !== null && (
        <Alert variant="destructive">
          <AlertDescription>{rec.error}</AlertDescription>
          <AlertAction>
            <IconButton label="Dismiss" size="icon-xs" onClick={() => clearError()}>
              <X aria-hidden />
            </IconButton>
          </AlertAction>
        </Alert>
      )}
      {editing !== null && (
        <ProfileDialog
          profile={editing === 'edit' ? profile : undefined}
          visible={visible}
          onClose={() => setEditing(null)}
        />
      )}
      <SpeechKeyDialog
        open={keyOpen}
        visible={visible}
        onOpenChange={(open) => visible && setKeyOpen(open)}
      />
    </>
  )

  // In the shell's sidebar: the setup stacked over the meeting list, without
  // Record, which the sidebar's header holds (`meetings-sidebar.tsx`).
  if (stack) {
    return (
      <div className="flex shrink-0 flex-col gap-2 border-b border-divider p-2">
        {titleField}
        <div className="flex min-w-0 items-center gap-1">
          {profileControls}
          {sourceToggles}
        </div>
        {liveStatus}
        {notices}
      </div>
    )
  }
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-divider px-4 py-2">
      <div className="flex min-w-0 items-center gap-2">
        {back && shown !== null && path === undefined && (
          <IconButton label="All meetings" onClick={() => setShown(null)}>
            <ArrowLeft aria-hidden />
          </IconButton>
        )}
        {profileControls}
        {titleField}
        {sourceToggles}
        {liveStatus}
        {recordControls}
      </div>
      {notices}
    </div>
  )
}
