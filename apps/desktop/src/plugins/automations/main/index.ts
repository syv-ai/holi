import { readVaultSettings, type MainPlugin } from '../../../main/plugin-api'
import { AUTOMATIONS_INFO } from '../info'
import { automationsSeed } from './seed'
import { scheduleCapabilities, SCHEDULE_NAMESPACES } from './capabilities'
import { createScheduler, type HoliContext, type Launched, type SessionSummary } from './scheduler'
import { schedulesStore } from './store'

type Result = { ok: true } | { ok: false; message: string }

interface TurnRecord {
  at: string
  sessionId?: string
  incoming?: { base: string; end: string; at: string }
}

export const automationsMain: MainPlugin = {
  info: AUTOMATIONS_INFO,
  seed: automationsSeed,
  async activate(ctx) {
    const [{ powerMonitor }, { onAutomationPowerChange }] = await Promise.all([
      import('electron'),
      import('./electron'),
    ])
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
      store: schedulesStore(ctx.userData, ctx.log),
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
            ? ctx.call('agent.job', {
                ...args,
                provider,
                ...(allow === undefined ? {} : { allow }),
              })
            : ctx.call('agent.launch', {
                ...args,
                provider,
                ...(provider === 'claude' && allow !== undefined ? { allow } : {}),
              }))) as Launched,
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
      warn: (message) => ctx.log('warn', message),
      holi: {
        context: async (_vault, id) =>
          (await ctx.call('holis.context', { holi: id })) as HoliContext,
        launch: async (_vault, id, args) =>
          (await ctx.call('holis.run', { holi: id, ...args })) as Launched,
      },
      tell: (event) => ctx.events.emit(event),
      onPowerChange: (listener) => onAutomationPowerChange(powerMonitor, listener),
      lastTurn: async (jobId) => {
        const turns = (await ctx.call('agent.turns', {})) as TurnRecord[]
        const own = Array.isArray(turns) ? turns.filter((t) => t.sessionId === jobId) : []
        if (own[0] === undefined) return null
        const brought = new Map<string, number>()
        for (const { incoming } of [...own].reverse()) {
          if (incoming === undefined) continue
          const { base, end, at } = incoming
          const files = (await ctx.call('agent.turnFiles', { base, end })) as { path: string }[]
          for (const { path } of files) brought.set(path, Date.parse(at))
        }
        return { at: Date.parse(own[0].at), brought }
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
