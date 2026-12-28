export type TriggerSource = 'file' | 'task' | 'calendar' | 'mail'

export type Trigger =
  | { source: 'file'; glob: string; changed: boolean }
  | { source: 'task'; when: 'due' | 'overdue'; before: number }
  | { source: 'calendar'; before: number; account?: string }
  | { source: 'mail'; query: string; account?: string }

export const MAX_TRIGGER_LEAD_MINUTES = 24 * 60

export type TriggersParse = { ok: true; triggers: Trigger[] } | { ok: false; error: string }

const oneLine = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '' && !/[\n\r]/.test(v)
const validAccount = (v: unknown): v is string => oneLine(v) && !/[\u0000-\u001f\u007f]/.test(v)

function lead(v: unknown, what: string): number | string {
  if (v === undefined) return 0
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_TRIGGER_LEAD_MINUTES) {
    return `${what}: \`before\` is whole minutes, 0 to ${MAX_TRIGGER_LEAD_MINUTES}`
  }
  return v
}

function parseOne(raw: unknown): Trigger | string {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'each `on` item is a map, like `- file: inbox/**`'
  }
  const item = raw as Record<string, unknown>
  const sources = (['file', 'task', 'calendar', 'mail'] as const).filter((s) => s in item)
  if (sources.length !== 1) {
    return 'each `on` item names one of `file`, `task`, `calendar` or `mail`'
  }
  const source = sources[0]!
  const allowed: Record<TriggerSource, string[]> = {
    file: ['file', 'changed'],
    task: ['task', 'before'],
    calendar: ['calendar', 'account'],
    mail: ['mail', 'account'],
  }
  const extra = Object.keys(item).find((k) => !allowed[source].includes(k))
  if (extra !== undefined) return `${source}: unknown key \`${extra}\``

  switch (source) {
    case 'file': {
      const glob = item['file']
      if (!oneLine(glob) || glob.startsWith('/') || glob.split('/').includes('..')) {
        return 'file: a glob inside the vault, like `inbox/**`'
      }
      const changed = item['changed'] ?? false
      if (typeof changed !== 'boolean') return 'file: `changed` is true or false'
      return { source, glob: glob.trim(), changed }
    }
    case 'task': {
      const when = item['task']
      if (when !== 'due' && when !== 'overdue') return 'task: `due` or `overdue`'
      if (when === 'overdue' && item['before'] !== undefined) {
        return 'task: `before` goes with `due`, not `overdue`'
      }
      const before = lead(item['before'], 'task')
      return typeof before === 'string' ? before : { source, when, before }
    }
    case 'calendar': {
      const before = lead(item['calendar'], 'calendar')
      if (typeof before === 'string') return 'calendar: minutes before the event, like `30`'
      const account = item['account']
      if (account !== undefined && !validAccount(account))
        return 'calendar: `account` is a connection id'
      return { source, before, ...(typeof account === 'string' ? { account: account.trim() } : {}) }
    }
    case 'mail': {
      const query = item['mail']
      if (!oneLine(query)) return 'mail: a Gmail search, like `from:@acme.com`'
      const account = item['account']
      if (account !== undefined && !validAccount(account))
        return 'mail: `account` is a connection id'
      return {
        source,
        query: query.trim(),
        ...(typeof account === 'string' ? { account: account.trim() } : {}),
      }
    }
  }
}

export function triggerYaml(t: Trigger): Record<string, string | number | boolean> {
  switch (t.source) {
    case 'file':
      return t.changed ? { file: t.glob, changed: true } : { file: t.glob }
    case 'task':
      return t.when === 'due' && t.before > 0 ? { task: 'due', before: t.before } : { task: t.when }
    case 'calendar':
      return { calendar: t.before, ...(t.account ? { account: t.account } : {}) }
    case 'mail':
      return { mail: t.query, ...(t.account ? { account: t.account } : {}) }
  }
}

export function parseTriggers(raw: unknown): TriggersParse {
  if (raw === undefined) return { ok: true, triggers: [] }
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: '`on` is a list of triggers, like `- file: inbox/**`' }
  }
  const triggers: Trigger[] = []
  for (const item of raw) {
    const t = parseOne(item)
    if (typeof t === 'string') return { ok: false, error: `on: ${t}` }
    triggers.push(t)
  }
  return { ok: true, triggers }
}

