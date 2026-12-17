import { openTabDescriptorsAtom, type PluginStore, type TabDescriptor } from '@/plugin-api'
import { toast } from 'sonner'
import { agentCap } from '../agent-cap'
import { agentsViewOf } from './agents-view'

type AgentTabCloseTarget = Parameters<typeof agentCap.closeTabs>[1]['targets'][number]

function targets(tabs: readonly TabDescriptor[]): AgentTabCloseTarget[] {
  return tabs.flatMap((tab): AgentTabCloseTarget[] => {
    if (tab.kind === 'session') {
      const view = agentsViewOf(tab)
      if (view.kind === 'session') return [{ kind: 'session', id: view.id }]
    }
    if (tab.kind === 'surface' && tab.surface === 'agent' && tab.id !== undefined)
      return [{ kind: 'terminal', id: tab.id }]
    return []
  })
}

async function closeTargets(remote: string, closed: AgentTabCloseTarget[]): Promise<void> {
  const result = await agentCap.closeTabs(remote, { targets: closed })
  if (!result.ok) throw new Error(result.message)
}

export function closeAgentWindowTabs(
  remote: string,
  tabs: readonly TabDescriptor[],
): Promise<void> {
  return closeTargets(remote, targets(tabs))
}

export function observeAgentTabCloses(remote: string, store: PluginStore): () => void {
  const inventory = openTabDescriptorsAtom(remote)
  const key = (target: AgentTabCloseTarget): string => JSON.stringify(target)
  let previous = targets(store.get(inventory))
  return store.sub(inventory, () => {
    const next = targets(store.get(inventory))
    const remaining = new Set(next.map(key))
    const closed = previous.filter((target) => !remaining.has(key(target)))
    previous = next
    if (closed.length === 0) return
    void closeTargets(remote, closed).catch((error: unknown) => {
      toast.error('The agent session may still be running.', {
        description: error instanceof Error ? error.message : String(error),
      })
    })
  })
}
