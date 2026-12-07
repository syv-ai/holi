/**
 * The event card, from ReUI's `event-calendar-3` block: an anchored card
 * that reads an event, and edits or creates one.
 *
 * Reading shows what Google says about it: when, which calendar, where, the
 * call to join, who organised it and how many are invited, and the invitation
 * itself, which goes down the same sandboxed path a mail body does. Editing
 * and deleting are offered only for an event Holi may change: on the primary
 * calendar with nobody invited, since a change would email them. Any other
 * opens in Google Calendar.
 *
 * New meetings may invite guests and request Meet. A submitted operation is
 * recovered by its exact ID and account; edits and deletes still refuse events
 * with attendees.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { dayAfter, localDate } from '@holi/shared'
import { subDays } from 'date-fns'
import { useMeetingCreation, type MeetingIdentity } from './use-meeting-creation'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
} from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import { IconButton } from '@/composites/icon-button'
import {
  CalendarIcon,
  ClipboardListIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileTextIcon,
  InfoIcon,
  MapPinIcon,
  PaperclipIcon,
  PencilIcon,
  Trash2Icon,
  UserIcon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from 'lucide-react'
import { InputGroup } from '@/components/ui/input-group'
import { toast } from 'sonner'
import type { GoogleEventData } from '../calendar-data'
import { ChipInput } from '../chip-input'
import { recipientSuggestions } from '../recipient-suggestions'
import { descriptionHtml } from '../event-description'
import type { MailAddress } from '../mail-types'
import { SandboxedHtml } from '../sandboxed-html'
import { dayMonth, longDay, timeOf, type TimeFormat } from './calendar-format'
import { useTimeFormat } from './calendar-settings'
import { CalendarDot, DateField, LocationField, TimeSelect } from './event-fields'
import { useRememberedLocations } from './remembered-locations'
import { EventAttachments } from './event-attachments'
import { useGuestSuggestions } from './use-guest-suggestions'

/** The edit buffer. Dates are "yyyy-MM-dd", times are "HH:mm". */
export interface EventDraft {
  /** The calendar item's id; absent while creating. */
  key?: string
  /** Google's id, which the writes take. */
  googleId?: string
  calendarId?: string
  title: string
  location: string
  description: string
  date: string
  /** Inclusive last day. */
  dateEnd: string
  start: string
  end: string
  allDay: boolean
  calendarName: string
  color: string
  /** Everything Google said, for reading; absent while creating. */
  data?: GoogleEventData
}

type EventCardMode = 'view' | 'edit' | 'create'

export interface EventCardState {
  mode: EventCardMode
  draft: EventDraft
  identity: number
}

export interface EventCardAnchor {
  rect: DOMRect
  element: HTMLElement | null
  fallback?: HTMLElement | null
}

export interface MeetingFormDraft {
  guests: MailAddress[]
  guestText?: string
  meet: boolean
}

interface EventCardProps {
  meetingIdentity: MeetingIdentity | null
  attachmentContext?: { remote: string; sub: string; openConnections: () => void } | null
  meetingDraft: MeetingFormDraft
  onMeetingDraftChange: (draft: MeetingFormDraft) => void
  onCreated: () => void
  /** Places on the events already loaded, offered after the remembered ones. */
  seenLocations?: readonly string[]
  onInitialOptions?: (identity: number, hasRecovery: boolean) => void
  onRecoveryFinished?: (identity: number) => void
  state: EventCardState | null
  anchor: EventCardAnchor | null
  saving: boolean
  /** Offered only in a vault that runs tasks. */
  canCreateTask: boolean
  onOpenChange: (open: boolean) => void
  onEdit: () => void
  /** Save what the form holds: the draft it was opened with, as edited. */
  onSave: (draft: EventDraft) => Promise<boolean>
  onDraftChange: (draft: EventDraft) => void
  onDelete: () => Promise<void>
  onCreateTask: () => Promise<void>
  onOpenExternal: (url: string) => void
}

const toDate = (day: string, time: string) => new Date(`${day}T${time}:00`)

const NO_PLACES: readonly string[] = []

/** ReUI inline dot separator between two rendered segments. */
function Dot() {
  return <span aria-hidden="true" className="bg-muted-foreground/40 size-1 shrink-0 rounded-full" />
}

/** The "when" split into a date part and (for timed events) a time-range part,
 *  respecting all-day + multi-day spans. */
