/**
 * Where Radar keeps a vault's state on this machine: one file under the
 * vault's machine state (`.holi/state/radar/state.local.json`), local by its
 * name, so it never syncs. It holds mail and message text until triage has
 * read it, which is why it sits where no vault app may read.
 */
import { join } from 'node:path'
import { MACHINE_STATE_DIR } from '@holi/shared'
import { jsonFileStore, type JsonFileStore } from '../../../main/plugin-api'
import { EMPTY_STATE, type RadarState } from '../shared/signal'

const STATE_FILE = `${MACHINE_STATE_DIR}/radar/state.local.json`

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** What is on disk, or the empty state for a file missing or broken: every
 *  source sweeps again within minutes, so a lost file costs only the
 *  person's snoozes and pins. */
/** The curator's part, each field checked: a broken one starts empty. */
function curationOf(raw: unknown): RadarState['curation'] {
  if (!isRecord(raw)) return EMPTY_STATE.curation
  return {
    ...(typeof raw['at'] === 'string' ? { at: raw['at'] } : {}),
    assign: isRecord(raw['assign']) ? (raw['assign'] as Record<string, string>) : {},
    after: isRecord(raw['after']) ? (raw['after'] as Record<string, string[]>) : {},
    proposals: Array.isArray(raw['proposals'])
      ? (raw['proposals'] as RadarState['curation']['proposals'])
      : [],
    declined: Array.isArray(raw['declined']) ? (raw['declined'] as string[]) : [],
    declinedCases: Array.isArray(raw['declinedCases'])
      ? (raw['declinedCases'] as RadarState['curation']['declinedCases'])
      : [],
  }
}

function parseState(raw: unknown): RadarState {
  if (!isRecord(raw)) return EMPTY_STATE
  const list = <K extends keyof RadarState>(key: K): RadarState[K] =>
    (Array.isArray(raw[key]) ? raw[key] : EMPTY_STATE[key]) as RadarState[K]
  const pick = <K extends keyof RadarState>(key: K): RadarState[K] =>
    (isRecord(raw[key]) ? raw[key] : EMPTY_STATE[key]) as RadarState[K]
  return {
    signals: pick('signals'),
    health: pick('health'),
    cursors: pick('cursors'),
    verdicts: pick('verdicts'),
    triageTries: pick('triageTries'),
    overrides: pick('overrides'),
    nextMeeting: isRecord(raw['nextMeeting'])
      ? (raw['nextMeeting'] as unknown as RadarState['nextMeeting'])
      : null,
    ...(typeof raw['morningSent'] === 'string' ? { morningSent: raw['morningSent'] } : {}),
    attention: list('attention'),
    attentionRead: pick('attentionRead'),
    meetings: list('meetings'),
    focus: isRecord(raw['focus']) ? (raw['focus'] as unknown as RadarState['focus']) : null,
    focusLog: list('focusLog'),
    today: isRecord(raw['today']) ? (raw['today'] as unknown as RadarState['today']) : null,
    closed: list('closed'),
    curation: curationOf(raw['curation']),
    placed: pick('placed'),
    linked: pick('linked'),
    dashLinks: pick('dashLinks'),
    casePrints: pick('casePrints'),
    progress: pick('progress'),
    progressRead: pick('progressRead'),
    closeNotes: list('closeNotes'),
    corrections: pick('corrections'),
    asks: list('asks'),
    actions: list('actions'),
    workflows: pick('workflows'),
    ...(typeof raw['keptAt'] === 'string' ? { keptAt: raw['keptAt'] } : {}),
  }
}

export function radarStore(root: string): JsonFileStore<RadarState> {
  return jsonFileStore(join(root, STATE_FILE), parseState, { cache: true })
}
