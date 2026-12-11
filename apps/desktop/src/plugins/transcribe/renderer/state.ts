import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import {
  activeRemoteAtom,
  openTabAtom,
  type PluginEventHandler,
  type PluginStore,
} from '@/plugin-api'
import type { SpeechKeyStatus } from '../main/speech-key'
import type {
  Card,
  MeetingProfile,
  MeetingState,
  MeetingSummary,
  Segment,
  SendTarget,
  Topic,
} from '../shared/meeting'
import { meetingCap } from './meeting-cap'

export const MEETINGS_SURFACE = 'meetings'

export const MEETINGS_APP = 'meetings'

export const openMeetingsAtom = atom(null, (_get, set): void => {
  set(openTabAtom, { kind: 'app', id: MEETINGS_APP })
})

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export const meetingsAtom = atom<readonly MeetingSummary[] | null>(null)
export const meetingsErrorAtom = atom<string | null>(null)

export const meetingStatesAtom = atom<Readonly<Record<string, MeetingState>>>({})

export const shownMeetingIdAtom = atom<string | null>(null)

export const profilesAtom = atom<readonly MeetingProfile[] | null>(null)

export const speechKeyAtom = atom<SpeechKeyStatus | null>(null)

/** Which audio the next Record takes, as the header's toggles and the
 *  sidebar's Record both read it. */
export const recordSourcesAtom = atom<readonly ('microphone' | 'system')[]>([
  'microphone',
  'system',
])

/** The next meeting's title, as the header's field and the sidebar's
 *  Record both read it; cleared once a meeting stops. */
export const recordTitleAtom = atom('')

const pickedProfileAtom = atom<string | null>(null)

export const selectedProfileIdAtom = atom(
  (get): string | null => {
    const list = get(profilesAtom) ?? []
    const picked = get(pickedProfileAtom)
    return list.some((p) => p.id === picked) ? picked : (list[0]?.id ?? null)
  },
  (_get, set, id: string) => set(pickedProfileAtom, id),
)

export const highlightAtom = atom<{ meetingId: string; i: number; n: number } | null>(null)
let clicks = 0
export const highlightSegmentAtom = atom(null, (_get, set, meetingId: string, i: number) =>
  set(highlightAtom, { meetingId, i, n: ++clicks }),
)

export const showTranscriptAtom = atomWithStorage<boolean>(
  'holi.meetings.show-transcript',
  false,
  undefined,
  { getOnInit: true },
)

export const minutesAskedAtom = atom<
  Readonly<Record<string, { at: number; minutesAt: number | undefined }>>
>({})

export const openTaskAtom = atom<{ meetingId: string; cardId: string } | null>(null)

export const sendPanelAtom = atom<{
  meetingId: string
  topicId: string
  suggestionId?: string
} | null>(null)

export const sendTargetAtom = atom<SendTarget>({ kind: 'agent' })

export const loadMeetingsAtom = atom(null, async (get, set): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  set(meetingsErrorAtom, null)
  try {
    set(meetingsAtom, await meetingCap.list(remote))
  } catch (e) {
    set(meetingsErrorAtom, message(e))
  }
})

const loadProfilesAtom = atom(null, async (get, set): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  try {
    set(profilesAtom, await meetingCap['profiles.list'](remote))
  } catch {
    set(profilesAtom, [])
  }
})

export const loadSpeechKeyAtom = atom(null, async (get, set): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  try {
    set(speechKeyAtom, await meetingCap['key.status'](remote))
  } catch {}
})

export const loadMeetingAtom = atom(null, async (get, set, meetingId: string): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const state = await meetingCap.get(remote, { meetingId })
  set(meetingStatesAtom, (all) => ({ ...all, [meetingId]: state }))
})

export const putCardAtom = atom(null, (_get, set, meetingId: string, card: Card) =>
  set(meetingStatesAtom, (all) => {
    const m = all[meetingId]
    if (m === undefined) return all
    const cards = m.cards.some((c) => c.id === card.id)
      ? m.cards.map((c) => (c.id === card.id ? card : c))
      : [...m.cards, card]
    return { ...all, [meetingId]: { ...m, cards } }
  }),
)

export const putSegmentAtom = atom(null, (_get, set, meetingId: string, segment: Segment) =>
  set(meetingStatesAtom, (all) => {
    const m = all[meetingId]
    if (m === undefined) return all
    return {
      ...all,
      [meetingId]: { ...m, segments: m.segments.map((s) => (s.i === segment.i ? segment : s)) },
    }
  }),
)

export const putTopicsAtom = atom(null, (_get, set, meetingId: string, topics: Topic[]) =>
  set(meetingStatesAtom, (all) => {
    const m = all[meetingId]
    if (m === undefined) return all
    return { ...all, [meetingId]: { ...m, topics } }
  }),
)

export const putTopicAtom = atom(null, (_get, set, meetingId: string, topic: Topic) =>
  set(meetingStatesAtom, (all) => {
    const m = all[meetingId]
    if (m === undefined) return all
    return {
      ...all,
      [meetingId]: { ...m, topics: m.topics.map((t) => (t.id === topic.id ? topic : t)) },
    }
  }),
)

export const markStoppedAtom = atom(null, (_get, set, meetingId: string) =>
  set(meetingStatesAtom, (all) => {
    const m = all[meetingId]
    if (m?.phase !== 'recording') return all
    return { ...all, [meetingId]: { ...m, phase: 'finishing', endedAt: Date.now() } }
  }),
)

export const transcribeEvents: Readonly<Record<string, PluginEventHandler>> = {
  meeting: ({ remote, payload }, store) => {
    const m = payload as MeetingState
    if (remote !== store.get(activeRemoteAtom) || typeof m?.id !== 'string') return
    store.set(meetingStatesAtom, (all) => ({ ...all, [m.id]: m }))
  },
  meetings: ({ remote, payload }, store) => {
    if (remote === store.get(activeRemoteAtom) && Array.isArray(payload)) {
      store.set(meetingsAtom, payload as MeetingSummary[])
    }
  },
}

export function meetingsVault(_remote: string, store: PluginStore): () => void {
  void store.set(loadMeetingsAtom)
  void store.set(loadProfilesAtom)
  void store.set(loadSpeechKeyAtom)
  return () => {
    store.set(speechKeyAtom, null)
    store.set(meetingsAtom, null)
    store.set(meetingStatesAtom, {})
    store.set(profilesAtom, null)
    store.set(shownMeetingIdAtom, null)
    store.set(openTaskAtom, null)
    store.set(minutesAskedAtom, {})
    store.set(sendPanelAtom, null)
    store.set(sendTargetAtom, { kind: 'agent' })
  }
}
