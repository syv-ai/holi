import type { MeetingState, Topic } from '../shared/meeting'

export const topicName = (t: Topic): string =>
  t.title.trim() !== '' ? t.title.trim() : t.open ? 'Now' : 'Untitled'

export interface TopicIndex {
  startsAt: ReadonlyMap<number, Topic>
  canSplit: (i: number) => boolean
}

export function topicIndex(meeting: MeetingState): TopicIndex {
  const startsAt = new Map<number, Topic>()
  const inside = new Set<number>()
  for (const t of meeting.topics) {
    const [first, ...rest] = t.lines
    if (first !== undefined) startsAt.set(first, t)
    for (const i of rest) inside.add(i)
  }
  return { startsAt, canSplit: (i) => inside.has(i) }
}
