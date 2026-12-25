import { isAppWritablePath, type AgentProviderId, type VaultSnapshot } from '@holi/shared'
import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect } from 'react'

import { parentOf } from '@/lib/tree-paths'
import { trpc } from '@/lib/trpc'

import { agentSourceAtom } from './plugins'
import { agentProviderSettingAtom, loadedAgentProviderAtom } from './settings'
import { activeRemoteAtom, snapshotAtom } from './vaults'

export const NOTE_ACTIONS: Readonly<Record<'copyLink' | 'createVaultApp', { label: string }>> = {
  copyLink: { label: 'Copy Holi link' },
  createVaultApp: { label: 'Create vault app' },
}

export const AGENT_MODEL = 'claude-sonnet-5-5'

export type AgentRunKind = 'write' | 'rewrite' | 'vault-app'

type AgentRunStatus = 'starting' | 'working' | 'needs-you' | 'done' | 'stopped' | 'failed'

export interface AgentRun {
  kind: AgentRunKind
  label: string
  agent: string
  provider: AgentProviderId
  appPath?: string
  ended?: boolean
  away?: boolean
  opened?: boolean
  sessionId: string | null
  launch?: number
  status: AgentRunStatus
  seenWorking: boolean
  message?: string
}

export const documentRunsAtom = atom<Readonly<Record<string, AgentRun>>>({})

export const documentUpgradesAtom = atom<ReadonlySet<string>>(new Set<string>())

export function locksDocument(run: AgentRun | undefined): boolean {
  return isRunLive(run) && run?.kind !== 'vault-app'
}

export function isRunLive(run: AgentRun | undefined): boolean {
  return (
    run !== undefined &&
    (run.status === 'starting' || run.status === 'working' || run.status === 'needs-you')
  )
}

export const patchRunAtom = atom(
  null,
  (_get, set, { path, patch }: { path: string; patch: Partial<AgentRun> }) =>
    set(documentRunsAtom, (all) => {
      const current = all[path]
      return current === undefined ? all : { ...all, [path]: { ...current, ...patch } }
    }),
)

export async function agentCapability<T>(
  remote: string,
  name: string,
  params: unknown,
): Promise<T> {
  return (await trpc.cap.run.mutate({
    remote,
    name,
    paramsJson: JSON.stringify(params),
  })) as T
}

type StartResult =
  { ok: true; sessionId: string; provider?: AgentProviderId } | { ok: false; message: string }

let launches = 0

export const launchRunAtom = atom(
  null,
  async (
    get,
    set,
    {
      remote,
      path,
      capabilityName,
      params,
    }: { remote: string; path: string; capabilityName: string; params: unknown },
  ) => {
    if (get(documentUpgradesAtom).has(path)) return
    const launch = ++launches
    set(patchRunAtom, { path, patch: { launch } })
    const current = (): AgentRun | undefined => {
      const run = get(documentRunsAtom)[path]
      return run?.launch === launch && isRunLive(run) ? run : undefined
    }
    try {
      const result = await agentCapability<StartResult>(remote, capabilityName, params)
      if (current() === undefined) {
        if (result.ok) {
          await agentCapability(remote, 'agent.stop', { id: result.sessionId }).catch(
            () => undefined,
          )
        }
        return
      }
      if (!result.ok) {
        set(patchRunAtom, { path, patch: { status: 'failed', message: result.message } })
        return
      }
      const { sessionId, provider } = result
      set(patchRunAtom, {
        path,
        patch: {
          sessionId,
          ...(provider === undefined
            ? {}
            : { provider, agent: set(agentLabelAtom, { remote, id: provider, path }) }),
        },
      })
    } catch (err) {
      if (current() === undefined) return
      set(patchRunAtom, {
        path,
        patch: {
          status: 'failed',
          message: err instanceof Error ? err.message : 'The agent did not start.',
        },
      })
    }
  },
)

const providerLabelsAtom = atom<{ remote: string; labels: Record<string, string> } | null>(null)

let loadingLabels: { remote: string; done: Promise<Record<string, string> | null> } | null = null
const agentLabelsRevisionAtom = atom(0)

const loadProviderLabelsAtom = atom(null, (get, set, remote: string) => {
  const labels = get(providerLabelsAtom)
  if (labels !== null && labels.remote === remote) return Promise.resolve(labels.labels)
  if (loadingLabels !== null && loadingLabels.remote === remote) return loadingLabels.done
  const done = agentCapability<readonly { id: string; label: string }[]>(
    remote,
    'agent.providers',
    {},
  )
    .then((list) => {
      if (!Array.isArray(list) || loadingLabels?.done !== done) return null
      const byId = Object.fromEntries(list.map((p) => [p.id, p.label]))
      set(providerLabelsAtom, { remote, labels: byId })
      return byId
    })
    .catch(() => null)
    .finally(() => {
      if (loadingLabels?.done === done) loadingLabels = null
    })
  loadingLabels = { remote, done }
  return done
})

