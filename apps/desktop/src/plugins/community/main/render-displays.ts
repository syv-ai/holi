import { CapabilityError, type CapabilityContext, type PluginCtx } from '../../../main/plugin-api'
import type { createCommunityServers } from './capabilities'

export function createRenderDisplays({
  servers,
  issueOwner,
}: {
  servers: ReturnType<typeof createCommunityServers>
  issueOwner: PluginCtx['issueSubscriptionDisplayOwner']
}) {
  let closed = false
  const intents = new Map<string, { dispose?: () => void } | null>()
  const retire = (id: string) => {
    const intent = intents.get(id)
    intents.set(id, null)
    intent?.dispose?.()
  }
  const intent = (raw: unknown) => {
    if (closed || !raw || typeof raw !== 'object') return
    const { id, active } = raw as { id?: unknown; active?: unknown }
    if (typeof id !== 'string' || id.length > 256 || !id) return
    if (active === false) retire(id)
  }
  return {
    intent,
    async open(ctx: CapabilityContext, { id, lease }: { id: string; lease: string }) {
      if (closed || intents.has(id))
        throw new CapabilityError('FORBIDDEN', 'render display retired')
      const current: { dispose?: () => void } = {}
      intents.set(id, current)
      const entry = await servers.displayEntry(ctx, lease)
      ctx.assertCurrent?.()
      if (intents.get(id) !== current || current.dispose || !entry.valid())
        throw new CapabilityError('FORBIDDEN', 'render display retired')
      const owner = issueOwner({
        path: entry.path,
        valid: () => intents.get(id) === current && entry.valid(),
      })
      current.dispose = owner.dispose
      return { path: entry.path, ownerToken: owner.token }
    },
    retireAll() {
      for (const id of intents.keys()) retire(id)
    },
    dispose() {
      closed = true
      for (const id of intents.keys()) retire(id)
      intents.clear()
    },
  }
}
