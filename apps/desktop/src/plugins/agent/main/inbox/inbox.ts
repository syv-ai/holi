import { randomUUID } from 'node:crypto'
import {
  JsonFileUpdateCancelledError,
  type Notice,
  type StateFileStore,
} from '../../../../main/plugin-api'
import {
  admit,
  viewOf,
  withEntry,
  withoutEntry,
  type InboxEntry,
  type InboxFile,
  type InboxNotice,
  type InboxView,
} from './rules'

export interface InboxDeps {
  store: StateFileStore<InboxFile>
  notify(notice: Notice): boolean
  changed(view: InboxView): void
  now?: () => Date
  enabled?: () => boolean | Promise<boolean>
}

export type RaiseResult = 'repeat' | 'banner' | 'inbox' | 'disabled'

export interface Inbox {
  raise(notice: InboxNotice): Promise<RaiseResult>
  view(): Promise<InboxView>
  dismiss(id: string): Promise<InboxView>
  seen(): Promise<InboxView>
}

export function createInbox(deps: InboxDeps): Inbox {
  const now = deps.now ?? (() => new Date())
  let lastBanner: number | null = null

  const enabled = async (): Promise<boolean> => (await deps.enabled?.()) ?? true
  const empty = (): InboxView => ({ entries: [], unread: 0 })
  const change = async (edit: (file: InboxFile) => InboxFile): Promise<InboxView> => {
    if (!(await enabled())) return empty()
    const file = await deps.store.update(edit, enabled)
    if (!(await enabled())) return empty()
    const view = viewOf(file)
    deps.changed(view)
    return view
  }

  return {
    async raise(notice) {
      if (!(await enabled())) return 'disabled'
      const at = now()
      const outcome: { entry: InboxEntry | null; banner: boolean } = { entry: null, banner: false }
      const file = await deps.store.read()
      if (!(await enabled())) return 'disabled'
      if (admit(file, notice, at.getTime(), lastBanner).kind === 'repeat') return 'repeat'
      try {
        await change((current) => {
          const decision = admit(current, notice, at.getTime(), lastBanner)
          if (decision.kind === 'repeat') return current
          outcome.entry = { id: randomUUID(), at: at.toISOString(), ...notice }
          outcome.banner = decision.banner
          return withEntry(current, outcome.entry)
        })
      } catch (error) {
        if (error instanceof JsonFileUpdateCancelledError) return 'disabled'
        throw error
      }
      const { entry, banner } = outcome
      if (!(await enabled())) return 'disabled'
      if (entry === null) return 'repeat'
      if (!banner) return 'inbox'
      const shown = deps.notify({
        title: entry.title,
        body: entry.line,
        navigate: { name: 'inbox-open', payload: entry },
      })
      if (!shown) return 'inbox'
      lastBanner = at.getTime()
      return 'banner'
    },
    view: async () => {
      if (!(await enabled())) return empty()
      const file = await deps.store.read()
      return (await enabled()) ? viewOf(file) : empty()
    },
    dismiss: (id) =>
      change((file) => withoutEntry(file, id)).catch((error: unknown) => {
        if (error instanceof JsonFileUpdateCancelledError) return empty()
        throw error
      }),
    seen: () =>
      change((file) => ({ ...file, seen: now().toISOString() })).catch((error: unknown) => {
        if (error instanceof JsonFileUpdateCancelledError) return empty()
        throw error
      }),
  }
}
