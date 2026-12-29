import { join } from 'node:path'
import {
  filesDiffer,
  HOLIS_DIR,
  type AgentProviderId,
  type VaultRun,
  type VaultSnapshot,
} from '@holi/shared'
import { readDefaultAgent, type EndedRuns, type MainPlugin } from '../../../main/plugin-api'
import { HOLIS_INFO } from '../info'
import { holisSeed } from './seed'
import { holiCapabilities, HOLI_NAMESPACES } from './capabilities'
import { approvalSigner } from '../../../main/plugin-api'
import { createHolis, type Launched, type NeedsYou } from './holis'
import { holisStore } from './store'
import { createDreams } from './dreams'

export const holisMain: MainPlugin = {
  info: HOLIS_INFO,
  seed: holisSeed,
  async activate(ctx) {
    let lastScan: VaultSnapshot | null = null
    let draining = false
    let beginDrain!: () => void
    const drainStarted = new Promise<void>((resolve) => {
      beginDrain = resolve
    })
    const notify = (n: NeedsYou, lease: () => boolean): void => {
      if (ctx.activationSignal.aborted || !lease()) return
      ctx.notify({
        title: `${n.name} needs you`,
        body: n.text,
        navigate: { name: 'holi-open', payload: { holi: n.id } },
      })
    }
    const vaultRun = async (provider: AgentProviderId): Promise<VaultRun | null> =>
      (await ctx.call('agent.vaultRun', { provider })) as VaultRun | null
    const piHabits = new Map<string, string>()
    const holis = createHolis({
      piHabitStarted: (path, job) => {
        piHabits.set(job, path)
      },
      signApproval: approvalSigner(ctx.userData, ctx.credentials, 'holis'),
      store: holisStore(ctx.userData, ctx.log),
      provider: readDefaultAgent,
      vaultRun,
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
      stopRuns: async (jobs, holi) => {
        await ctx.call('schedules.runsStopping', { jobs }).catch(() => {})
        let stopped: string[] = []
        try {
          const ended = (await ctx.call('agent.stopRuns', { ids: jobs })) as EndedRuns
          stopped = ended.stopped
          return ended
        } finally {
          await ctx.call('schedules.runsStopped', { jobs, stopped, holi }).catch(() => {})
        }
      },
      note: (message) => ctx.log('info', message),
      emit: ctx.emit,
      needsYou: notify,
      presentationLease: ctx.presentationLease,
      lastResult: async (session) =>
        (await ctx.call('agent.reply', { session, firstTurn: true })) as {
          output: string | null
          outcome?: 'completed' | 'failed'
          error?: string
        },
      log: (message) => ctx.log('warn', message),
      cleanupLaunch: async (_vault, sessionId) => {
        if (ctx.activationSignal.aborted && !draining) await drainStarted
        const result = (await ctx.call('agent.stop', { id: sessionId })) as
          { ok: true } | { ok: false; message: string }
        if (!result.ok) throw new Error(result.message)
      },
      activationSignal: ctx.activationSignal,
    })
    const vault = { remote: ctx.remote, root: ctx.root }
    const dreams = createDreams({
      ctx,
      holis,
      file: join(ctx.userData, 'holis-dreams.json'),
    })
    const reconcileDreams = (): void => {
      void dreams
        .reconcile()
        .catch((error: unknown) =>
          ctx.log('warn', `Could not reconcile daily memory reviews: ${String(error)}`),
        )
    }
    reconcileDreams()
    ctx.onSnapshot((snapshot) => {
      const before = lastScan
      lastScan = snapshot
      if (before !== null && filesDiffer(before, snapshot, HOLIS_DIR)) {
        ctx.emit(ctx.remote, 'holis', null)
        reconcileDreams()
      }
    })
    let received = false
    const hear = (list: unknown): void => {
      if (ctx.activationSignal.aborted || !Array.isArray(list)) return
      received = true
      const sessions = list as Parameters<typeof holis.hearSessions>[1]
      for (const [job, path] of piHabits) {
        const s = sessions.find((row) => row.id === job)
        if (s && (s.state !== 'idle' || !s.outcome)) continue
        piHabits.delete(job)
        if (s?.outcome === 'completed')
          void dreams
            .capturePi(path, job)
            .catch(() => ctx.log('warn', 'Habit report unavailable for daily review.'))
      }
      void holis.hearSessions(vault, sessions)
    }
    const unlisten = ctx.events.on((event) => {
      if (event.type === 'schedules-changed') ctx.emit(ctx.remote, 'habits', null)
      if (event.type === 'idle')
        void dreams.idle().catch(() => ctx.log('warn', 'Daily review unavailable.'))
    })
    ctx.hear('agent', 'sessions', hear)
    const firstSessions = ctx
      .call('agent.sessions', {})
      .then((list) => (received ? undefined : hear(list)))
      .catch((error: unknown) => ctx.log('warn', `no agent sessions yet: ${String(error)}`))
    ctx.register(
      HOLI_NAMESPACES,
      holiCapabilities({
        holis,
        dreams,
        vaultRun,
        changed: (remote) => ctx.emit(remote, 'holis', null),
      }),
    )
    return async () => {
      draining = true
      beginDrain()
      unlisten()
      const [stopped] = await Promise.allSettled([holis.stop(), dreams.stop(), firstSessions])
      if (stopped.status === 'rejected') throw stopped.reason
    }
  },
}
