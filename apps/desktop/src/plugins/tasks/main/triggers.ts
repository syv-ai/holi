import { ANCHOR_HOUR, DAY_MS, parseStamp, type Moment, type VaultSnapshot } from '@holi/shared'
import type { Disposer, PluginCtx } from '../../../main/plugin-api'
import { snapshotTasks } from '@holi/shared'
import type { Task } from '@holi/shared'

function local(naive: number): Date {
  const d = new Date(naive)
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
  )
}

function taskMoments(tasks: readonly Task[]): Moment[] {
  const out: Moment[] = []
  for (const t of tasks) {
    if (t.status === 'done' || t.due === undefined) continue
    const stamp = parseStamp(t.due)
    if (stamp === null) continue
    const due = stamp.timed ? stamp.epoch : stamp.epoch + ANCHOR_HOUR * 3_600_000
    const overdue = stamp.timed ? due : due + DAY_MS
    out.push(
      { id: t.path, kind: 'due', at: local(due).toISOString() },
      { id: t.path, kind: 'overdue', at: local(overdue).toISOString() },
    )
  }
  return out
}

export function startTaskTriggers(ctx: PluginCtx): Disposer {
  let wanted = false
  let latest: VaultSnapshot | null = null
  const tell = (): void => {
    if (!wanted || latest === null) return
    ctx.events.emit({
      type: 'upcoming',
      source: 'task',
      moments: taskMoments(snapshotTasks(latest).items),
    })
  }
  const unhear = ctx.events.on((event) => {
    if (event.type !== 'interest') return
    wanted = event.interest.task
    tell()
  })
  const unscan = ctx.onSnapshot((snapshot) => {
    latest = snapshot
    tell()
  })
  return () => {
    if (wanted) ctx.events.emit({ type: 'upcoming', source: 'task', moments: [] })
    unhear()
    unscan()
  }
}