function whenParts(draft: EventDraft, clock: TimeFormat): { date: string; time: string | null } {
  const start = toDate(draft.date, draft.allDay ? '00:00' : draft.start)
  const sameDay = draft.date === draft.dateEnd
  if (draft.allDay) {
    return {
      date: sameDay
        ? longDay(start)
        : `${dayMonth(start)} - ${dayMonth(toDate(draft.dateEnd, '00:00'))}`,
      time: null,
    }
  }
  const end = toDate(draft.dateEnd, draft.end)
  if (!sameDay) {
    return {
      date: `${dayMonth(start)}, ${timeOf(start, clock)} - ${dayMonth(end)}, ${timeOf(end, clock)}`,
      time: null,
    }
  }
  return { date: longDay(start), time: `${timeOf(start, clock)} - ${timeOf(end, clock)}` }
}

/** Inclusive all-day span in days. */
function allDayDays(draft: EventDraft): number {
  const start = new Date(`${draft.date}T00:00:00`)
  const end = new Date(`${draft.dateEnd}T00:00:00`)
  return Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
}

/** Timed duration, e.g. "1h 30m". */
function durationLabel(draft: EventDraft): string {
  const start = toDate(draft.date, draft.start)
  const end = toDate(draft.dateEnd, draft.end)
  const mins = Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000))
  const hours = Math.floor(mins / 60)
  const rest = mins % 60
  if (hours && rest) return `${hours}h ${rest}m`
  if (hours) return `${hours}h`
  return `${rest}m`
}

/** What a non-meeting block is. An ordinary meeting is the baseline. */
const KIND_LABELS: Partial<Record<GoogleEventData['kind'], string>> = {
  outOfOffice: 'Out of office',
  focusTime: 'Focus time',
  birthday: 'Birthday',
}

/** The clock detail: a strong date/time line, then a muted meta line (all-day
 *  or duration, recurrence, free time) with dot separators between segments. */
function WhenDetail({ draft }: { draft: EventDraft }) {
  const parts = whenParts(draft, useTimeFormat())
  const days = draft.allDay ? allDayDays(draft) : 0
  const meta = [
    draft.data?.recurring ? 'Repeats' : null,
    draft.data !== undefined && !draft.data.busy ? 'Free: doesn’t block time' : null,
    draft.data !== undefined ? (KIND_LABELS[draft.data.kind] ?? null) : null,
  ].filter((part): part is string => part !== null)
  return (
    <>
      <div className="text-foreground flex flex-wrap items-center gap-x-1.5">
        <span>{parts.date}</span>
        {parts.time && (
          <>
            <Dot />
            <span>{parts.time}</span>
          </>
        )}
      </div>
      <div className="type-caption mt-1 flex flex-wrap items-center gap-x-1.5">
        <span>{draft.allDay ? 'All day' : durationLabel(draft)}</span>
        {draft.allDay && days > 1 && (
          <>
            <Dot />
            <span>{days} days</span>
          </>
        )}
        {meta.map((part) => (
          <span key={part} className="contents">
            <Dot />
            <span>{part}</span>
          </span>
        ))}
      </div>
    </>
  )
}

