/**
 * Transcribe's renderer side: the Meetings tab (live captions, the topics
 * and minutes, the tasks sent from them), its app in the sidebar, a meeting as a
 * folder the vault's tree opens and its New menu makes (`meeting-claim.ts`),
 * Start and Stop meeting in the command menu, a top-bar item while a
 * meeting records, and the meetings kept in step with main while the vault
 * is open.
 */
import { atom } from 'jotai'
import { AudioLines } from 'lucide-react'
import type { RendererPlugin } from '@/plugin-api'
import { TRANSCRIBE_INFO } from '../info'
import { meetingMenuEntriesAtom, runMeetingMenuEntryAtom } from './commands'
import { MEETING_CLAIM, meetingName } from './meeting-claim'
import { MeetingsSurface } from './meetings-surface'
import { RecordingStatusItem } from './recording-status-item'
import { recordingAtom } from './recorder'
import { discardRecordingAtom, recorderAtom, stopRecordingAtom } from './recorder'
import { MEETINGS_APP, MEETINGS_SURFACE, meetingsVault, transcribeEvents } from './state'

export const transcribeRenderer: RendererPlugin = {
  info: TRANSCRIBE_INFO,
  events: transcribeEvents,
  backgroundEvents: {
    // Main is going (Holi quits, or the plugin is turned off): the recording
    // hands over its last audio before main's capabilities do.
    'stop-recording': ({ remote }, store) => {
      if (store.get(recorderAtom).remote === remote) void store.set(stopRecordingAtom)
    },
    // Its folder was deleted from its owning vault: discard this recording.
    'meeting-removed': ({ remote, payload }, store) => {
      const id = (payload as { meetingId?: unknown } | null)?.meetingId
      if (store.get(recorderAtom).remote === remote && typeof id === 'string') {
        void store.set(discardRecordingAtom, id)
      }
    },
  },
  claims: [MEETING_CLAIM],
  surfaces: [
    {
      kind: MEETINGS_SURFACE,
      // The shell names a tab opened without an id with `label('')`.
      label: (id) => (id === undefined || id === '' ? 'Meetings' : meetingName(id)),
      icon: AudioLines,
      render: MeetingsSurface,
      keepMounted: true,
    },
  ],
  // In the sidebar's apps, after Mail and Calendar.
  sidebarApps: [
    {
      id: MEETINGS_APP,
      label: 'Meetings',
      icon: AudioLines,
      order: 30,
      render: MeetingsSurface,
      keepMounted: true,
      sidebar: 'own',
    },
  ],
  commandMenu: { entries: meetingMenuEntriesAtom, run: runMeetingMenuEntryAtom },
  titleBarItem: { visible: recordingAtom, Component: RecordingStatusItem },
  leaveGuard: atom((get) => (get(recordingAtom) ? 'A meeting is recording.' : null)),
  vault: meetingsVault,
}
