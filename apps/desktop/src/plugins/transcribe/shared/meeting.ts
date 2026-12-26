import type { AgentProviderId } from '@holi/shared'

export interface Segment {
  i: number
  speaker: string
  start: number
  end: number
  text: string
  chunk: number
  edited?: boolean
}

export interface GlossaryEntry {
  term: string
  heardAs: string[]
}

export function speakerName(speaker: string): string {
  return speaker === 'Me' ? 'Mic audio' : speaker === 'Them' ? 'System audio' : speaker
}

export interface MeetingProfile {
  id: string
  name: string
  platform: string
  repoPath?: string
  focus: string
  ignore: string
  glossary: GlossaryEntry[]
  instructions: string
  language: 'da' | 'en' | 'auto'
  scribeModel?: string
  buildModel?: string
  mcpConfig?: string
  shareMinutes: boolean
  keepAudio: boolean
  asrModel?: string
  roomDiarize?: boolean
}

export type CardKind = 'feature' | 'action'
export type CardStatus = 'suggested' | 'accepted' | 'building' | 'dismissed'

export interface Quote {
  i: number
  speaker: string
  start: number
  text: string
}

export const MEETING_SUFFIX = '.meeting'

export const lineAt = (segments: readonly Segment[], i: number): Segment | undefined => segments[i]

export const TRANSCRIPT_FILE = 'transcript.local.md'

export const MINUTES_FILES = { local: 'minutes.local.md', shared: 'minutes.md' } as const

export const MAX_PROMPT = 2000

export const MAX_CONTEXT = 2000

export interface SpeechService {
  url: string | null
  model: string | null
}

export type SendTarget = { kind: 'agent' } | { kind: 'holi'; id: string }

export interface CardRange {
  start: number
  end: number
  lines: number
}

export interface Card {
  id: string
  kind: CardKind
  title: string
  why: string
  segments: number[]
  acceptance: string[]
  openQuestions: string[]
  owner?: string
  origin?: 'person'
  range?: CardRange
  from?: { topicId: string; suggestionId?: string }
  quotes: Quote[]
  status: CardStatus
  taskPath?: string
  buildSessionId?: string
  target?: SendTarget
  createdAt: number
  updatedAt: number
}

export interface Suggestion {
  id: string
  kind: CardKind
  title: string
  why: string
  segments: number[]
}

export type TopicField = 'title' | 'summary' | 'keywords' | 'decisions' | 'questions'

export interface Topic {
  id: string
  title: string
  summary: string[]
  keywords: string[]
  lines: number[]
  start: number
  end: number
  open: boolean
  decisions: string[]
  questions: string[]
  suggestions: Suggestion[]
  people?: string[]
  editedAt?: number
  edited?: TopicField[]
  stale?: boolean
  joinedTo?: string
}

export type ChunkState = 'queued' | 'uploading' | 'done' | 'failed'

export interface ChunkInfo {
  n: number
  start: number
  duration: number
  state: ChunkState
  tries: number
  latencyMs?: number
  error?: string
  reason?: MeetingBlock | 'lost'
}

export type MeetingPhase = 'recording' | 'finishing' | 'done' | 'failed'
export type MeetingBlock = 'no-key' | 'bad-key' | 'no-service'
export type ScribeState = 'off' | 'starting' | 'working' | 'idle' | 'needs-you' | 'gone'

export interface MeetingState {
  id: string
  title: string
  profileId: string
  startedAt: number
  endedAt?: number
  phase: MeetingPhase
  segments: Segment[]
  minutes: string
  minutesAt?: number
  cards: Card[]
  topics: Topic[]
  scribeSessionId?: string
  scribeState: ScribeState
  scribeCursor: number
  chunks: ChunkInfo[]
  blocked?: MeetingBlock
  scribeUnreachable?: boolean
  scribeUnsupported?: AgentProviderId
  scribeRefused?: string
  folder: string
  minutesPath?: string
}

export interface MeetingSummary {
  id: string
  title: string
  startedAt: number
  phase: MeetingPhase
  cards: number
  folder: string
  away?: true
}

export interface CapturedChunk {
  n: number
  start: number
  duration: number
  wav: ArrayBuffer
}

export interface CaptureOptions {
  microphone: boolean
  system: boolean
  onChunk: (chunk: CapturedChunk) => void
  onLevel?: (level: number) => void
}

export interface Capture {
  stop: () => Promise<void>
  sources: { microphone: boolean; system: boolean }
  problems: readonly string[]
}