export function EventCard({
  meetingIdentity,
  attachmentContext,
  meetingDraft,
  onMeetingDraftChange,
  onCreated,
  seenLocations = NO_PLACES,
  onInitialOptions,
  onRecoveryFinished,
  state,
  anchor,
  saving,
  canCreateTask,
  onOpenChange,
  onEdit,
  onSave,
  onDraftChange,
  onDelete,
  onCreateTask,
  onOpenExternal,
}: EventCardProps) {
  const virtualRef = useMemo(() => {
    const initialElementRect = anchor?.element?.getBoundingClientRect()
    const point =
      anchor?.rect.width === 1 && initialElementRect
        ? { x: anchor.rect.x - initialElementRect.x, y: anchor.rect.y - initialElementRect.y }
        : null
    return {
      current: {
        contextElement: anchor?.element ?? undefined,
        getBoundingClientRect: () => {
          if (!anchor?.element?.isConnected) return anchor?.rect ?? new DOMRect()
          const rect = anchor.element.getBoundingClientRect()
          return point
            ? new DOMRect(rect.x + Math.min(point.x, rect.width), rect.y + point.y, 1, 1)
            : rect
        },
      },
    }
  }, [anchor])
  const escapeClose = useRef(false)
  const explicitClose = useRef(false)
  const successfulAction = useRef(false)
  const activeCardIdentity = useRef<number | null>(null)
  activeCardIdentity.current = state?.identity ?? null
  const isForm = state?.mode === 'edit' || state?.mode === 'create'
  const label = isForm ? (state?.mode === 'edit' ? 'Edit event' : 'New event') : state?.draft.title
  return (
    <Popover open={state !== null && anchor !== null} onOpenChange={onOpenChange}>
      {anchor && <PopoverAnchor virtualRef={virtualRef} />}
      {state && anchor && (
        <PopoverContent
          size="calendar"
          variant="flush"
          // Beside what it is about, as a calendar's card is: the full height
          // of the window is its own, so the form fits without scrolling, and
          // the slot or event it came from stays in view.
          align="center"
          side={anchor.rect.x > window.innerWidth / 2 ? 'left' : 'right'}
          aria-label={label || 'Event details'}
          aria-busy={saving}
          onOpenAutoFocus={(event) => {
            escapeClose.current = false
            event.preventDefault()
            const content = event.currentTarget as HTMLElement
            if (isForm) content.querySelector<HTMLInputElement>('#event-title')?.focus()
            else content.querySelector<HTMLElement>('[data-event-card-focus]')?.focus()
          }}
          onEscapeKeyDown={(event) => {
            if (saving) event.preventDefault()
            else escapeClose.current = true
          }}
          onCloseAutoFocus={(event) => {
            // A queued card may already be open when the old focus scope settles.
            if (
              activeCardIdentity.current !== null &&
              activeCardIdentity.current !== state.identity
            ) {
              event.preventDefault()
              return
            }
            const origin = anchor.element
            const target =
              origin?.isConnected &&
              origin.matches('button:not(:disabled),a[href],input:not(:disabled),[tabindex]')
                ? origin
                : anchor.fallback
            if (
              (escapeClose.current || explicitClose.current || successfulAction.current) &&
              target?.isConnected
            ) {
              event.preventDefault()
              target.focus()
            }
            escapeClose.current = false
            explicitClose.current = false
            successfulAction.current = false
          }}
        >
          <span role="status" className="sr-only">
            {saving ? 'Working…' : ''}
          </span>
          {isForm ? (
            <EventForm
              key={`${meetingIdentity?.remote}:${meetingIdentity?.sub}:${state.identity}`}
              identity={state.mode === 'create' ? meetingIdentity : null}
              onCreated={onCreated}
              seenLocations={seenLocations}
              onInitialOptions={(hasRecovery) => onInitialOptions?.(state.identity, hasRecovery)}
              onRecoveryFinished={() => onRecoveryFinished?.(state.identity)}
              onOpenExternal={onOpenExternal}
              draft={state.draft}
              onDraftChange={onDraftChange}
              meetingDraft={meetingDraft}
              onMeetingDraftChange={onMeetingDraftChange}
              mode={state.mode as 'edit' | 'create'}
              saving={saving}
              onSave={async (draft) => {
                successfulAction.current = false
                const identity = state.identity
                const saved = await onSave(draft)
                successfulAction.current = saved && activeCardIdentity.current === identity
                return successfulAction.current
              }}
              onDelete={onDelete}
              onClose={() => {
                explicitClose.current = true
                onOpenChange(false)
              }}
            />
          ) : (
            <EventView
              draft={state.draft}
              attachmentContext={attachmentContext}
              canCreateTask={canCreateTask}
              saving={saving}
              onEdit={onEdit}
              onDelete={onDelete}
              onCreateTask={onCreateTask}
              onOpenExternal={onOpenExternal}
              onClose={() => {
                explicitClose.current = true
                onOpenChange(false)
              }}
            />
          )}
        </PopoverContent>
      )}
    </Popover>
  )
}

/** Header close button, shared by view + form. */
function CloseButton({ onClose, disabled }: { onClose: () => void; disabled: boolean }) {
  return (
    <IconButton
      type="button"
      label="Close"
      className="-me-1 shrink-0"
      onClick={onClose}
      disabled={disabled}
    >
      <XIcon className="size-4" aria-hidden="true" />
    </IconButton>
  )
}

/** A labeled detail row for the view mode: fixed-width icon gutter + content. */
function DetailRow({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span
        aria-hidden="true"
        className="text-muted-foreground flex size-4 shrink-0 items-center justify-center [&_svg]:size-4"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1 text-sm">{children}</div>
    </div>
  )
}

