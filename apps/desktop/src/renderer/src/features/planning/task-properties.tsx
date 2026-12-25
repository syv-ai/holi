import { useEditorActivity } from '@/hooks/use-editor-activity'
import { useState } from 'react'
import { isPrivateTask, type PropertiesLayout, type Task } from '@holi/shared'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { toast } from '@/lib/toast'

import { ConfirmDialog } from '@/composites/confirm-dialog'
import { PropertiesSection } from '@/composites/properties-section'
import { cn } from '@/lib/cn'
import { todayAtom } from '@/state/clock'
import { activeRemoteAtom } from '@/state/vaults'
import { parentOf } from '@/lib/tree-paths'
import { statusesAtom } from '@/state/planning'
import {
  makeTaskPrivateAtom,
  moveTaskAtom,
  patchTaskAtom,
  shareTaskAtom,
  tasksAtom,
} from '@/state/tasks'
import { TaskFields, type TaskFieldChange, type TaskFieldValues } from './task-fields'

function valuesOf(task: Task): TaskFieldValues {
  return {
    status: task.status,
    assignees: task.assignees,
    priority: task.priority,
    due: task.due,
    start: task.start,
    tags: task.tags,
    folder: parentOf(task.path),
    estimate: task.estimate,
    shared: !isPrivateTask(task.path),
  }
}

function patchOf(change: TaskFieldChange): Record<string, unknown> {
  return { [change.field]: change.value ?? null }
}

export function useHasTaskProperties(path: string): boolean {
  return useAtomValue(tasksAtom).has(path)
}

export function TaskProperties({
  path,
  layout,
  beforeWrite,
  onMoved,
  className,
}: {
  path: string
  layout: PropertiesLayout
  beforeWrite: () => Promise<void>
  onMoved?: (from: string, to: string) => void
  className?: string
}) {
  const activity = useEditorActivity()
  const store = useStore()
  const task = useAtomValue(tasksAtom).get(path)
  const statuses = useAtomValue(statusesAtom)
  const today = useAtomValue(todayAtom)
  const patch = useSetAtom(patchTaskAtom)
  const move = useSetAtom(moveTaskAtom)
  const share = useSetAtom(shareTaskAtom)
  const makePrivate = useSetAtom(makeTaskPrivateAtom)
  const [asking, setAsking] = useState(false)
  const [open, setOpen] = useState(true)
  if (task === undefined) return null

  const fail = (err: unknown) =>
    toast.error(`“${task.title}” could not be saved`, {
      description: err instanceof Error ? err.message : String(err),
    })

  const renamed = async (rename: () => Promise<string | null>) => {
    const remote = store.get(activeRemoteAtom)
    await beforeWrite()
    if (remote === null || store.get(activeRemoteAtom) !== remote) return
    const to = await rename()
    if (remote !== null && store.get(activeRemoteAtom) === remote && to !== null && to !== path) {
      onMoved?.(path, to)
    }
  }

  const write = async (change: TaskFieldChange) => {
    if (!activity.focused) return
    try {
      if (change.field === 'shared') {
        if (change.value === !isPrivateTask(path)) return
        if (change.value) await renamed(() => share(path))
        else setAsking(true)
        return
      }
      if (change.field === 'folder') {
        if (change.value === parentOf(path)) return
        const remote = store.get(activeRemoteAtom)
        await beforeWrite()
        if (remote === null || store.get(activeRemoteAtom) !== remote) return
        const to = await move(path, change.value)
        if (
          remote !== null &&
          store.get(activeRemoteAtom) === remote &&
          to !== null &&
          to !== path
        ) {
          onMoved?.(path, to)
        }
      } else {
        await beforeWrite()
        await patch(path, patchOf(change))
      }
    } catch (err) {
      fail(err)
    }
  }

  const fields = (
    <TaskFields
      values={valuesOf(task)}
      statuses={statuses}
      today={today}
      onChange={(change) => void write(change)}
      layout={layout === 'sidebar' ? 'stacked' : 'rows'}
      className={layout === 'sidebar' ? undefined : '-mx-2'}
    />
  )

  return (
    <>
      {layout === 'sidebar' ? (
        <aside
          aria-label="Properties"
          className={cn(
            'bg-sidebar flex w-72 shrink-0 flex-col gap-3 overflow-y-auto px-4 py-5',
            className,
          )}
        >
          <h2 className="type-eyebrow">Properties</h2>
          {fields}
        </aside>
      ) : (
        <div className={className}>
          <PropertiesSection open={open} onOpenChange={setOpen}>
            {fields}
          </PropertiesSection>
        </div>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Make this task private?"
        description={`${task.title} will stay on this machine only. It leaves every teammate’s board the next time they sync. Git history keeps the shared version, so anyone with the vault can still find it there. Links to it from shared notes stop resolving.`}
        confirmLabel="Make private"
        cancelLabel="Keep it shared"
        onConfirm={() => void renamed(() => makePrivate(path)).catch(fail)}
      />
    </>
  )
}
