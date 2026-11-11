/**
 * The open apps (docs/features/tabs-panes.md): the strip's entries grouped by
 * the app each belongs to, so the strip shows Files once with every open
 * document inside it, not a tab per document.
 *
 * Derived from the workspace and never stored: an entry's app is read off its
 * key. Pure, as `shell-workspace.ts` is.
 */
import {
  entriesByRecency,
  entryId,
  isSplit,
  type ShellEntry,
  type ShellWorkspace,
} from './shell-workspace'
import { parseTabKey, tabKey } from './tab-descriptor'

/** Every open document. No tab key reads this way (`holi:` keys name a known
 *  kind), so an app's id never meets one by accident. */
export const FILES_APP = 'holi:app-group:files'
/** Every open session, and the Agents home. */
export const AGENTS_APP = 'holi:app-group:agents'
/** Every New tab. */
export const NEW_APP = 'holi:app-group:new'

/**
 * The app an entry belongs to. Documents are Files, sessions and their home
 * are Agents, a surface's tabs (the browser's pages, a reader's PDFs) are
 * that surface, and New tabs are one. Everything else is an app of its own
 * under its own key: the board, Mail, Settings, a vault app, a split.
 */
export function appOf(entry: ShellEntry): string {
  if (isSplit(entry)) return entry.id
  const tab = parseTabKey(entry)
  switch (tab?.kind) {
    case 'doc':
      return FILES_APP
    case 'session':
    case 'agents-home':
      return AGENTS_APP
    case 'surface':
      return tabKey({ kind: 'surface', surface: tab.surface })
    case 'new':
      return NEW_APP
    default:
      return entry
  }
}

export interface AppGroup {
  /** The app: `appOf` of every member. */
  id: string
  /** Its open entries' ids, in the strip's order. */
  members: string[]
  /** The member it shows: the one in front, else the one last in front. */
  current: string
}

/** The strip's entries as apps, each standing where its first entry does. */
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
