/**
 * The meetings sidebar's sections: what is still under way (recording,
 * finishing, or failed and waiting on a retry), then the history by when
 * each meeting was. Weeks start on Monday.
 */
import type { MeetingSummary } from './meeting'

export interface MeetingGroup {
  label: 'In progress' | 'Today' | 'This week' | 'Earlier'
  meetings: MeetingSummary[]
}

export function groupMeetings(meetings: readonly MeetingSummary[], now: number): MeetingGroup[] {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const week = new Date(today)
  week.setDate(today.getDate() - ((today.getDay() + 6) % 7))
  const groups: MeetingGroup[] = [
    { label: 'In progress', meetings: [] },
    { label: 'Today', meetings: [] },
    { label: 'This week', meetings: [] },
    { label: 'Earlier', meetings: [] },
  ]
  for (const meeting of meetings) {
    const index =
      meeting.phase !== 'done'
        ? 0
        : meeting.startedAt >= today.getTime()
          ? 1
          : meeting.startedAt >= week.getTime()
            ? 2
            : 3
    groups[index]!.meetings.push(meeting)
  }
  return groups.filter((group) => group.meetings.length > 0)
}
