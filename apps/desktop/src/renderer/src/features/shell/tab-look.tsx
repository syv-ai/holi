import { atom, useAtomValue } from 'jotai'
import { DEFAULT_HOLI_COLOUR } from '@holi/shared'
import { useCallback, type ReactNode } from 'react'
import {
  AppWindowIcon,
  BotIcon,
  FilesIcon,
  FileTextIcon,
  LayoutGridIcon,
  SettingsIcon,
  SquareKanbanIcon,
  WaypointsIcon,
  SquarePenIcon,
  ZapIcon,
} from 'lucide-react'

import { AgentMark, FolderDocumentMark } from '@/composites/marks'
import { PixelPersona } from '@/composites/pixel-persona/pixel-persona'
import type { AgentsTabLook } from '@/plugin-api'
import { AGENTS_APP, FILES_APP, type AppGroup } from '@/state/app-groups'
import { changedDocsAtom } from '@/state/doc-changes'
import { folderClaimsAtom, runningPluginsAtom, surfacesAtom } from '@/state/plugins'
import { parseTabKey } from '@/state/tab-descriptor'
import { cn } from '@/lib/cn'
import type { IconGlyph } from '@/lib/icon-glyph'
import { basename } from '@/lib/tree-paths'

import { useLauncherApps } from '@/hooks/use-launcher-apps'

export type HeaderTab = {
  id: string
  title: string
  /** A view's own glyph (Settings' cog); a page when absent. */
  icon?: IconGlyph
  /** Drawn in place of the glyph: a session's Claude mark or Holi face. */
  mark?: ReactNode
  /** A session's state, or a document's Updated: a dot on the item's mark,
   *  or before its title where it has none. */
  status?: 'working' | 'needs-you' | 'done' | 'updated'
}

/** The dot each state is drawn as. Working pulses, and holds still under
 *  reduced motion. */
const STATUS_DOT: Record<NonNullable<HeaderTab['status']>, string> = {
  working: 'bg-info animate-pulse motion-reduce:animate-none',
  'needs-you': 'bg-warning',
  done: 'bg-success',
  updated: 'bg-primary',
}

/** An item's state as a dot: what a session is doing, or that a document
 *  changed while another was in front. Said in the item's own label, so
 *  hidden from the reader here. */
export function StatusDot({
  status,
  className,
}: {
  status: NonNullable<HeaderTab['status']>
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT[status], className)}
    />
  )
}

/** A tab's mark, with its state as a dot on its corner (`dot`). */
export function TabMark({ tab, dot = true }: { tab: HeaderTab; dot?: boolean }) {
  const Glyph = tab.icon ?? FileTextIcon
  return (
    <span className="relative flex shrink-0 items-center">
      {tab.mark ?? <Glyph aria-hidden={true} />}
      {dot && tab.status !== undefined ? (
        <StatusDot
          status={tab.status}
          className="ring-background absolute -end-0.5 -top-0.5 ring-2"
        />
      ) : null}
    </span>
  )
}

type LookUp = (selection: { owner: string; id: string }) => AgentsTabLook | undefined

const NO_LOOKS = atom<LookUp>(() => () => undefined)

/** A file's name as its tab says it, as the files list shows it: without its
 *  folders or its extension. */
function fileTitle(path: string): string {
  return basename(path).replace(/(?<=.)\.[^./]+$/, '')
}

/** A session's mark: the Holi's face when one ran it, the automation's
 *  bolt, else its agent's (Claude's, OpenAI's for Codex), as the session
 *  list draws them. */
function SessionMark({ look }: { look: AgentsTabLook | undefined }) {
  const by = look?.by
  if (by?.kind === 'holi' && by.mascot !== undefined) {
    return (
      <PixelPersona
        name={by.mascot}
        color={by.color ?? DEFAULT_HOLI_COLOUR}
        status={look?.state === 'done' ? 'idle' : look?.state}
        still
        className="size-4 shrink-0"
      />
    )
  }
  if (by !== undefined) {
    return (
      <ZapIcon aria-hidden="true" className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    )
  }
  return <AgentMark agent={look?.agent} className="size-4" />
}

/** How each tab looks in a strip: its title, its mark, and its state: a
 *  session's, or Updated for a document that changed while hidden. */
