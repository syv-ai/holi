import { atom } from 'jotai'
import type { AgentProviderId } from '@holi/shared'
import {
  activeRemoteAtom,
  agentProviderSettingAtom,
  forgetAgentLabelsAtom,
  type PluginEventHandler,
} from '@/plugin-api'
import { agentCap } from '../agent-cap'

interface AgentProviderInfo {
  id: AgentProviderId
  label: string
  installed: boolean
  background: boolean
  jobs: boolean
  resumePicker: boolean
  documentContext: boolean
}

export type ProvidersState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; providers: readonly AgentProviderInfo[] }

export const providersAtom = atom<ProvidersState>({ kind: 'loading' })

export const loadProvidersAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  try {
    set(providersAtom, { kind: 'ready', providers: await agentCap.providers(remote) })
  } catch (err) {
    set(providersAtom, { kind: 'error', message: err instanceof Error ? err.message : String(err) })
  }
})

export const pickedProviderAtom = atom<AgentProviderId | null>(null)

export const newSessionProviderAtom = atom(
  (get): AgentProviderId => get(pickedProviderAtom) ?? get(agentProviderSettingAtom),
)

export const sessionStartableAtom = atom((get): boolean => {
  const providers = get(providersAtom)
  const wanted = get(newSessionProviderAtom)
  return (
    get(activeRemoteAtom) !== null &&
    providers.kind === 'ready' &&
    providers.providers.some((p) => p.id === wanted && p.installed)
  )
})

const BUILT_IN_LABELS: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  pi: 'Pi',
}

export const providerLabel = (providers: ProvidersState, id: string): string =>
  (providers.kind === 'ready' ? providers.providers.find((p) => p.id === id)?.label : undefined) ??
  BUILT_IN_LABELS[id] ??
  id

export const defaultMissingAtom = atom((get): boolean => {
  if (get(pickedProviderAtom) !== null) return false
  const providers = get(providersAtom)
  const id = get(agentProviderSettingAtom)
  return providers.kind === 'ready' && !providers.providers.some((p) => p.id === id)
})

export const providerEvents: Readonly<Record<string, PluginEventHandler>> = {
  providers: ({ remote }, store) => {
    store.set(forgetAgentLabelsAtom)
    if (remote === store.get(activeRemoteAtom)) void store.set(loadProvidersAtom)
  },
}
