import { agentRun } from '@holi/shared'
import { join } from 'node:path'
import { jsonFileStore, readVaultSettings, type MainPlugin } from '../../../main/plugin-api'
import { AUTOMATIONS_INFO } from '../info'
import { automationsSeed } from './seed'
import { scheduleCapabilities, SCHEDULE_NAMESPACES } from './capabilities'
import {
  createScheduler,
  parseSchedulesFile,
  type HoliContext,
  type SessionSummary,
} from './scheduler'

type Result = { ok: true } | { ok: false; message: string }

export const automationsMain: MainPlugin = {
  info: AUTOMATIONS_INFO,
  seed: automationsSeed,
  async activate(ctx) {
    let draining = false
    let beginDrain!: () => void
    const drainStarted = new Promise<void>((resolve) => {
      beginDrain = resolve
    })
    let live: SessionSummary[] = []
    let receivedSessions = false
    ctx.hear('agent', 'sessions', (list) => {
      if (!Array.isArray(list)) return
      receivedSessions = true
      live = list as SessionSummary[]
      scheduler.sessionsChanged(live)
    })
    const scheduler = createScheduler({
      activationSignal: ctx.activationSignal,
      store: jsonFileStore(join(ctx.userData, 'schedules.json'), parseSchedulesFile),
      provider: async (root) => (await readVaultSettings(root)).agentProvider,
      googleAccounts: async () => {
        const result = (await ctx.call('google.allAccounts', {})) as {
          accounts: Array<{ sub: string }>
        } | null
        return result && Array.isArray(result.accounts)
          ? new Set(result.accounts.map((account) => account.sub))
          : null
      },
      sessions: {
        launch: async ({ provider, allow, ...args }) =>
          (await (provider === 'codex'
            ? ctx.call(
                'agent.job',
                agentRun({
                  ...args,
                  unattended: true,
                  provider,
                  ...(allow === undefined ? {} : { allow }),
                }),
              )
            : ctx.call(
                'agent.launch',
                agentRun({
                  ...args,
                  unattended: true,
                  provider,
                  ...(provider === 'claude' && allow !== undefined ? { allow } : {}),
                }),
              ))) as { ok: true; sessionId: string } | { ok: false; message: string },
        sessions: () => live,
        stop: async (id) => {
          if (ctx.activationSignal.aborted && !draining) await drainStarted
          return (await ctx.call('agent.stop', { id })) as Result
        },
        watched: async (id) => (await ctx.call('agent.watched', { id })) === true,
        onTurnEnd: (listener) =>
          ctx.hear('agent', 'turn-end', (p) => {
            const end = p as { id?: unknown; pending?: unknown }
            if (typeof end?.id !== 'string') return
            listener(end.id, typeof end.pending === 'number' ? end.pending : null)
          }),
      },
      emit: ctx.emit,
      holi: async (_vault, id) => (await ctx.call('holis.context', { holi: id })) as HoliContext,
      tell: (event) => ctx.events.emit(event),
      lastTurnAt: async (jobId) => {
        const turns = (await ctx.call('agent.turns', {})) as { at: string; sessionId?: string }[]
        const turn = Array.isArray(turns) ? turns.find((t) => t.sessionId === jobId) : undefined
        return turn === undefined ? null : Date.parse(turn.at)
      },
    })
    ctx.register(SCHEDULE_NAMESPACES, scheduleCapabilities({ scheduler }))
    const unevents = ctx.events.on((event) => scheduler.hear(event))
    const unscan = ctx.onSnapshot((snapshot) => scheduler.snapshot(snapshot))
    const initialSessions = ctx
      .call('agent.sessions', {})
      .then((list) => {
        if (!ctx.activationSignal.aborted && Array.isArray(list) && !receivedSessions)
          live = list as SessionSummary[]
      })
      .catch(() => {})
    scheduler.attach({ remote: ctx.remote, root: ctx.root })
    return async () => {
      draining = true
      beginDrain()
      unevents()
      unscan()
      const [result] = await Promise.allSettled([scheduler.dispose(), initialSessions])
      if (result.status === 'rejected') throw result.reason
    }
  },
}
