/**
 * The agent service this plugin provides (`AgentServiceSource`): what every
 * "Ask" outside the plugin goes through, bound to the store by core's
 * `useAgentService()`; and, for a plugin whose runs are agent sessions (a
 * Holi's), showing one and what it changed.
 */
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
import {
  beginSessionAtom,
  messageSessionAtom,
  sendToAgentAtom,
  startSessionAtom,
  stopSessionAtom,
} from './state/send'
import { SessionWindow } from './session-window'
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
  show: showSessionAtom,
  begin: beginSessionAtom,
  message: messageSessionAtom,
  stop: atom(null, (_get, set, args: { session: string }) => set(stopSessionAtom, args.session)),
  Window: SessionWindow,
  runs: {
    files: runFilesAtom,
    reviewed: runsReviewedAtom,
    load: loadRunChangesAtom,
    review: reviewRunAtom,
    keep: keepRunAtom,
    revert: revertRunAtom,
  },
}
