import { atom, useSetAtom, useStore } from 'jotai'
import { useCallback, useEffect, useRef, type DragEvent } from 'react'

import { activeSplit, tabIsOpen, type ShellWorkspace } from '@/state/shell-workspace'
import { isDestinationKey, tabKey, type TabDescriptor } from '@/state/tab-descriptor'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from '@/state/vaults'

export const TAB_MIME = 'application/x-holi-tab'

export function stripDropZone(position: number): 'combine' | 'reorder' {
  return position >= 0.25 && position <= 0.75 ? 'combine' : 'reorder'
}

export const tabDragAtom = atom<{
  key: string
  vault: string | null
  vaultRevision: number
  wasOpen: boolean
} | null>(null)

interface DragSourceProps {
  draggable: true
  onDragStart: (event: DragEvent) => void
  onDragEnd: () => void
}

export function useTabDragSource(): (key: string) => DragSourceProps {
  const setDrag = useSetAtom(tabDragAtom)
  const store = useStore()
  const session = useRef(0)
  useEffect(
    () => () => {
      session.current += 1
    },
    [],
  )
  return useCallback(
    (key: string) => ({
      draggable: true,
      onDragStart: (event: DragEvent) => {
        event.dataTransfer.setData(TAB_MIME, key)
        event.dataTransfer.effectAllowed = 'move'
        const started = ++session.current
        const workspace = store.get(shellWorkspaceAtom)
        const vault = store.get(activeRemoteAtom)
        const vaultRevision = store.get(activeRemoteRevisionValueAtom)
        window.setTimeout(() => {
          if (
            session.current !== started ||
            store.get(shellWorkspaceAtom) !== workspace ||
            store.get(activeRemoteAtom) !== vault ||
            store.get(activeRemoteRevisionValueAtom) !== vaultRevision
          )
            return
          setDrag({ key, vault, vaultRevision, wasOpen: tabIsOpen(workspace, key) })
        }, 0)
      },
      onDragEnd: () => {
        session.current += 1
        setDrag(null)
      },
    }),
    [setDrag, store],
  )
}

interface AlongsideProps {
  onDragStartCapture: (event: DragEvent) => void
  onDragEndCapture: () => void
}

type NoProps = Record<string, never>

export function useTabDrag(): {
  (tab: TabDescriptor | null): DragSourceProps | NoProps
  (tab: TabDescriptor | null, options: { alongside: true }): AlongsideProps | NoProps
} {
  const source = useTabDragSource()
  const setDrag = useSetAtom(tabDragAtom)
  const store = useStore()
  const session = useRef(0)
  useEffect(
    () => () => {
      session.current += 1
    },
    [],
  )
  return useCallback(
    (tab: TabDescriptor | null, options?: { alongside: true }) => {
      if (tab === null) return {}
      const key = tabKey(tab)
      if (isDestinationKey(key)) return {}
      if (options?.alongside !== true) return source(key)
      return {
        onDragStartCapture: (event: DragEvent) => {
          event.dataTransfer.setData(TAB_MIME, key)
          const started = ++session.current
          const workspace = store.get(shellWorkspaceAtom)
          const vault = store.get(activeRemoteAtom)
          const vaultRevision = store.get(activeRemoteRevisionValueAtom)
          window.setTimeout(() => {
            if (
              session.current !== started ||
              store.get(shellWorkspaceAtom) !== workspace ||
              store.get(activeRemoteAtom) !== vault ||
              store.get(activeRemoteRevisionValueAtom) !== vaultRevision
            )
              return
            setDrag({ key, vault, vaultRevision, wasOpen: tabIsOpen(workspace, key) })
          }, 0)
        },
        onDragEndCapture: () => {
          session.current += 1
          setDrag(null)
        },
      }
    },
    [setDrag, source, store],
  ) as ReturnType<typeof useTabDrag>
}

const placed = new Set<string>()

export function notePlaced(ws: ShellWorkspace): void {
  const split = activeSplit(ws)
  if (split !== null) placed.add(`${split.id}:${split.views.length}`)
}

export function placedByDrop(splitId: string, count: number): boolean {
  return placed.has(`${splitId}:${count}`)
}

export type DropSlot = { kind: 'insert'; index: number } | { kind: 'replace'; index: number }

export function slotAt(x: number, edges: readonly number[], full: boolean): DropSlot | null {
  const count = edges.length - 1
  if (count < 1) return null
  const left = edges[0]!
  const right = edges[count]!
  const at = Math.max(left, Math.min(x, right - 0.01))
  let index = 0
  while (index < count - 1 && at >= edges[index + 1]!) index += 1
  if (full) return { kind: 'replace', index }
  const start = edges[index]!
  const width = edges[index + 1]! - start
  const where = width > 0 ? (at - start) / width : 0.5
  if (count === 1) return { kind: 'insert', index: where < 0.5 ? 0 : 1 }
  if (where < 1 / 3) return { kind: 'insert', index }
  if (where > 2 / 3) return { kind: 'insert', index: index + 1 }
  return { kind: 'replace', index }
}

export function insertPreview(
  edges: readonly number[],
  index: number,
): {
  gapStart: number
  gapWidth: number
  spans: { offset: number; width: number }[]
  boundaries: number[]
} {
  const count = edges.length - 1
  const left = edges[0] ?? 0
  const width = (edges[count] ?? left) - left
  const gapWidth = width / (count + 1)
  const keep = count / (count + 1)
  const landed = (at: number) => {
    const from = (edges[at] ?? left) - left
    return from * keep + (at > index ? gapWidth : 0)
  }
  return {
    gapStart: ((edges[index] ?? left) - left) * keep,
    gapWidth,
    spans: Array.from({ length: count }, (_, i) => {
      const start = (edges[i] ?? left) - left
      const end = (edges[i + 1] ?? left) - left
      const from = start * keep + (i >= index ? gapWidth : 0)
      return { offset: from - start, width: (end - start) * keep }
    }),
    boundaries: edges.map((edge, at) => landed(at) - (edge - left)),
  }
}
