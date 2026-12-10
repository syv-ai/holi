/**
 * The Meetings app, one of the sidebar's: the recording controls on top,
 * then the meeting being shown (live while it records, its review after).
 * The list of meetings is in the shell's sidebar (`meetings-sidebar.tsx`),
 * or, where the shell lends it none, in the view while no meeting is shown. Recording lives outside this view (`recorder.ts`), so
 * leaving the tab keeps it going.
 *
 * A meeting opened from the vault's tree is a tab of its own, its folder the
 * tab's id (`meeting-claim.ts`): that meeting alone, with Record while it is
 * not recorded yet and Stop while it records.
 */
import { useAtomValue } from 'jotai'
import { AudioLines } from 'lucide-react'
import { SidebarPortal, useSidebarHosted, useSidebarShown } from '@/plugin-api'
import { DisplayedContext } from './displayed'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/composites/empty-state'
import { meetingName } from './meeting-claim'
import { MeetingHeader } from './meeting-header'
import { MeetingScreen } from './meeting-screen'
import { MeetingsSidebarBody, MeetingsSidebarHeader } from './meetings-sidebar'
import { PastMeetings } from './past-meetings'
import { selectedRecorderAtom } from './recorder'
import { MEETINGS_APP, meetingsAtom, shownMeetingIdAtom } from './state'

export function MeetingsSurface({
  id,
  visible = true,
}: {
  id?: string
  visible?: boolean
}): React.JSX.Element {
  const shown = useAtomValue(shownMeetingIdAtom)
  const hosted = useSidebarHosted()
  const sidebarShown = useSidebarShown()
  // The shell gives a tab opened without an id `id=''` (`tab-view.tsx`): that
  // is the list, not a meeting folder at ''.
  if (id !== undefined && id !== '') {
    return (
      <DisplayedContext.Provider value={visible}>
        <MeetingFolder path={id} visible={visible} />
      </DisplayedContext.Provider>
    )
  }
  // The app's own tab (no id) lists the meetings in the shell's sidebar; a
  // list opened as a surface tab (`id=''`) keeps its list in the view.
  if (hosted && id === undefined) {
    return (
      <DisplayedContext.Provider value={visible}>
        <SidebarPortal app={MEETINGS_APP} header={<MeetingsSidebarHeader visible={visible} />}>
          <div inert={!visible} className="flex min-h-0 flex-1 flex-col">
            <MeetingHeader visible={visible} layout="stack" />
            <MeetingsSidebarBody />
          </div>
        </SidebarPortal>
        <div inert={!visible} className="flex h-full min-h-0 flex-col">
          {/* One Record: the sidebar's, while it is open; folded, the view
              keeps the whole setup so recording stays in reach. */}
          {sidebarShown ? null : <MeetingHeader visible={visible} />}
          {shown === null ? (
            <div className="mx-auto w-full max-w-2xl px-4 py-6">
              <EmptyState
                icon={AudioLines}
                title="Pick a meeting, or record one"
                description="Your meetings are in the sidebar. Record there starts a new one with the title, profile and audio you set."
              />
            </div>
          ) : (
            <MeetingScreen key={shown} meetingId={shown} />
          )}
        </div>
      </DisplayedContext.Provider>
    )
  }
  return (
    <div inert={!visible} className="flex h-full min-h-0 flex-col">
      <DisplayedContext.Provider value={visible}>
        <MeetingHeader visible={visible} back />
        {shown === null ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <div className="mx-auto max-w-2xl">
              <PastMeetings />
            </div>
          </div>
        ) : (
          <MeetingScreen key={shown} meetingId={shown} />
        )}
      </DisplayedContext.Provider>
    </div>
  )
}

/** The meeting whose folder is `path`: its setup until it records, then the
 *  meeting itself. */
function MeetingFolder({ path, visible }: { path: string; visible: boolean }): React.JSX.Element {
  const list = useAtomValue(meetingsAtom)
  const rec = useAtomValue(selectedRecorderAtom)
  // A meeting that moved away or was deleted is not this folder's, whatever
  // path its record last had (main follows folders by the id in them).
  const meeting = list?.find((m) => m.folder === path && m.away !== true)
  if (list === null) {
    return (
      <div role="status" aria-label="Loading the meeting" className="flex flex-col gap-2 p-4">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  const recordingHere = meeting !== undefined && rec.meetingId === meeting.id
  return (
    <div inert={!visible} className="flex h-full min-h-0 flex-col">
      {(meeting === undefined || recordingHere) && (
        <MeetingHeader
          visible={visible}
          path={path}
          {...(meeting === undefined ? {} : { meetingId: meeting.id })}
        />
      )}
      {meeting === undefined ? (
        <div className="mx-auto w-full max-w-2xl px-4 py-6">
          <EmptyState
            title={`${meetingName(path)} is not recorded yet`}
            description="Press Record when the meeting starts. Its transcript, topics and minutes are kept in this folder."
          />
        </div>
      ) : (
        <MeetingScreen key={meeting.id} meetingId={meeting.id} />
      )}
    </div>
  )
}
