/**
 * Community plugins' renderer side (docs/features/community-plugins.md): a
 * file a running plugin opens shows in its tab, the settings tab installs and
 * switches them, and a vault that uses one this machine cannot run yet says
 * so under the file tree.
 */
import { atom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Calendar,
  Globe,
  Inbox,
  LayoutDashboard,
  Mail,
  Newspaper,
  Plug,
  Rss,
  Bookmark,
  Music,
  ChartNoAxesCombined,
  Puzzle,
  X,
} from 'lucide-react'
import { isPluginFolder, opensPath } from '@holi/shared'
import {
  activeRemoteAtom,
  openDialogAtom,
  openPathAtom,
  type PathClaim,
  type PluginStore,
  type RendererPlugin,
  type Surface,
} from '@/plugin-api'
import { Button } from '@/components/ui/button'
import type { SidebarApp } from '@/plugin-api'
import { Spinner } from '@/components/ui/spinner'
import { IconButton } from '@/composites/icon-button'
import { COMMUNITY_INFO } from '../info'
import { askToRun, installAndAsk, updatePlugin, type InstallFlow } from './install-flow'
import { PluginFrame } from './plugin-frame'
import { PluginsSettings } from './plugins-settings'
import { communityCap } from './community-cap'
import {
  dismissedNoticesAtom,
  followRows,
  refreshRows,
  rowsAtom,
  serversAtom,
  setupLogsAtom,
  updatesAtom,
  type PluginRow,
  type ServerState,
} from './state'

/** The surface a plugin's folder documents open in, one tab per folder. */
const SURFACE = 'plugin-document'

/** A folder document's name: without its suffix, as an app's is without
 *  `.app` and a note's without `.md`. */
const documentName = (path: string, suffix: string) =>
  path.slice(path.lastIndexOf('/') + 1).slice(0, -suffix.length)

/** The store, held while a vault is open, for row menu items, which are not
 *  given one. */
let openStore: PluginStore | null = null

/** One claim over every running plugin's files, and one per plugin that opens
 *  folders, which makes each such folder one document in the tree. */
const COMMUNITY_ICONS = {
  plug: Plug,
  rss: Rss,
  newspaper: Newspaper,
  'book-open': BookOpen,
  'layout-dashboard': LayoutDashboard,
  globe: Globe,
  inbox: Inbox,
  calendar: Calendar,
  mail: Mail,
  bookmark: Bookmark,
  music: Music,
  'chart-no-axes-combined': ChartNoAxesCombined,
} as const

const claimsAtom = atom((get): readonly PathClaim[] => {
  const running = (get(rowsAtom)?.rows ?? []).filter((r) => r.running)
  const files = running.filter((r) => r.opens.length > 0)
  const claims: PathClaim[] =
    files.length === 0
      ? []
      : [
          {
            match: (path) => files.some((r) => opensPath(r, path)),
            retainView: true,
            view: PluginFrame,
          },
        ]
  for (const row of running) {
    const folder = row.folder
    if (folder === undefined) continue
    claims.push({
      match: (path) => isPluginFolder(row, path),
      folder: { surface: SURFACE, entry: folder.entry },
      decorate: {
        icon: Puzzle,
        name: (path) => documentName(path, folder.suffix),
        suffix: () => folder.suffix,
      },
      rowMenu: [
        {
          // The live document is the default; its source is one click away.
          label: `Open ${folder.entry} as Text`,
          run: ({ path }) => openStore?.set(openPathAtom, `${path}/${folder.entry}`, 'pinned'),
        },
      ],
    })
  }
  return claims
})

/** A folder document's tab: the plugin's server for it. */
const sidebarViews = new Map<string, Pick<SidebarApp, 'render' | 'visible'>>()
const sidebarAppsAtom = atom((get): readonly SidebarApp[] => {
  const read = get(rowsAtom)
  const rows = read?.remote === get(activeRemoteAtom) ? read.rows : []
  return rows.flatMap((row, order) => {
    if (row.sidebar === undefined) return []
    const Icon = COMMUNITY_ICONS[row.sidebar.icon as keyof typeof COMMUNITY_ICONS]
    if (Icon === undefined) return []
    let view = sidebarViews.get(row.id)
    if (!view) {
      const id = row.id
      view = {
        render: ({ visible }) => <PluginSidebarView id={id} visible={visible ?? true} />,
        visible: atom((get) => {
          const read = get(rowsAtom)
          return (
            read?.remote === get(activeRemoteAtom) &&
            read.rows.some((row) => row.id === id && row.running)
          )
        }),
      }
      sidebarViews.set(id, view)
    }
    return [
      {
        id: `community-${row.id}`,
        label: row.sidebar.label,
        icon: Icon,
        order: 100 + order,
        ...view,
        keepMounted: true,
      },
    ]
  })
})

