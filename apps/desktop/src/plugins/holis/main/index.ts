import { agentRun } from '@holi/shared'
import { join } from 'node:path'
import { jsonFileStore, readVaultSettings, type MainPlugin } from '../../../main/plugin-api'
import { HOLIS_INFO } from '../info'
import { holisSeed } from './seed'
import { holiCapabilities, HOLI_NAMESPACES } from './capabilities'
import { createHolis, parseHolisFile, type NeedsYou } from './holis'

type Launched = { ok: true; sessionId: string } | { ok: false; message: string }

export const holisMain: MainPlugin = {
  info: HOLIS_INFO,
  seed: holisSeed,
  async activate(ctx) {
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
    const holis = createHolis({
      store: jsonFileStore(join(ctx.userData, 'holis.json'), parseHolisFile),
      provider: async (root) => (await readVaultSettings(root)).agentProvider,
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
            ))) as Launched,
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
      holiCapabilities({ holis, changed: (remote) => ctx.emit(remote, 'holis', null) }),
    )
    return () => {
      draining = true
      beginDrain()
      return holis.stop()
    }
  },
}