function EventView({
  draft,
  attachmentContext,
  canCreateTask,
  saving,
  onEdit,
  onDelete,
  onCreateTask,
  onOpenExternal,
  onClose,
}: {
  draft: EventDraft
  attachmentContext: EventCardProps['attachmentContext']
  canCreateTask: boolean
  saving: boolean
  onEdit: () => void
  onDelete: () => Promise<void>
  onCreateTask: () => Promise<void>
  onOpenExternal: (url: string) => void
  onClose: () => void
}) {
  const data = draft.data
  const editable = data?.editable === true
  return (
    <>
      {/* Header: title + state badges share one line. The calendar color is
          shown in the Calendar detail row below, not repeated here. */}
      <div className="flex shrink-0 items-center gap-2.5 border-b px-5 py-3">
        <PopoverTitle
          data-event-card-focus
          tabIndex={-1}
          className="min-w-0 shrink truncate type-title leading-tight"
        >
          {draft.title}
        </PopoverTitle>
        <PopoverDescription className="sr-only">Event details.</PopoverDescription>
        {draft.allDay && (
          <Badge variant="secondary" className="shrink-0">
            All day
          </Badge>
        )}
        {data?.myResponse === 'needsAction' && (
          <Badge variant="warning" className="shrink-0">
            Invited
          </Badge>
        )}
        {data?.myResponse === 'tentative' && (
          <Badge variant="info" className="shrink-0">
            Maybe
          </Badge>
        )}
        {/* spacer keeps the badges next to the title and the close at the edge */}
        <div aria-hidden="true" className="flex-1" />
        {data && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="shrink-0"
                onClick={() => onOpenExternal(data.htmlLink)}
              >
                <ExternalLinkIcon className="size-4" aria-hidden="true" />
                <span className="sr-only">Open in Google Calendar</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Open in Google Calendar</TooltipContent>
          </Tooltip>
        )}
        <CloseButton onClose={onClose} disabled={saving} />
      </div>

      {/* Details */}
      <div className="flex min-h-0 flex-1">
        <ScrollArea className="flex-1">
          <div className="flex flex-col gap-4 px-5 py-5">
            <DetailRow icon={<ClockIcon />}>
              <WhenDetail draft={draft} />
            </DetailRow>

            <DetailRow icon={<CalendarIcon />}>
              <div className="flex items-center gap-2">
                <CalendarDot color={draft.color} />
                <span className="text-foreground truncate">{draft.calendarName}</span>
                {data?.mine === false && <span className="type-caption shrink-0">Subscribed</span>}
              </div>
            </DetailRow>

            {data?.conferenceUrl && (
              <DetailRow icon={<VideoIcon />}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenExternal(data.conferenceUrl!)}
                >
                  Join the call
                </Button>
              </DetailRow>
            )}

            {draft.location && (
              <DetailRow icon={<MapPinIcon />}>
                <p className="text-foreground break-words">{draft.location}</p>
              </DetailRow>
            )}

            {data?.organizer && (
              <DetailRow icon={<UserIcon />}>
                <span className="text-foreground truncate">{data.organizer}</span>
              </DetailRow>
            )}

            {data !== undefined && data.attendeeCount > 1 && (
              <DetailRow icon={<UsersIcon />}>
                <span className="type-caption">{data.attendeeCount} people</span>
              </DetailRow>
            )}

            {data?.description && data.description.trim() !== '' && (
              <div className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="text-muted-foreground flex size-4 shrink-0 items-center justify-center pt-0.5 [&_svg]:size-4"
                >
                  <FileTextIcon />
                </span>
                {/* Whoever sent the invitation wrote this, so all of it goes
                    down the same sandboxed path a mail body does. */}
                <div className="min-w-0 flex-1">
                  <SandboxedHtml
                    html={descriptionHtml(data.description)}
                    label={`description of ${draft.title}`}
                  />
                </div>
              </div>
            )}

            {attachmentContext && data && draft.calendarId && draft.googleId && (
              <DetailRow icon={<PaperclipIcon />}>
                <EventAttachments
                  key={JSON.stringify([
                    attachmentContext.remote,
                    attachmentContext.sub,
                    draft.calendarId,
                    draft.googleId,
                  ])}
                  remote={attachmentContext.remote}
                  target={{
                    expectedAccountSub: attachmentContext.sub,
                    calendarId: draft.calendarId,
                    eventId: draft.googleId,
                  }}
                  eventTitle={draft.title}
                  onOpenExternal={onOpenExternal}
                  onOpenConnections={attachmentContext.openConnections}
                  openCalendar={() => onOpenExternal(data.htmlLink)}
                />
              </DetailRow>
            )}
          </div>
        </ScrollArea>
      </div>

      {/* Actions */}
      <div className="bg-muted flex shrink-0 items-center gap-2 border-t px-5 py-3">
        {editable && <DeleteEventButton onDelete={onDelete} disabled={saving} />}
        {!editable && data !== undefined && (
          <p className="type-caption min-w-0">
            {data.attendeeCount > 0
              ? 'Has guests: change it in Google Calendar, which emails them.'
              : 'Not on your calendar: change it in Google Calendar.'}
          </p>
        )}
        <div aria-hidden="true" className="flex-1" />
        {canCreateTask && (
          <Button
            type="button"
            variant="outline"
            onClick={() => void onCreateTask()}
            disabled={saving}
          >
            <ClipboardListIcon className="size-4" aria-hidden="true" />
            Task
          </Button>
        )}
        {editable ? (
          <Button type="button" onClick={onEdit} disabled={saving}>
            <PencilIcon className="size-4" aria-hidden="true" />
            Edit
          </Button>
        ) : (
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Close
          </Button>
        )}
      </div>
    </>
  )
}

