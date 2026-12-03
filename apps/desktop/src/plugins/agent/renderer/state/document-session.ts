import { atom } from 'jotai'
import type { AskResult } from '@/plugin-api'
import {
  activeRemoteAtom,
  agentProviderSettingAtom,
  captureDocumentSessionAtom,
  openDocumentSessionAtom,
  confirmDocumentSessionCleanupAtom,
} from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { focusSessionTerminal } from '../lib/session-terminals'
import { agentGeometryAtom } from './sessions'
import { providersAtom } from './providers'
import { viewTerminalsAtom } from './agents-view'

export const cleanupDocumentSessionAtom = atom(
  null,
  async (_get, set, args: { remote: string; id: string }): Promise<AskResult> => {
    const result = await agentCap.stop(args.remote, { id: args.id })
    if (result.ok) set(confirmDocumentSessionCleanupAtom, args)
    return result
  },
)

const pendingAtom = atom<ReadonlyMap<string, Promise<AskResult>>>(new Map())

export const documentSessionAvailableAtom = atom((get) => {
  const provider = get(agentProviderSettingAtom)
  const providers = get(providersAtom)
  return (
    get(activeRemoteAtom) !== null &&
    providers.kind === 'ready' &&
    providers.providers.some(
      (item) => item.id === provider && item.installed && item.documentContext,
    )
  )
})

export const startDocumentSessionAtom = atom(
  null,
  async (get, set, args: { path: string }): Promise<AskResult> => {
    const { path } = args
    const target = get(captureDocumentSessionAtom)(path)
    if (!target) return { ok: false, message: 'This document is no longer open.' }
    const key = JSON.stringify([target.remote, path])
    const pending = get(pendingAtom)
    const existing = pending.get(key)
    if (existing) return existing
    const operation = (async (): Promise<AskResult> => {
      const provider = get(agentProviderSettingAtom)
      const providers = get(providersAtom)
      if (
        providers.kind !== 'ready' ||
        !providers.providers.some(
          (item) => item.id === provider && item.installed && item.documentContext,
        )
      )
        return { ok: false, message: 'The default agent does not support document context.' }
      const result = await agentCap.start(target.remote, {
        provider,
        documentPath: target.path,
        ...get(agentGeometryAtom),
      })
      if (!result.ok) return result
      const placed = set(openDocumentSessionAtom, target, {
        kind: 'session',
        owner: 'agent',
        id: `session:${result.sessionId}`,
      })
      if (!placed) {
        try {
          const stopped = await agentCap.stop(target.remote, { id: result.sessionId })
          if (!stopped.ok) {
            return {
              ok: false,
              message: `The document changed and the new session could not be stopped: ${stopped.message}`,
              cleanupUnconfirmed: true,
              sessionId: result.sessionId,
            }
          }
        } catch (error) {
          return {
            ok: false,
            message: `The document changed and stopping the new session could not be confirmed: ${error instanceof Error ? error.message : String(error)}`,
            cleanupUnconfirmed: true,
            sessionId: result.sessionId,
          }
        }
        return { ok: false, message: 'The document changed before the session could be placed.' }
      }
      set(viewTerminalsAtom, (terminals) => ({
        ...terminals,
        [result.sessionId]: result.terminalId,
      }))
      focusSessionTerminal(result.terminalId)
      return { ok: true }
    })()
    set(pendingAtom, new Map(pending).set(key, operation))
    try {
      return await operation
    } finally {
      if (get(pendingAtom).get(key) === operation) {
        const next = new Map(get(pendingAtom))
        next.delete(key)
        set(pendingAtom, next)
      }
    }
  },
)