export const forgetAgentLabelsAtom = atom(null, (get, set) => {
  loadingLabels = null
  set(providerLabelsAtom, null)
  set(agentLabelsRevisionAtom, get(agentLabelsRevisionAtom) + 1)
})

export function useAgentLabel(id: AgentProviderId | null): string | null {
  const remote = useAtomValue(activeRemoteAtom)
  const labels = useAtomValue(providerLabelsAtom)
  const revision = useAtomValue(agentLabelsRevisionAtom)
  const load = useSetAtom(loadProviderLabelsAtom)
  const known = remote !== null && labels !== null && labels.remote === remote
  useEffect(() => {
    if (remote !== null && !known) void load(remote)
  }, [remote, known, load, revision])
  return known && id !== null ? (labels.labels[id] ?? null) : null
}

export const agentLabelAtom = atom(
  null,
  (
    get,
    set,
    { remote, id, path }: { remote: string; id: AgentProviderId | null; path: string },
  ) => {
    if (id === null) return 'the agent'
    const labels = get(providerLabelsAtom)
    const known = labels !== null && labels.remote === remote ? labels.labels[id] : undefined
    if (known !== undefined) return known
    void set(loadProviderLabelsAtom, remote).then((byId) => {
      const label = byId?.[id]
      if (label !== undefined) set(patchRunAtom, { path, patch: { agent: label } })
    })
    return 'the agent'
  },
)

const VAULT_APP_SYSTEM = [
  "You are Holi's document agent, making a vault app from one markdown document in this vault.",
  'The person can watch this session and add to it; work without waiting on them, and ask only when you cannot go on.',
  'Touch only the files named in the request.',
].join(' ')

function vaultAppPathFor(path: string, taken: (bundle: string) => boolean): string {
  const folder = parentOf(path)
  const name = path.slice(folder === '' ? 0 : folder.length + 1)
  const dot = name.lastIndexOf('.')
  const title = dot > 0 ? name.slice(0, dot) : name
  const at = (n: number) =>
    `${folder === '' ? '' : `${folder}/`}${title}${n === 1 ? '' : ` ${n}`}.app`
  let n = 1
  while (taken(at(n))) n += 1
  return at(n)
}

function takenIn(snapshot: VaultSnapshot): (bundle: string) => boolean {
  const all = [
    ...snapshot.dirs,
    ...snapshot.files.map((f) => f.path),
    ...snapshot.docs.map((d) => d.path),
  ].map((p) => p.toLowerCase())
  return (bundle) => {
    const b = bundle.toLowerCase()
    return all.some((p) => p === b || p.startsWith(`${b}/`))
  }
}

function vaultAppPrompt(path: string, app: string): string {
  return [
    `Read \`${path}\` and make a Holi vault app of it beside it: the folder \`${app}\`.`,
    "Write `index.html` first: one self-contained page (inline CSS and JS, no network) that presents the document's content as a polished, readable, interactive page, using the theme tokens Holi injects into apps.",
    'Write `app.yaml` last, with a one-line `description`: it is what marks the app finished.',
    `Do not change \`${path}\`.`,
  ].join('\n')
}

export const vaultAppOfferAtom = atom((get) => {
  const ready = get(agentSourceAtom) !== null && get(loadedAgentProviderAtom) !== null
  const runs = get(documentRunsAtom)
  return (path: string): boolean =>
    ready && /\.md$/i.test(path) && isAppWritablePath(path) && !isRunLive(runs[path])
})

export const startVaultAppAtom = atom(null, async (get, set, path: string) => {
  const remote = get(activeRemoteAtom)
  const provider = get(loadedAgentProviderAtom)
  if (
    remote === null ||
    provider === null ||
    get(documentUpgradesAtom).has(path) ||
    !get(vaultAppOfferAtom)(path)
  )
    return
  const appPath = vaultAppPathFor(path, takenIn(get(snapshotAtom)))
  const agent = set(agentLabelAtom, { remote, id: get(agentProviderSettingAtom), path })
  set(documentRunsAtom, (all) => ({
    ...all,
    [path]: {
      kind: 'vault-app',
      label: 'Creating a vault app',
      agent,
      provider,
      appPath,
      sessionId: null,
      status: 'starting',
      seenWorking: false,
    },
  }))
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  await set(launchRunAtom, {
    remote,
    path,
    capabilityName: 'agent.scoped',
    params: {
      name: `${name}: vault app`,
      prompt: vaultAppPrompt(path, appPath),
      model: AGENT_MODEL,
      system: VAULT_APP_SYSTEM,
      scope: { read: [path], write: [`${appPath}/**`] },
    },
  })
})
