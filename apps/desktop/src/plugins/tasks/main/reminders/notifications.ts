import type { ReminderFire, RemindersEvent } from './types'

const SUMMARY_TITLES = 3

export interface NotificationSpec {
  title: string
  body: string
  fires: readonly ReminderFire[]
  task?: { remote: string; path: string }
}

const when = (fireAt: string) => fireAt.replace('T', ' ')

const vaultName = (remote: string) => remote.slice(remote.indexOf('/') + 1)

const single = (f: ReminderFire): NotificationSpec => ({
  title: f.overdue ? `Overdue: ${f.title}` : f.title,
  body: f.overdue
    ? `${vaultName(f.remote)} · Overdue · ${when(f.due ?? f.fireAt)}`
    : `${vaultName(f.remote)} · Reminder · ${when(f.fireAt)}`,
  fires: [f],
  task: { remote: f.remote, path: f.path },
})

export function notificationsFor(event: RemindersEvent): NotificationSpec[] {
  if (event.fires.length === 0) return []

  if (!event.coalesced) return event.fires.map(single)

  const byVault = new Map<string, ReminderFire[]>()
  for (const f of event.fires) byVault.set(f.remote, [...(byVault.get(f.remote) ?? []), f])
  return [...byVault].map(([remote, fires]) => {
    if (fires.length === 1) return single(fires[0]!)
    const overdue = fires.filter((f) => f.overdue).length
    const explicit = fires.length - overdue
    const kind =
      overdue === fires.length
        ? 'overdue tasks'
        : explicit === fires.length
          ? 'reminders'
          : 'task reminders'
    const named = fires
      .slice(0, SUMMARY_TITLES)
      .map((f) => (f.overdue ? `Overdue: ${f.title} (${when(f.due ?? f.fireAt)})` : f.title))
    const rest = fires.length - named.length
    return {
      title: `${fires.length} ${kind} in ${vaultName(remote)}`,
      body: rest > 0 ? `${named.join(', ')} +${rest} more` : named.join(', '),
      fires,
    }
  })
}
