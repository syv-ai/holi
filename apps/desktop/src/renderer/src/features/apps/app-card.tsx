import { useEffect, useRef, useState, type ComponentType } from 'react'
import { ArrowRightIcon, FolderIcon, LockIcon, RefreshCwIcon, UsersIcon } from 'lucide-react'
import { isLocalOnlyPath } from '@holi/shared'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Skeleton } from '@/components/ui/skeleton'

type Description = { kind: 'loading' } | { kind: 'ready'; text: string | null } | { kind: 'error' }

function useDescription(
  describe: (() => Promise<string | null>) | undefined,
  stamp: string,
  visible: boolean,
): [Description, () => void] {
  const [state, setState] = useState<Description>(
    describe === undefined ? { kind: 'ready', text: null } : { kind: 'loading' },
  )
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (describe === undefined || !visible) return
    let live = true
    describe().then(
      (text) => live && setState({ kind: 'ready', text }),
      () => live && setState({ kind: 'error' }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, attempt, visible])
  return [
    state,
    () => {
      setState({ kind: 'loading' })
      setAttempt((n) => n + 1)
    },
  ]
}

type Preview = { kind: 'loading' } | { kind: 'ready'; url: string | null }

function usePreview(
  preview: (() => Promise<string | null>) | undefined,
  stamp: string,
  version: number,
  visible: boolean,
): Preview {
  const [state, setState] = useState<Preview>(
    preview === undefined ? { kind: 'ready', url: null } : { kind: 'loading' },
  )
  useEffect(() => {
    if (preview === undefined || !visible) return
    let live = true
    setState({ kind: 'loading' })
    preview().then(
      (url) => live && setState({ kind: 'ready', url }),
      () => live && setState({ kind: 'ready', url: null }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, version, visible])
  return state
}

export interface AppCardActions {
  onOpenBeside: () => void
  onAsk?: () => void
  onReveal: () => void
  onCopyPath: () => void
  onRefreshPreview?: () => void
  onArchive?: () => void
}

export function AppCard({
  path,
  name,
  icon: Icon,
  stamp,
  describe,
  preview: readPreview,
  previewVersion = 0,
  visible = true,
  archived = false,
  onOpen,
  actions,
}: {
  path: string
  name: string
  icon: ComponentType<{ className?: string }>
  stamp: string
  describe?: () => Promise<string | null>
  preview?: () => Promise<string | null>
  previewVersion?: number
  visible?: boolean
  archived?: boolean
  onOpen: () => void
  actions?: AppCardActions
}) {
  const [description, retry] = useDescription(describe, stamp, visible)
  const preview = usePreview(readPreview, stamp, previewVersion, visible)
  const leaving = useRef(false)
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => {
    if (!visible) setMenuOpen(false)
  }, [visible])
  const slash = path.lastIndexOf('/')
  const folder = slash === -1 ? null : path.slice(0, slash)
  const personal = isLocalOnlyPath(path)

  const card = (
    <Card className="w-full">
      <CardContent>
        <div className="flex flex-col gap-4">
          <div className="bg-muted relative flex h-48 w-full items-center justify-center overflow-hidden rounded-lg">
            {preview.kind === 'loading' ? (
              <Skeleton className="size-full" aria-label={`Loading the preview of ${name}`} />
            ) : preview.url !== null ? (
              <img
                src={preview.url}
                alt={`${name}, as it last looked`}
                className="size-full object-cover object-left-top"
              />
            ) : (
              <Icon className="text-muted-foreground size-12" />
            )}
          </div>

          <div className="flex items-center justify-between gap-5">
            <Badge variant="secondary">
              {personal ? <LockIcon aria-hidden="true" /> : <UsersIcon aria-hidden="true" />}
              {personal ? 'Personal' : 'Shared'}
            </Badge>
            <div className="flex min-w-0 items-center gap-1">
              <FolderIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="text-secondary-foreground truncate text-xs font-medium">
                {folder ?? 'Vault root'}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-0.5">
            <CardTitle>
              <span className="block truncate">{name}</span>
            </CardTitle>
            {description.kind === 'loading' ? (
              <div className="flex flex-col gap-1.5 py-0.5" aria-label="Loading the description">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ) : description.kind === 'error' ? (
              <div className="flex items-center justify-between gap-2">
                <p className="type-label">Couldn't read its description.</p>
                <Button variant="outline" size="sm" onClick={retry}>
                  <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                  Retry
                </Button>
              </div>
            ) : description.text === null ? (
              <p className="type-label">No description yet.</p>
            ) : (
              <p className="type-body line-clamp-3">{description.text}</p>
            )}
          </div>

          <Button onClick={onOpen} aria-label={`Open ${name}`}>
            Open
            <ArrowRightIcon aria-hidden="true" />
          </Button>
        </div>
      </CardContent>
    </Card>
  )

  if (actions === undefined) return card
  const away = (run: () => void) => () => {
    leaving.current = true
    run()
  }
  return (
    <ContextMenu open={visible && menuOpen} onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
      {visible ? (
        <ContextMenuContent
          className="w-56"
          aria-label={`${name} actions`}
          onCloseAutoFocus={(event) => {
            if (leaving.current || !visible) event.preventDefault()
            leaving.current = false
          }}
        >
          <ContextMenuItem onSelect={away(onOpen)}>Open</ContextMenuItem>
          <ContextMenuItem onSelect={away(actions.onOpenBeside)}>Open beside</ContextMenuItem>
          {actions.onAsk !== undefined ? (
            <ContextMenuItem onSelect={away(actions.onAsk)}>Ask about this app</ContextMenuItem>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={away(actions.onReveal)}>Reveal in Files</ContextMenuItem>
          <ContextMenuItem onSelect={actions.onCopyPath}>Copy path</ContextMenuItem>
          {actions.onRefreshPreview !== undefined ? (
            <ContextMenuItem onSelect={actions.onRefreshPreview}>Refresh preview</ContextMenuItem>
          ) : null}
          {actions.onArchive !== undefined ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={actions.onArchive}>
                {archived ? 'Unarchive' : 'Archive'}
              </ContextMenuItem>
            </>
          ) : null}
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  )
}

export function AppCardSkeleton() {
  return (
    <Card className="w-full" aria-hidden="true">
      <CardContent>
        <div className="flex flex-col gap-4">
          <Skeleton className="h-48 w-full" />
          <div className="flex items-center justify-between gap-5">
            <Skeleton className="h-5 w-20" />
            <Skeleton className="h-4 w-24" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-4 w-full" />
          </div>
          <Skeleton className="h-8 w-full" />
        </div>
      </CardContent>
    </Card>
  )
}
