import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { columnFor, type StatusDef, type Task } from '@holi/shared'
import { useSetAtom } from 'jotai'

import type { KanbanCommitMeta } from '@/components/ui/kanban'
import { rankAt } from '@/lib/board-order'
import { patchTaskAtom, rankTasksAtom } from '@/state/tasks'

import { reportError } from './report-error'
import { usePlanningVisible } from './planning-visibility'

export type Columns = Record<string, Task[]>

export function usePlanningBoardDrag({
  taskMap,
  statuses,
  sort,
  resting,
}: {
  taskMap: ReadonlyMap<string, Task>
  statuses: readonly StatusDef[]
  sort: string
  resting: Columns
}) {
  const visible = usePlanningVisible()
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const generation = useRef(0)
  useLayoutEffect(() => {
    if (!visible) generation.current += 1
  }, [visible])
  useLayoutEffect(
    () => () => {
      generation.current += 1
    },
    [],
  )
  const callbackGeneration = generation.current
  const canUseCallback = () => visibleRef.current && generation.current === callbackGeneration
  const patch = useSetAtom(patchTaskAtom)
  const rankAll = useSetAtom(rankTasksAtom)
  const [preview, setPreview] = useState<Columns | null>(null)
  const committing = useRef(false)
  useEffect(() => {
    if (!visible) setPreview(null)
  }, [visible])

  const commit = async (path: string, column: string, index: number, isCurrent: () => boolean) => {
    if (!isCurrent()) return
    const task = taskMap.get(path)
    if (!task) return
    const from = columnFor(statuses, task.status).id
    const newStatus = column !== from ? column : undefined
    const ranks = sort === 'manual' ? rankAt(resting[column] ?? [], path, index) : null
    const rank = ranks?.at(-1)?.order
    if (newStatus === undefined && rank === undefined) return
    if (ranks && ranks.length > 1) {
      await rankAll(ranks.slice(0, -1))
      if (!isCurrent()) return
    }
    if (!isCurrent()) return
    await patch(path, {
      ...(newStatus !== undefined ? { status: newStatus } : {}),
      ...(rank !== undefined ? { order: rank } : {}),
    })
  }

  const onCommit = (final: Columns, meta: KanbanCommitMeta<Task>) => {
    if (!canUseCallback() || meta.kind !== 'item') return
    committing.current = true
    const column = meta.overContainer
    const path = String(meta.event.active.id)
    const index = (final[column] ?? [])
      .slice(0, meta.overIndex)
      .filter((t) => t.path !== path).length
    void commit(path, column, index, canUseCallback)
      .catch(reportError('The task could not be moved'))
      .finally(() => {
        committing.current = false
        if (canUseCallback()) setPreview(null)
      })
  }

  return {
    value: preview ?? resting,
    onValueChange: (value: Columns) => {
      if (canUseCallback()) setPreview(value)
    },
    onValueCommit: onCommit,
    cancelDrop: () => !canUseCallback(),
    onDragEnd: () => {
      if (!canUseCallback()) return
      setTimeout(() => {
        if (canUseCallback() && !committing.current) setPreview(null)
      })
    },
    onDragCancel: () => {
      if (canUseCallback()) setPreview(null)
    },
  }
}
