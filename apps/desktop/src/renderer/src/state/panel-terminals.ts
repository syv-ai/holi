import { atom, useStore } from 'jotai'
import { useEffect } from 'react'
import type { TerminalContext, TerminalInfo } from '../../../main/terminal/terminals'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom } from '@/state/vaults'
import { bottomPanelAtom } from '@/state/bottom-panel'

export type { TerminalContext, TerminalInfo }

export const panelTerminalsAtom = atom<readonly TerminalInfo[]>([])
export const activePanelTerminalAtom = atom<string | null>(null)
export const panelTerminalErrorAtom = atom<string | null>(null)

const sinks = new Map<string, (data: string) => void>()

export function registerTerminalSink(id: string, write: (data: string) => void): () => void {
  sinks.set(id, write)
  return () => {
    if (sinks.get(id) === write) sinks.delete(id)
  }
}

/** @public */
export function folderName(label: string): string {
  if (label === '/' || label === '~') return label
  const windows = /^([A-Za-z]:|~\\|\\\\)/.test(label)
  const parts = label.split(windows ? /[\\/]/ : '/').filter(Boolean)
  return parts.at(-1) ?? label
}

export function terminalLabel(t: TerminalInfo, list: readonly TerminalInfo[]): string {
  const name = (x: TerminalInfo) => (x.context === null ? x.title : folderName(x.context.label))
  const own = name(t)
  const shared = list.some((x) => x.id !== t.id && name(x) === own)
  const label = shared && t.context !== null ? `${own} · ${t.title}` : own
  return t.exitCode === null ? label : `${label} (exited)`
}

/** @public */
export function afterRemoval<T extends { id: string }>(
  list: readonly T[],
  active: string | null,
  id: string,
): { list: T[]; active: string | null } {
  const index = list.findIndex((t) => t.id === id)
  const next = list.filter((t) => t.id !== id)
  if (active !== id) return { list: next, active }
  const neighbour = next[Math.min(Math.max(index, 0), next.length - 1)]
  return { list: next, active: neighbour?.id ?? null }
}

export function usePanelTerminals(): void {
  const store = useStore()
  useEffect(() => {
    const offData = window.holi?.terminal?.onData(({ remote, id, data }) => {
      if (remote === store.get(activeRemoteAtom)) sinks.get(id)?.(data)
    })
    const offContext = window.holi?.terminal?.onContext(({ remote, id, context }) => {
      if (remote !== store.get(activeRemoteAtom)) return
      store.set(panelTerminalsAtom, (list) => withContext(list, id, context))
    })
    const offExit = window.holi?.terminal?.onExit(({ remote, id, exitCode }) => {
      if (remote !== store.get(activeRemoteAtom)) return
      store.set(panelTerminalsAtom, (list) =>
        list.map((t) => (t.id === id ? { ...t, exitCode } : t)),
      )
    })
    const load = (remote: string | null) => {
      store.set(panelTerminalsAtom, [])
      store.set(activePanelTerminalAtom, null)
      store.set(panelTerminalErrorAtom, null)
      if (remote === null) return
      trpc.terminal.list
        .query({ remote })
        .then((list) => {
          if (store.get(activeRemoteAtom) !== remote) return
          store.set(panelTerminalsAtom, list)
          store.set(activePanelTerminalAtom, list[0]?.id ?? null)
        })
        .catch((err: unknown) => console.error('[terminal] list failed:', err))
    }
    load(store.get(activeRemoteAtom))
    const offRemote = store.sub(activeRemoteAtom, () => load(store.get(activeRemoteAtom)))
    return () => {
      offData?.()
      offExit?.()
      offContext?.()
      offRemote()
    }
  }, [store])
}

/** @public */
export function withContext(
  list: readonly TerminalInfo[],
  id: string,
  context: TerminalContext,
): TerminalInfo[] {
  return list.map((t) => (t.id === id ? { ...t, context } : t))
}

export const createPanelTerminalAtom = atom(
  null,
  async (get, set, size: { cols: number; rows: number } = { cols: 80, rows: 24 }) => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return
    set(panelTerminalErrorAtom, null)
    try {
      const opened = await trpc.terminal.create.mutate({ remote, ...size })
      if (!opened.ok) {
        set(panelTerminalErrorAtom, opened.message)
        return
      }
      set(panelTerminalsAtom, (list) => [...list, opened.terminal])
      set(activePanelTerminalAtom, opened.terminal.id)
    } catch (err) {
      set(panelTerminalErrorAtom, err instanceof Error ? err.message : String(err))
    }
  },
)

export const killPanelTerminalAtom = atom(null, async (get, set, id: string) => {
  const remote = get(activeRemoteAtom)
  const next = afterRemoval(get(panelTerminalsAtom), get(activePanelTerminalAtom), id)
  set(panelTerminalsAtom, next.list)
  set(activePanelTerminalAtom, next.active)
  const panel = get(bottomPanelAtom)
  if (next.list.length === 0 && panel.open && panel.tab === 'terminal') {
    set(bottomPanelAtom, { ...panel, open: false, maximized: false })
  }
  if (remote === null) return
  await trpc.terminal.kill
    .mutate({ remote, id })
    .catch((err: unknown) => console.error('[terminal] kill failed:', err))
})