function PluginSidebarView({ id, visible }: { id: string; visible: boolean }) {
  return <PluginFrame sidebarId={id} visible={visible} />
}

const DOCUMENT_SURFACE: Surface = {
  kind: SURFACE,
  label: (id) =>
    id === undefined ? 'Document' : id.slice(id.lastIndexOf('/') + 1).replace(/\.[^.]+$/, ''),
  icon: Puzzle,
  render: ({ id, visible }) =>
    id === undefined ? null : <PluginFrame path={id} visible={visible} />,
  keepMounted: true,
  unlisted: true,
}

/** Plugins the vault turns on that cannot run here yet, less those whose
 *  notice this machine dismissed for the vault. */
const waitingAtom = atom((get): readonly PluginRow[] => {
  const read = get(rowsAtom)
  if (read === null) return []
  const dismissed = get(dismissedNoticesAtom)[read.remote] ?? []
  return read.rows.filter((r) => r.on && r.status !== 'ready' && !dismissed.includes(r.id))
})

/** Plugins the vault runs here whose readiness check fails. */
const notWorkingAtom = atom((get): readonly PluginRow[] =>
  (get(rowsAtom)?.rows ?? []).filter((r) => r.running && r.check?.ok === false),
)

/** Plugins the vault runs here that have a newer release, with it. */
const updatableAtom = atom((get): readonly { row: PluginRow; version: string }[] => {
  const updates = get(updatesAtom)
  return (get(rowsAtom)?.rows ?? []).flatMap((row) =>
    row.on && row.status === 'ready' && updates[row.id] !== undefined
      ? [{ row, version: updates[row.id]! }]
      : [],
  )
})

/**
 * The notice a vault's plugins raise under the file tree, one line per plugin
 * and its next step: one this machine cannot run yet, one whose readiness
 * check fails, with the plugin's hint, and one with a newer release. It stays
 * until acted on, as Holi's own update offer does, since a passing toast could
 * be missed. Never an install by itself; the dialog asks. The first kind can
 * be dismissed for this vault on this machine: the person may not want the
 * plugin here, and Settings still installs it.
 */
function BusyLabel({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <span className="relative">
      <span className={busy ? 'opacity-0' : undefined}>{children}</span>
      {busy && (
        <span className="absolute inset-0 grid place-items-center" aria-hidden="true">
          <Spinner />
        </span>
      )}
    </span>
  )
}