const minutes = (n: number): string => (n % 60 === 0 && n > 0 ? `${n / 60} h` : `${n} min`)

export function describeTrigger(t: Trigger): string {
  switch (t.source) {
    case 'file':
      return `a file ${t.changed ? 'added or changed' : 'added'} in ${t.glob}`
    case 'task':
      if (t.when === 'overdue') return 'a task overdue'
      return t.before === 0 ? 'a task due' : `${minutes(t.before)} before a task is due`
    case 'calendar':
      return t.before === 0 ? 'an event starting' : `${minutes(t.before)} before an event`
    case 'mail':
      return `new mail matching ${t.query}`
  }
}

export function describeTriggers(triggers: readonly Trigger[]): string {
  return `On ${triggers.map(describeTrigger).join(', or ')}`
}

export function matchesGlob(glob: string, path: string): boolean {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?'
        i += 2
      } else {
        re += '.*'
        i += 1
      }
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`).test(path)
}

export type VaultEvent =
  | { type: 'schedules-changed' }
  | { type: 'editor-saved'; path: string; kind: 'added' | 'changed'; version: string }
  | { type: 'happened'; source: 'file'; kind: 'added' | 'changed'; id: string; version: string }
  | {
      type: 'happened'
      source: 'mail'
      kind: 'new'
      id: string
      version: string
      query: string
      account: string
      from: string
    }
  | { type: 'upcoming'; source: 'task'; moments: Moment[] }
  | { type: 'upcoming'; source: 'calendar'; account: string; moments: Moment[] | null }
  | { type: 'interest'; interest: TriggerInterest }

export interface Moment {
  id: string
  kind: 'due' | 'overdue' | 'starts'
  at: string
  account?: string
}

export interface TriggerInterest {
  task: boolean
  calendar: string[]
  mail: Array<{ account: string; query: string }>
}

export const NO_INTEREST: TriggerInterest = { task: false, calendar: [], mail: [] }

export function triggerAccountError(
  trigger: Trigger,
  ownedIds: ReadonlySet<string>,
): string | null {
  if (trigger.source !== 'mail' && trigger.source !== 'calendar') return null
  if (!trigger.account) return `${trigger.source} trigger needs a selected Google connection`
  return ownedIds.has(trigger.account) ? null : `${trigger.source} Google connection is unavailable`
}

export function interestOf(triggers: readonly Trigger[]): TriggerInterest {
  const mail = new Map<string, { account: string; query: string }>()
  const calendar = new Set<string>()
  let task = false
  for (const t of triggers) {
    if (t.source === 'task') task = true
    else if (t.source === 'calendar' && t.account) calendar.add(t.account)
    else if (t.source === 'mail' && t.account)
      mail.set(`${t.account}\u0000${t.query}`, { account: t.account, query: t.query })
  }
  return {
    task,
    calendar: [...calendar].sort(),
    mail: [...mail.values()].sort(
      (a, b) => a.account.localeCompare(b.account) || a.query.localeCompare(b.query),
    ),
  }
}

export type TriggerEvent =
  Extract<VaultEvent, { type: 'happened' }> | Extract<VaultEvent, { type: 'editor-saved' }>

export function triggerHears(t: Trigger, event: TriggerEvent): boolean {
  if (
    t.source === 'file' &&
    (event.type === 'editor-saved' || (event.type === 'happened' && event.source === 'file'))
  ) {
    const path = event.type === 'editor-saved' ? event.path : event.id
    return (
      (event.kind === 'added' || (t.changed && event.kind === 'changed')) &&
      matchesGlob(t.glob, path)
    )
  }
  if (t.source === 'mail' && event.type === 'happened' && event.source === 'mail')
    return event.account === t.account && event.query === t.query
  return false
}

export function momentFireAt(
  t: Trigger,
  source: 'task' | 'calendar',
  moment: Moment,
): number | null {
  const at = Date.parse(moment.at)
  if (Number.isNaN(at)) return null
  if (t.source === 'task' && source === 'task' && t.when === moment.kind) {
    return at - t.before * 60_000
  }
  if (
    t.source === 'calendar' &&
    source === 'calendar' &&
    t.account !== undefined &&
    t.account === moment.account
  )
    return at - t.before * 60_000
  return null
}
