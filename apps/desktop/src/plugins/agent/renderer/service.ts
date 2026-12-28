import { atom } from 'jotai'
import type { AgentServiceSource } from '@/plugin-api'
import {
  keepRunAtom,
  loadRunChangesAtom,
  reviewRunAtom,
  revertRunAtom,
  runFilesAtom,
  runsReviewedAtom,
} from './state/runs'
import { agentSessionsAtom, askTargetsAtom, defaultAgentTargetAtom } from './state/sessions'
import { sendToAgentAtom, startOnceAtom, startSessionAtom } from './state/send'
import { showSessionAtom } from './state/session-view'

export const AGENT_SERVICE: AgentServiceSource = {
  name: 'Claude',
  sessions: agentSessionsAtom,
  targets: atom((get) => ({
    sessions: get(askTargetsAtom),
    default: get(defaultAgentTargetAtom),
  })),
  ask: sendToAgentAtom,
  start: startSessionAtom,
  startOnce: startOnceAtom,
  show: showSessionAtom,
  runs: {
    files: runFilesAtom,
    reviewed: runsReviewedAtom,
    load: loadRunChangesAtom,
    review: reviewRunAtom,
    keep: keepRunAtom,
    revert: revertRunAtom,
  },
}
