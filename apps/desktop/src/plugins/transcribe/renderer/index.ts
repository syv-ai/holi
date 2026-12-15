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
    'stop-recording': ({ remote }, store) => {
      if (store.get(recorderAtom).remote === remote) void store.set(stopRecordingAtom)
    },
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
      label: (id) => (id === undefined || id === '' ? 'Meetings' : meetingName(id)),
      icon: AudioLines,
      render: MeetingsSurface,
      keepMounted: true,
    },
  ],
  sidebarApps: [
    {
      id: MEETINGS_APP,
      label: 'Meetings',
      icon: AudioLines,
      order: 30,
      render: MeetingsSurface,
      keepMounted: true,
      sidebar: 'own',
      shortcut: '⇧⌘Y',
    },
  ],
  commandMenu: { entries: meetingMenuEntriesAtom, run: runMeetingMenuEntryAtom },
  titleBarItem: { visible: recordingAtom, Component: RecordingStatusItem },
  leaveGuard: atom((get) => (get(recordingAtom) ? 'A meeting is recording.' : null)),
  vault: meetingsVault,
}