export function useTabLook(): (key: string) => HeaderTab {
  const apps = useLauncherApps()
  const surfaces = useAtomValue(surfacesAtom)
  const folderClaims = useAtomValue(folderClaimsAtom)
  const looksAtom =
    useAtomValue(runningPluginsAtom).find((plugin) => plugin.agentsMode)?.agentsMode?.tabLook ??
    NO_LOOKS
  const lookUp = useAtomValue(looksAtom)
  const changedDocs = useAtomValue(changedDocsAtom)
  return useCallback(
    (key: string): HeaderTab => {
      const tab = parseTabKey(key)
      switch (tab?.kind) {
        case 'doc':
          return {
            id: key,
            title: fileTitle(tab.path),
            icon: FileTextIcon,
            ...(changedDocs.has(tab.path) ? { status: 'updated' as const } : {}),
          }
        case 'vault-app':
          return {
            id: key,
            title: fileTitle(tab.path),
            mark: <FolderDocumentMark name={basename(tab.path)} />,
          }
        case 'board':
          return { id: key, title: 'Board', icon: SquareKanbanIcon }
        case 'graph':
          return { id: key, title: 'Graph', icon: WaypointsIcon }
        case 'apps':
          return { id: key, title: 'Apps', icon: LayoutGridIcon }
        case 'surface': {
          const surface = surfaces.get(tab.surface)
          const label = surface?.label
          // A folder document's tab (a deck, an app) holds its path as the
          // id, and shows the glyph its row in the tree does.
          const path =
            tab.id !== undefined && folderClaims.some((c) => c.folder.surface === tab.surface)
              ? tab.id
              : null
          return {
            id: key,
            title: typeof label === 'function' ? label(tab.id) : (label ?? tab.surface),
            icon: surface?.icon ?? AppWindowIcon,
            ...(path === null ? {} : { mark: <FolderDocumentMark name={basename(path)} /> }),
          }
        }
        case 'new':
          return { id: key, title: 'New tab' }
        case 'agents-home':
          return { id: key, title: 'New session', icon: SquarePenIcon }
        case 'settings':
          return { id: key, title: 'Settings', icon: SettingsIcon }
        case 'app': {
          const app = apps.find((candidate) => candidate.id === tab.id)
          return { id: key, title: app?.label ?? tab.id, icon: app?.icon }
        }
        case 'session': {
          const look = lookUp({ owner: tab.owner, id: tab.id })
          return {
            id: key,
            title: look?.title ?? 'Session',
            ...(look?.icon === undefined
              ? { mark: <SessionMark look={look} /> }
              : { icon: look.icon }),
            ...(look === undefined || look.state === 'idle' ? {} : { status: look.state }),
          }
        }
        default:
          return { id: key, title: key }
      }
    },
    [apps, surfaces, folderClaims, lookUp, changedDocs],
  )
}

/** A group's state is its most pressing member's: the lowest here. */
const URGENCY: Record<NonNullable<HeaderTab['status']>, number> = {
  'needs-you': 0,
  working: 1,
  done: 2,
  updated: 3,
}

/**
 * How each app looks in the dock: its name and mark, and the most pressing
 * state among its open items. An app that is one view (the board, Mail, a
 * vault app) looks as that view does.
 */
export function useAppLook(): (group: Pick<AppGroup, 'id' | 'members'>) => HeaderTab {
  const look = useTabLook()
  return useCallback(
    (group: Pick<AppGroup, 'id' | 'members'>): HeaderTab => {
      const status = group.members
        .map((member) => look(member).status)
        .filter((state) => state !== undefined)
        .sort((a, b) => URGENCY[a] - URGENCY[b])[0]
      const named = (title: string, icon: HeaderTab['icon']): HeaderTab => ({
        id: group.id,
        title,
        icon,
        ...(status === undefined ? {} : { status }),
      })
      if (group.id === FILES_APP) return named('Files', FilesIcon)
      if (group.id === AGENTS_APP) return named('Agents', BotIcon)
      // A surface's app is its key without a page, and every other app is
      // the one view it holds: both look as that key does.
      return { ...look(group.id), ...(status === undefined ? {} : { status }) }
    },
    [look],
  )
}
