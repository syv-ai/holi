/**
 * The agent inbox of one vault (docs/features/agent-inbox.md): what the agent
 * (`holi agent notify`) and Holi (a session that needs you) want the person
 * to see, kept in `.holi/state/inbox.local.json` on this machine.
 *
 * Every notice that is not a repeat becomes an entry; it is a native banner
 * too only while no Holi window has focus and no banner went up in the last
 * `BANNER_GAP_MS` (`rules.ts`). Clicking the banner opens the entry, as
 * clicking it in the inbox does. The whole inbox is told to the renderer as
 * the agent's `inbox` event on every change.
 *
 * No Electron import: this loads under plain Node like the rest of the plugin.
 */
import { randomUUID } from 'node:crypto'
import {
  JsonFileUpdateCancelledError,
  type JsonFileStore,
  type Notice,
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
  store: JsonFileStore<InboxFile>
  /** A native banner, raised only while no Holi window has focus. */
  notify(notice: Notice): boolean
  /** Tell the renderer the inbox. */
  changed(view: InboxView): void
  now?: () => Date
  enabled?: () => boolean | Promise<boolean>
}

export type RaiseResult = 'repeat' | 'banner' | 'inbox' | 'disabled'

export interface Inbox {
  raise(notice: InboxNotice): Promise<RaiseResult>
  view(): Promise<InboxView>
  dismiss(id: string): Promise<InboxView>
  /** The person looked: everything in it is read. */
  seen(): Promise<InboxView>
}

export function createInbox(deps: InboxDeps): Inbox {
  const now = deps.now ?? (() => new Date())
  /** When the last banner went up, epoch ms. Per run of Holi: a restart may
   *  show one banner sooner than the gap. */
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
      // Decided inside the queued update, against the file as it is then.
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
