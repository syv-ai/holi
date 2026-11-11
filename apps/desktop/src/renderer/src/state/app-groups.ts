/**
 * The open apps (docs/features/tabs-panes.md): the workspace's entries grouped
 * by the app each belongs to, so the dock shows Files once with every open
 * document inside it, not a tab per document.
 *
 * Derived from the workspace and never stored: an entry's app is read off its
 * key. Pure, as `shell-workspace.ts` is.
 */
import {
  closeEntry,
  entriesByRecency,
  entryId,
  isSplit,
  selectEntry,
  type ShellEntry,
  type ShellWorkspace,
} from './shell-workspace'
import type { AppMode } from './app-mode'
import { parseTabKey, tabKey } from './tab-descriptor'

/** Every open document. No tab key reads this way (`holi:` keys name a known
 *  kind), so an app's id never meets one by accident. */
export const FILES_APP = 'holi:app-group:files'
/** Every open session, and the Agents home. */
export const AGENTS_APP = 'holi:app-group:agents'

/**
 * The app an entry belongs to. Documents are Files, and so is a New tab (Files
 * with nothing chosen yet); sessions and their home are Agents; a surface's
 * tabs (the browser's pages, a reader's PDFs) are that surface. Everything
 * else is an app of its own under its own key: the board, Mail, Settings, a
 * vault app, a split.
 */
function appOf(entry: ShellEntry): string {
  if (isSplit(entry)) return entry.id
  const tab = parseTabKey(entry)
  // A key no kind parses is an app of its own, as every single view is.
  if (tab === null) return entry
  switch (tab.kind) {
    case 'doc':
    case 'new':
      return FILES_APP
    case 'session':
    case 'agents-home':
      return AGENTS_APP
    case 'surface':
      return tabKey({ kind: 'surface', surface: tab.surface })
    case 'vault-app':
    case 'board':
    case 'graph':
    case 'apps':
    case 'app':
    case 'settings':
      return entry
    default:
      // A new kind of tab says here which app it belongs to.
      return tab satisfies never
  }
}

export interface AppGroup {
  /** The app: `appOf` of every member. */
  id: string
  /** Its open entries' ids, in the workspace's order. */
  members: string[]
  /** The member it shows: the one in front, else the one last in front. */
  current: string
}

/** The workspace's entries as apps, each standing where its first entry does.
 * @public exported for its test */
export function groupApps(ws: ShellWorkspace): AppGroup[] {
  const byRecency = entriesByRecency(ws)
  const members = new Map<string, string[]>()
  for (const entry of ws.entries) {
    const app = appOf(entry)
    members.set(app, [...(members.get(app) ?? []), entryId(entry)])
  }
  return [...members].map(([id, ids]) => ({
    id,
    members: ids,
    current: byRecency.find((entry) => ids.includes(entry))!,
  }))
}

/**
 * Close an item as the dock shows it: the one in front hands over to the
 * next item of its own app, else the one before it, so closing one of two
 * files leaves the other in front. An app's last item hands over as
 * `closeEntry` does, to the entry beside it.
 */
export function closeInApp(ws: ShellWorkspace, id: string): ShellWorkspace {
  const closed = closeEntry(ws, id)
  if (ws.active !== id) return closed
  const { members } = groupApps(ws).find((group) => group.members.includes(id))!
  const at = members.indexOf(id)
  const heir = members[at + 1] ?? members[at - 1]
  return heir === undefined ? closed : selectEntry(closed, heir)
}

/**
 * Move a whole app along the dock: the app the entry `item` belongs to,
 * its entries kept in their order, to stand before the entry `before` (null
 * for the dock's end). The same workspace when nothing would move, as
 * every workspace function gives.
 */
export function moveApp(ws: ShellWorkspace, item: string, before: string | null): ShellWorkspace {
  const dragged = ws.entries.find((entry) => entryId(entry) === item)
  if (dragged === undefined) return ws
  const app = appOf(dragged)
  const moving = ws.entries.filter((entry) => appOf(entry) === app)
  if (moving.some((entry) => entryId(entry) === before)) return ws
  const rest = ws.entries.filter((entry) => appOf(entry) !== app)
  const found = rest.findIndex((entry) => entryId(entry) === before)
  const at = found === -1 ? rest.length : found
  const entries = [...rest.slice(0, at), ...moving, ...rest.slice(at)]
  return entries.every((entry, index) => entry === ws.entries[index]) ? ws : { ...ws, entries }
}

/**
 * The list the app of the view `tab` keeps beside it, in the sidebar: the
 * files for Files (and for an empty dock, which shows a New tab's view), the
 * Agents side for Agents. Null for an app that is its view alone.
 */
export function listOf(tab: string | null): AppMode | null {
  const app = tab === null ? FILES_APP : appOf(tab)
  return app === FILES_APP ? 'documents' : app === AGENTS_APP ? 'agents' : null
}

export interface DockApp {
  id: string
  /** Always in the dock, open or not, at its own place. */
  fixed: boolean
  /** Its open entries, or null while nothing of it is open. */
  group: AppGroup | null
}

/**
 * What the dock shows (docs/features/dock.md): the apps that are always
 * there (`fixed`, as app ids) and the ones a person keeps (`kept`, tab keys
 * that are an app of their own), each with what it has open; then every
 * other open app, in the workspace's order. A kept key inside another app (a
 * document, in Files) is a shortcut to that one item instead.
 */
export function dockApps(
  ws: ShellWorkspace,
  fixed: readonly string[],
  kept: readonly string[],
): { apps: DockApp[]; shortcuts: string[] } {
  const groups = groupApps(ws)
  const pinned = [...new Set([...fixed, ...kept.filter((key) => appOf(key) === key)])]
  return {
    apps: [
      ...pinned.map((id) => ({
        id,
        fixed: true,
        group: groups.find((group) => group.id === id) ?? null,
      })),
      ...groups
        .filter((group) => !pinned.includes(group.id))
        .map((group) => ({ id: group.id, fixed: false, group })),
    ],
    shortcuts: kept.filter((key) => appOf(key) !== key),
  }
}