function WaitingNotice(): React.JSX.Element | null {
  const waiting = useAtomValue(waitingAtom)
  const notWorking = useAtomValue(notWorkingAtom)
  const updatable = useAtomValue(updatableAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const read = useAtomValue(rowsAtom)
  const store = useStore()
  const openDialog = useSetAtom(openDialogAtom)
  const setDismissed = useSetAtom(dismissedNoticesAtom)
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState<string | null>(null)
  const [acting, setActing] = useState<string | null>(null)
  const actionLock = useRef(false)
  // A plugin ready in the vault owes no dismissal: drop it, so a later pin
  // this machine cannot run yet raises its line again.
  useEffect(() => {
    if (read === null) return
    const ready = (id: string) => read.rows.some((r) => r.id === id && r.status === 'ready')
    setDismissed((all) =>
      all[read.remote]?.some(ready)
        ? { ...all, [read.remote]: all[read.remote]!.filter((id) => !ready(id)) }
        : all,
    )
  }, [read, setDismissed])
  if (
    (waiting.length === 0 && notWorking.length === 0 && updatable.length === 0) ||
    remote === null
  )
    return null
  const flow: InstallFlow = {
    remote,
    store,
    openDialog: (render) => openDialog({ id: 'plugin', size: 'md', render }),
  }
  const next = async (row: PluginRow) => {
    setError(null)
    if (row.pin !== null && (row.status === 'not-installed' || row.status === 'pin-differs'))
      setError(
        await installAndAsk(flow, {
          repo: row.pin.repo,
          path: row.pin.path,
          version: row.pin.version,
          id: row.id,
        }),
      )
    else askToRun(flow, row)
  }
  // Under the rows' vault, the key `waitingAtom` reads: the active remote can
  // run ahead of them for a moment after a vault switch.
  const dismiss = (row: PluginRow) => {
    if (read === null) return
    setDismissed((all) => ({ ...all, [read.remote]: [...(all[read.remote] ?? []), row.id] }))
  }
  const runAction = async (id: string, action: () => Promise<unknown>) => {
    if (actionLock.current) return
    actionLock.current = true
    setActing(id)
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      actionLock.current = false
      setActing(null)
    }
  }
  const checkAgain = async (row: PluginRow) => {
    setError(null)
    setChecking(row.id)
    try {
      await communityCap.check(remote, { id: row.id })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setChecking(null)
      await refreshRows(remote, store)
    }
  }
  return (
    <div className="grid gap-1.5 px-3 py-2 type-caption">
      {waiting.map((row) => (
        <div key={row.id} className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-pretty break-words">
            This vault uses <span className="text-foreground">{row.name}</span>
            {row.pin !== null && <> {row.pin.version}</>}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {(row.pin !== null || row.install !== null) && (
              <Button
                size="xs"
                variant="secondary"
                disabled={acting !== null}
                aria-label={row.status === 'not-installed' ? 'Install…' : 'Set up…'}
                onClick={() => void runAction(row.id, () => next(row))}
              >
                <BusyLabel busy={acting === row.id}>
                  {row.status === 'not-installed' ? 'Install…' : 'Set up…'}
                </BusyLabel>
              </Button>
            )}
            <IconButton
              label={`Dismiss ${row.name}`}
              tooltip="Dismiss on this machine. Settings can still install it."
              size="icon-xs"
              onClick={() => dismiss(row)}
            >
              <X />
            </IconButton>
          </div>
        </div>
      ))}
      {notWorking.map((row) => (
        <div key={row.id} className="flex items-center justify-between gap-2">
          <span className="min-w-0">
            <span className="text-foreground">{row.name}</span>:{' '}
            {row.check?.ok === false && row.check.hint}
          </span>
          <Button
            size="xs"
            variant="secondary"
            disabled={checking === row.id}
            onClick={() => void checkAgain(row)}
          >
            Check again
          </Button>
        </div>
      ))}
      {updatable.map(({ row, version }) => (
        <div key={row.id} className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-pretty break-words">
            <span className="text-foreground">{row.name}</span> {version} is available
          </span>
          <Button
            size="xs"
            variant="secondary"
            disabled={acting !== null}
            aria-label="Update…"
            onClick={() =>
              void runAction(row.id, async () => setError(await updatePlugin(flow, row, version)))
            }
          >
            <BusyLabel busy={acting === row.id}>Update…</BusyLabel>
          </Button>
        </div>
      ))}
      {error !== null && (
        <p role="alert" className="text-pretty break-words text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export const communityRenderer: RendererPlugin = {
  info: COMMUNITY_INFO,
  claims: claimsAtom,
  sidebarApps: sidebarAppsAtom,
  surfaces: [DOCUMENT_SURFACE],
  sidebarSection: WaitingNotice,
  settingsSections: [
    {
      id: 'community-plugins',
      label: 'Community plugins',
      within: 'plugins',
      headings: [],
      files: ['.holi/plugins'],
      Component: PluginsSettings,
    },
  ],
  vault: (remote, store) => {
    openStore = store
    const stop = followRows(remote, store)
    return () => {
      stop()
      openStore = null
    }
  },
  events: {
    server: ({ remote, payload }, store) => {
      if (remote !== store.get(activeRemoteAtom)) return
      const { id, path, sidebar, state } = payload as {
        id?: string
        path?: string
        sidebar?: boolean
        state: ServerState
      }
      const key = sidebar ? `\0sidebar\0${id}` : path!
      store.set(serversAtom, (all) => ({ ...all, [key]: state }))
    },
    'setup-log': ({ remote, payload }, store) => {
      if (remote !== store.get(activeRemoteAtom)) return
      const { id, line } = payload as { id: string; line: string | null }
      store.set(setupLogsAtom, (all) => ({
        ...all,
        // A null line is setup beginning: its output starts over.
        [id]: line === null ? [] : [...(all[id] ?? []), line].slice(-500),
      }))
    },
    // Main linked the agent's commands again: the rows say what it refused.
    commands: ({ remote }, store) => {
      if (remote !== store.get(activeRemoteAtom)) return
      void refreshRows(remote, store)
    },
    // Main asked plugins' readiness checks: the rows carry the answers.
    check: ({ remote }, store) => {
      if (remote !== store.get(activeRemoteAtom)) return
      void refreshRows(remote, store)
    },
  },
}
