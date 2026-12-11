import { AudioLines } from 'lucide-react'
import type { PathClaim } from '@/plugin-api'
import { MEETING_SUFFIX, TRANSCRIPT_FILE } from '../shared/meeting'
import { meetingCap } from './meeting-cap'
import { MEETINGS_SURFACE } from './state'

const ENTRY = TRANSCRIPT_FILE

export function meetingName(path: string): string {
  const name = path.split('/').at(-1) ?? path
  return name.endsWith(MEETING_SUFFIX) ? name.slice(0, -MEETING_SUFFIX.length) : name
}

export const MEETING_CLAIM: PathClaim = {
  match: (path) => path.endsWith(MEETING_SUFFIX),
  folder: { surface: MEETINGS_SURFACE, entry: ENTRY },
  decorate: { icon: AudioLines, name: meetingName, suffix: () => MEETING_SUFFIX },
  create: {
    id: 'meeting',
    label: 'New meeting',
    placeholder: 'Meeting title',
    run: ({ remote, parent, name }) =>
      meetingCap.prepare(remote, { folder: parent, title: name }).then(
        ({ path }) => `${path}/${ENTRY}`,
        (e: unknown) => {
          console.warn('[transcribe]', e)
          return null
        },
      ),
  },
}
