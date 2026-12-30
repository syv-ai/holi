import { readDefaultAgent, type EndedRuns, type MainPlugin } from '../../../main/plugin-api'
import { AUTOMATIONS_INFO } from '../info'
import { automationsSeed } from './seed'
import { scheduleCapabilities, SCHEDULE_NAMESPACES } from './capabilities'
import { approvalSigner } from '../../../main/plugin-api'
import { createScheduler, type HoliContext, type Launched, type SessionSummary } from './scheduler'
import { schedulesStore } from './store'
import { readLastTurn } from './last-turn'

type Result = { ok: true } | { ok: false; message: string }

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
      signApproval: approvalSigner(ctx.userData, ctx.credentials, 'automations'),
      activationSignal: ctx.activationSignal,
      store: schedulesStore(ctx.userData, ctx.log),
      provider: readDefaultAgent,
      googleServices: async () => {
        const [mail, calendar] = await Promise.all([
          ctx.mailProviders(true),
          ctx.calendarProviders(true),
        ])
        return {
          mail: new Map(
            mail
              .filter(
                (service) =>
                  service.provider === 'google' &&
                  service.operations.includes('threads') &&
                  service.operations.includes('historyCheckpoint') &&
                  service.operations.includes('historyChanges') &&
                  service.bindingId !== undefined,
              )
              .map((service) => [service.account, service.bindingId!] as const),
          ),
          calendar: new Map(
            calendar
              .filter(
                (service) =>
                  service.provider === 'google' &&
                  service.operations.includes('calendars') &&
                  service.operations.includes('events') &&
                  service.bindingId !== undefined,
              )
              .map((service) => [service.account, service.bindingId!] as const),
          ),
        }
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
        runStatus: async (id) =>
          (await ctx.call('agent.runStatus', {
            id,
          })) as import('../../../main/plugin-api').AgentRunStatus,
        stopRuns: async (ids) => (await ctx.call('agent.stopRuns', { ids })) as EndedRuns,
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
      emit: (remote, name, payload) => {
        ctx.emit(remote, name, payload)
        ctx.events.emit({ type: 'schedules-changed' })
      },
      workLog: async (root, _at, line) => {
        if (root === ctx.root) await ctx.call('agent.log', { line })
      },
      note: (message) => ctx.log('info', message),
      warn: (message) => ctx.log('warn', message),
      holi: {
        context: async (_vault, id) =>
          (await ctx.call('holis.context', { holi: id })) as HoliContext,
        launch: async (_vault, id, args) =>
          (await ctx.call('holis.run', { holi: id, ...args })) as Launched,
      },
      tell: (event) => ctx.events.emit(event),
      onPowerChange: (listener) => onAutomationPowerChange(powerMonitor, listener),
      idleTick: () => {
        try {
          if (powerMonitor.getSystemIdleTime() >= 10 * 60) ctx.events.emit({ type: 'idle' })
        } catch {}
      },
      lastTurn: (jobId) => readLastTurn((name, params) => ctx.call(name, params), jobId),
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