/**
 * The form owns its edit buffer, so a keystroke re-renders the form and not
 * the calendar behind it: held by the view, every key re-rendered the week
 * grid and the rail.
 */
function EventForm({
  identity,
  onCreated,
  seenLocations,
  onInitialOptions,
  onRecoveryFinished,
  onOpenExternal,
  draft: initial,
  onDraftChange,
  meetingDraft,
  onMeetingDraftChange,
  mode,
  saving,
  onSave: save,
  onDelete,
  onClose,
}: {
  draft: EventDraft
  onDraftChange: (draft: EventDraft) => void
  meetingDraft: MeetingFormDraft
  onMeetingDraftChange: (draft: MeetingFormDraft) => void
  mode: 'edit' | 'create'
  identity: MeetingIdentity | null
  onCreated: () => void
  seenLocations: readonly string[]
  onInitialOptions?: (hasRecovery: boolean) => void
  onRecoveryFinished?: () => void
  onOpenExternal: (url: string) => void
  saving: boolean
  onSave: (draft: EventDraft) => Promise<boolean>
  onDelete: () => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const initialRef = useRef(initial)
  initialRef.current = initial
  const [guests, setGuests] = useState(meetingDraft.guests)
  const guestsRef = useRef(guests)
  guestsRef.current = guests
  /** An address typed but not yet a chip: it already makes this an invitation. */
  const [guestText, setGuestText] = useState(meetingDraft.guestText ?? '')
  const [meet, setMeet] = useState(meetingDraft.meet)
  const guestSuggestions = useGuestSuggestions(
    identity?.remote ?? null,
    identity?.sub ?? null,
    mode === 'create',
  )
  useEffect(() => {
    if (guestSuggestions.failed) {
      toast.error('Guest suggestions are unavailable. You can enter an email address.')
    }
  }, [guestSuggestions.failed])
  const locations = useRememberedLocations(identity?.sub ?? null, seenLocations)
  const rememberLocation = locations.remember
  const meeting = useMeetingCreation(identity, onCreated)
  const rememberedOperation = useRef<string | null>(null)
  useEffect(() => {
    const accepted = meeting.operation?.accepted ? meeting.operation.input : null
    if (!accepted || rememberedOperation.current === accepted.operation) return
    rememberedOperation.current = accepted.operation
    rememberLocation(accepted.location)
  }, [meeting.operation, rememberLocation])
  const restored = meeting.operation?.input
  const optionsReported = useRef(false)
  useEffect(() => {
    if (!meeting.resolved || meeting.loading || optionsReported.current) return
    optionsReported.current = true
    onInitialOptions?.(meeting.operation !== null)
  }, [meeting.resolved, meeting.loading, meeting.operation, onInitialOptions])
  useEffect(() => {
    if (!restored) return
    const start = new Date(restored.start)
    const end = new Date(restored.end)
    const time = (date: Date) =>
      `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    const old = initialRef.current
    const restoredDraft = {
      ...old,
      title: restored.title,
      location: restored.location,
      description: restored.description ?? '',
      allDay: restored.allDay,
      date: restored.allDay ? restored.start : localDate(start),
      dateEnd: restored.allDay
        ? localDate(subDays(new Date(`${restored.end}T00:00:00`), 1))
        : localDate(end),
      start: restored.allDay ? old.start : time(start),
      end: restored.allDay ? old.end : time(end),
    }
    setDraft(restoredDraft)
    onDraftChange(restoredDraft)
    const restoredGuests = restored.guests.map((email) => ({ name: email, email }))
    setGuests(restoredGuests)
    setGuestText('')
    setMeet(restored.meet)
    onMeetingDraftChange({ guests: restoredGuests, guestText: '', meet: restored.meet })
  }, [restored, onDraftChange, onMeetingDraftChange])
  const locked = meeting.busy || meeting.submitted !== null
  const disabled = saving || meeting.loading || meeting.busy
  const invites = guests.length > 0 || guestText.trim() !== ''
  const lockedRef = useRef(false)
  const titleInput = useRef<HTMLInputElement>(null)
  lockedRef.current = locked || meeting.loading
  useEffect(() => {
    if (mode === 'create' && !meeting.loading) titleInput.current?.focus()
  }, [mode, meeting.loading])
  const patch = useCallback(
    (partial: Partial<EventDraft>) => {
      if (lockedRef.current) return
      setDraft((previous) => {
        const next = { ...previous, ...partial }
        onDraftChange(next)
        return next
      })
    },
    [onDraftChange],
  )
  // Stable, so the memoised time selects skip a keystroke in the title.
  const setStart = useCallback((start: string) => patch({ start }), [patch])
  const setEnd = useCallback((end: string) => patch({ end }), [patch])
  const onSave = () => {
    if (mode === 'edit') return save(draft)
    if (!identity) return toast.error('Wait for the Google account to finish loading.')
    if (disabled) return
    const title = draft.title.trim()
    if (!title) return toast.error('Give it a title.')
    const start = draft.allDay ? draft.date : toDate(draft.date, draft.start).toISOString()
    const end = draft.allDay
      ? dayAfter(draft.dateEnd)
      : toDate(draft.dateEnd, draft.end).toISOString()
    if (Date.parse(end) <= Date.parse(start)) return toast.error('It has to end after it starts.')
    // The guest field keeps what is not an address, so it never quietly drops
    // someone the person meant to invite.
    if (guestText.trim() !== '') return toast.error('Enter a valid email address for each guest.')
    void meeting.submit({
      title,
      start,
      end,
      allDay: draft.allDay,
      location: draft.location.trim(),
      description: draft.description,
      guests: guests.map((guest) => guest.email),
      meet,
    })
  }
  return (
    <>
      {/* Header */}
      <div className="flex shrink-0 items-start gap-3 border-b px-5 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <PopoverTitle>
            <span className="type-title">{mode === 'edit' ? 'Edit event' : 'New event'}</span>
          </PopoverTitle>
          <PopoverDescription>
            <span className="flex min-w-0 items-center gap-2">
              <CalendarDot color={draft.color} />
              <span className="type-caption truncate">{draft.calendarName}</span>
            </span>
          </PopoverDescription>
        </div>
        <CloseButton onClose={onClose} disabled={saving} />
      </div>

      {/* Form body */}
      <div className="flex min-h-0 flex-1">
        <ScrollArea className="flex-1">
          {/* Enter in a text field saves, as a form would. */}
          <div
            className="flex flex-col gap-5 px-5 py-5"
            onKeyDown={(event) => {
              if (
                mode === 'edit' &&
                event.key === 'Enter' &&
                !event.nativeEvent.isComposing &&
                event.target instanceof HTMLInputElement &&
                !saving
              ) {
                event.preventDefault()
                onSave()
              }
            }}
          >
            <FieldSet disabled={locked || meeting.loading}>
              <Field>
                <FieldLabel htmlFor="event-title">Title</FieldLabel>
                <Input
                  id="event-title"
                  ref={titleInput}
                  autoFocus
                  value={draft.title}
                  onChange={(event) => patch({ title: event.target.value })}
                  disabled={saving}
                  placeholder="Title"
                  autoComplete="off"
                />
              </Field>

              <Field orientation="horizontal">
                <FieldLabel htmlFor="event-all-day">
                  All day
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        role="img"
                        tabIndex={0}
                        aria-label="About all-day events"
                        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex cursor-help rounded-full outline-none focus-visible:ring-2"
                      >
                        <InfoIcon className="size-3.5" aria-hidden="true" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-56">
                      All-day events span whole days. They show in the all-day row and as bars
                      across the month view.
                    </TooltipContent>
                  </Tooltip>
                </FieldLabel>
                <Switch
                  id="event-all-day"
                  checked={draft.allDay}
                  onCheckedChange={(checked: boolean) => patch({ allDay: checked })}
                  disabled={saving}
                />
              </Field>

              <div className="flex gap-3">
                <Field className="min-w-0 flex-1">
                  <FieldLabel htmlFor="event-start-date">Starts</FieldLabel>
                  <DateField
                    id="event-start-date"
                    value={draft.date}
                    disabled={saving}
                    onSelect={(date) =>
                      patch({ date, dateEnd: draft.dateEnd < date ? date : draft.dateEnd })
                    }
                  />
                </Field>
                <Field className="min-w-0 flex-1">
                  <FieldLabel htmlFor="event-end-date">Ends</FieldLabel>
                  <DateField
                    id="event-end-date"
                    value={draft.dateEnd}
                    disabled={saving}
                    onSelect={(dateEnd) => patch({ dateEnd })}
                  />
                </Field>
              </div>

              {!draft.allDay && (
                <div className="flex gap-3">
                  <Field className="min-w-0 flex-1">
                    <FieldLabel htmlFor="event-start-time">From</FieldLabel>
                    <TimeSelect
                      id="event-start-time"
                      value={draft.start}
                      disabled={saving}
                      onChange={setStart}
                    />
                  </Field>
                  <Field className="min-w-0 flex-1">
                    <FieldLabel htmlFor="event-end-time">To</FieldLabel>
                    <TimeSelect
                      id="event-end-time"
                      value={draft.end}
                      disabled={saving}
                      onChange={setEnd}
                    />
                  </Field>
                </div>
              )}
              {mode === 'edit' && (
                <FieldDescription>
                  {draft.data?.recurring
                    ? 'Changes this occurrence only.'
                    : 'Nobody is invited, so nobody is emailed.'}
                </FieldDescription>
              )}

              {mode === 'create' && identity && (
                <>
                  {/* Guests sit above the fields that follow, so the address
                      book's suggestions drop over them rather than past the
                      card's end. */}
                  <Field>
                    <FieldLabel htmlFor="event-guests">Guests</FieldLabel>
                    <InputGroup size="wrap">
                      <ChipInput
                        className="min-w-0 flex-1"
                        id="event-guests"
                        label="Guests"
                        value={guests}
                        text={guestText}
                        suggestions={guestSuggestions.people}
                        matchingMode="fuzzy"
                        placeholder="Add people"
                        disabled={locked || meeting.loading}
                        vimIdentity={`event-guests:${identity.remote}:${identity.sub}`}
                        onTextChange={(text) => {
                          setGuestText(text)
                          onMeetingDraftChange({ guests: guestsRef.current, guestText: text, meet })
                        }}
                        onChange={(next) => {
                          guestsRef.current = next
                          setGuests(next)
                          onMeetingDraftChange({ guests: next, guestText, meet })
                        }}
                      />
                    </InputGroup>
                    <FieldDescription>
                      Invitations are sent only when you press the create button.
                    </FieldDescription>
                    {guestSuggestions.loading && (
                      <Skeleton
                        role="status"
                        aria-label="Loading guest suggestions"
                        className="h-6 w-full"
                      />
                    )}
                    {!guestSuggestions.loading &&
                      !guestSuggestions.failed &&
                      recipientSuggestions(guestSuggestions.people, guests, guestText, 'fuzzy')
                        .length === 0 && (
                        <p role="status" className="type-caption">
                          {guestText.trim()
                            ? 'No matching people. '
                            : 'Find a person by name or email. '}
                          You can enter a full email address.
                        </p>
                      )}
                    {guestSuggestions.limited && (
                      <p className="type-caption">
                        Showing people from recent mail and calendar history.
                      </p>
                    )}
                    {(guestSuggestions.failed || guestSuggestions.limited) && (
                      <div role="status" className="flex items-center gap-2 text-sm">
                        {guestSuggestions.failed && (
                          <span>
                            Some guest suggestions could not be loaded. You can enter an email
                            address.
                          </span>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={guestSuggestions.retry}
                        >
                          Retry suggestions
                        </Button>
                      </div>
                    )}
                  </Field>
                  <Field orientation="horizontal">
                    <FieldLabel htmlFor="event-meet">Add Google Meet</FieldLabel>
                    <Switch
                      id="event-meet"
                      checked={meet}
                      disabled={!meeting.supported}
                      onCheckedChange={(checked) => {
                        setMeet(checked)
                        onMeetingDraftChange({ guests, guestText, meet: checked })
                      }}
                    />
                  </Field>
                  {!meeting.loading && !meeting.supported && (
                    <p className="type-label">Google Meet is unavailable for this calendar.</p>
                  )}
                </>
              )}

              {mode === 'create' && (
                // A place is set when the event is made; moving one keeps it.
                <Field>
                  <FieldLabel htmlFor="event-location">Location</FieldLabel>
                  <LocationField
                    id="event-location"
                    value={draft.location}
                    onChange={(location) => patch({ location })}
                    suggestions={locations.suggestions}
                    disabled={saving}
                  />
                </Field>
              )}

              <Field>
                <FieldLabel htmlFor="event-description">Description</FieldLabel>
                <Textarea
                  id="event-description"
                  value={draft.description}
                  onChange={(event) => patch({ description: event.target.value })}
                  disabled={saving}
                  placeholder="Description (optional)"
                />
              </Field>
            </FieldSet>
            {meeting.loading && (
              <Skeleton className="h-8 w-full" role="status" aria-label="Loading meeting options" />
            )}
            {meeting.busy && (
              <p role="status" className="type-label">
                Checking with Google…
              </p>
            )}
            {meeting.submitted && (
              <div role="status" className="flex flex-col gap-2 text-sm">
                <p>
                  {meeting.busy && !meeting.operation
                    ? 'Creating the event…'
                    : meeting.operation?.accepted
                      ? meeting.operation.input.guests.length
                        ? 'Event created. Google was asked to send invitations.'
                        : 'Event created.'
                      : 'Delivery is uncertain. Check status before retrying this unchanged meeting. Closing will keep the submitted meeting.'}
                </p>
                {meeting.operation?.accepted && meeting.operation.conference === 'pending' && (
                  <p>
                    Event created; Google Meet is still pending. Check status or open Google
                    Calendar. Do not create another event.
                  </p>
                )}
                {meeting.operation?.accepted && meeting.operation.conference === 'failure' && (
                  <p>
                    Event created, but Google Meet failed. Add a conference in Google Calendar; do
                    not recreate the event.
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    onOpenExternal(
                      meeting.operation?.htmlLink ?? 'https://calendar.google.com/calendar/',
                    )
                  }
                >
                  Open in Google Calendar
                </Button>
                {meeting.operation?.conferenceUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onOpenExternal(meeting.operation?.conferenceUrl ?? '')}
                  >
                    Join the call
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void meeting.check()}
                >
                  Check status
                </Button>
              </div>
            )}
          </div>
        </ScrollArea>
      </div>

      {/* Actions */}
      <div className="bg-muted flex shrink-0 items-center gap-2 border-t px-5 py-3">
        {mode === 'edit' && (
          <DeleteEventButton onDelete={onDelete} disabled={saving} className="me-auto" />
        )}
        <Button
          type="button"
          variant="outline"
          className={cn(mode === 'create' && 'ms-auto')}
          onClick={onClose}
          disabled={saving}
        >
          {meeting.submitted ? 'Close' : 'Cancel'}
        </Button>
        {meeting.operation?.accepted ? (
          <Button
            type="button"
            disabled={disabled}
            onClick={() =>
              void meeting.finish(() => {
                onRecoveryFinished?.()
                onClose()
              })
            }
          >
            Done
          </Button>
        ) : mode === 'create' && meeting.failed && !meeting.submitted ? (
          // The options could not be read, so nothing can be created yet:
          // the action reads them again, and the toast said why.
          <Button type="button" disabled={meeting.loading} onClick={() => void meeting.load()}>
            Retry
          </Button>
        ) : (
          <Button
            type="button"
            onClick={onSave}
            disabled={
              disabled ||
              (mode === 'create' && identity === null) ||
              (mode === 'create' && !meeting.resolved && !meeting.submitted)
            }
          >
            {saving || meeting.busy
              ? 'Saving…'
              : mode === 'edit'
                ? 'Save'
                : meeting.submitted
                  ? 'Retry same meeting'
                  : invites
                    ? 'Create and send invitations'
                    : 'Add event'}
          </Button>
        )}
      </div>
    </>
  )
}

/** The Delete button, which asks before it deletes. */
function DeleteEventButton({
  onDelete,
  className,
  disabled,
}: {
  onDelete: () => Promise<void>
  className?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className={className}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Trash2Icon className="size-4" aria-hidden="true" />
        Delete
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete event?"
        description="It moves to the bin in Google Calendar, where it can be restored."
        confirmLabel="Delete"
        destructive
        onConfirm={onDelete}
      />
    </>
  )
}
