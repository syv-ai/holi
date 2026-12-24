import {
  filesDiffer,
  HOLIS_DIR,
  type AgentProviderId,
  type VaultRun,
  type VaultSnapshot,
} from '@holi/shared'
import { readVaultSettings, type MainPlugin } from '../../../main/plugin-api'
import { HOLIS_INFO } from '../info'
import { holisSeed } from './seed'
import { holiCapabilities, HOLI_NAMESPACES } from './capabilities'
import { createHolis, type Launched, type NeedsYou } from './holis'
import { holisStore } from './store'

export const holisMain: MainPlugin = {
  info: HOLIS_INFO,
  seed: holisSeed,
  async activate(ctx) {
    let lastScan: VaultSnapshot | null = null
    ctx.onSnapshot((snapshot) => {
      const before = lastScan
      lastScan = snapshot
      if (before !== null && filesDiffer(before, snapshot, HOLIS_DIR))
        ctx.emit(ctx.remote, 'holis', null)
    })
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
    const holis = createHolis({
      store: holisStore(ctx.userData, ctx.log),
      provider: async (root) => (await readVaultSettings(root)).agentProvider,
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
      emit: ctx.emit,
      needsYou: notify,
      presentationLease: ctx.presentationLease,
      cleanupLaunch: async (_vault, sessionId) => {
        if (ctx.activationSignal.aborted && !draining) await drainStarted
        const result = (await ctx.call('agent.stop', { id: sessionId })) as
          { ok: true } | { ok: false; message: string }
        if (!result.ok) throw new Error(result.message)
      },
      activationSignal: ctx.activationSignal,
    })
    ctx.register(
      HOLI_NAMESPACES,
      holiCapabilities({ holis, vaultRun, changed: (remote) => ctx.emit(remote, 'holis', null) }),
    )
    return () => {
      draining = true
      beginDrain()
      return holis.stop()
    }
  },
}
