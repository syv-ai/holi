import { useAtomValue } from 'jotai'
import { registerAsyncHostHintAdapter } from '@/plugin-api'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  EllipsisVerticalIcon,
  ExternalLinkIcon,
  GlobeIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { IconButton } from '@/composites/icon-button'
import { useShortcutLabel } from '@/composites/shortcut-keys'
import { activeRemoteAtom, openExternal, vimCodeEditingAtom } from '@/plugin-api'
import { addressFor, type PageInfo } from '../shared/page'
import { stepZoom, zoomPercent, type ZoomStep } from '../shared/zoom'
import { browserCap } from './browser-cap'
import { createBrowserHintAdapter } from './browser-hints'
import { addressAskAtom, BROWSER, pagesAtom, vimModesAtom } from './state'

const OVERLAY =
  '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [data-slot$="-overlay"]'

const STILL_MS = 120
let vimRequestSequence = 0

interface Box {
  x: number
  y: number
  width: number
  height: number
}

const sameBox = (a: Box | null, b: Box | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height)

function overlaid(box: Box): boolean {
  for (const el of document.body.children) {
    if (!el.matches(OVERLAY)) continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (
      r.left < box.x + box.width &&
      r.right > box.x &&
      r.top < box.y + box.height &&
      r.bottom > box.y
    ) {
      return true
    }
  }
  return false
}

function place(remote: string, id: string, rect: Box | null): void {
  window.holi.plugin.send(BROWSER, { remote, name: 'place', payload: { id, rect } })
}

function usePlacement(
  remote: string | null,
  id: string | undefined,
  on: boolean,
  host: React.RefObject<HTMLDivElement | null>,
): string | null {
  const [still, setStill] = useState<string | null>(null)
  useEffect(() => {
    if (!on || remote === null || id === undefined) return
    let frame = 0
    let sent: Box | null = null
    let covered = false
    let asking = 0
    const tick = (): void => {
      frame = requestAnimationFrame(tick)
      const el = host.current
      if (el === null) return
      const r = el.getBoundingClientRect()
      const box: Box | null =
        r.width < 1 || r.height < 1
          ? null
          : { x: r.left, y: r.top, width: r.width, height: r.height }
      const over = box !== null && overlaid(box)
      if (over && !covered) {
        covered = true
        const ask = ++asking
        const aside = (): void => {
          if (ask !== asking || !covered) return
          sent = null
          place(remote, id, null)
        }
        const late = setTimeout(aside, STILL_MS)
        void browserCap
          .still(remote, { tab: id })
          .then((image) => {
            if (ask === asking && covered) setStill(image)
          })
          .catch(() => {})
          .finally(() => {
            clearTimeout(late)
            aside()
          })
        return
      }
      if (over) return
      if (covered) {
        covered = false
        asking++
        setStill(null)
      }
      if (!sameBox(box, sent)) {
        sent = box
        place(remote, id, box)
      }
    }
    tick()
    return () => {
      cancelAnimationFrame(frame)
      asking++
      setStill(null)
      place(remote, id, null)
    }
  }, [on, remote, id, host])
  return still
}

function ZoomMenu({ remote }: { remote: string }) {
  const [zoom, setZoom] = useState<number | null>(null)
  const zoomInKeys = useShortcutLabel(['mod', '+'])
  const zoomOutKeys = useShortcutLabel(['mod', '-'])
  const actualSizeKeys = useShortcutLabel(['mod', '0'])
  const zoomBy = (step?: ZoomStep): void =>
    void browserCap
      .zoom(remote, step === undefined ? {} : { step })
      .then(({ factor }) => setZoom(factor))
      .catch(() => {})
  const stays = (step: ZoomStep): boolean => zoom !== null && stepZoom(zoom, step) === zoom
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) zoomBy()
      }}
    >
      <DropdownMenuTrigger asChild>
        <IconButton type="button" label="More">
          <EllipsisVerticalIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>
          {zoom === null ? 'Zoom' : `Zoom ${zoomPercent(zoom)}`}
        </DropdownMenuLabel>
        <DropdownMenuItem disabled={stays('in')} onSelect={() => zoomBy('in')}>
          Zoom in
          <DropdownMenuShortcut>{zoomInKeys}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={stays('out')} onSelect={() => zoomBy('out')}>
          Zoom out
          <DropdownMenuShortcut>{zoomOutKeys}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={stays('reset')} onSelect={() => zoomBy('reset')}>
          Actual size
          <DropdownMenuShortcut>{actualSizeKeys}</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SiteMark({ page }: { page: PageInfo | undefined }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (page?.loading) return <Spinner className="size-4" />
  const icon = page?.favicon ?? null
  if (icon === null || failed === icon) return <GlobeIcon aria-hidden="true" />
  return (
    <img
      src={icon}
      alt=""
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed(icon)}
      className="size-4 rounded-sm"
    />
  )
}

export function BrowserSurface({ id, visible }: { id?: string; visible: boolean }) {
  const remote = useAtomValue(activeRemoteAtom)
  const page = useAtomValue(pagesAtom).find((p) => p.id === id)
  const ask = useAtomValue(addressAskAtom)
  const vimEnabled = useAtomValue(vimCodeEditingAtom)
  const vimMode = useAtomValue(vimModesAtom)[id ?? '']
  const host = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [typed, setTyped] = useState<string | null>(null)
  const [overlayRevision, setOverlayRevision] = useState(0)
  const configuredVim = useRef('')
  const showsPage = page !== undefined && page.url !== '' && page.error === null
  const vimPageReady = showsPage && page?.loading === false
  const still = usePlacement(remote, id, visible && showsPage, host)
  const ownershipRef = useRef({ remote, id, visible, vimEnabled, vimPageReady, vimMode, page })
  ownershipRef.current = { remote, id, visible, vimEnabled, vimPageReady, vimMode, page }
  const pane = host.current?.closest<HTMLElement>('[data-pane]') ?? null
  const paneRef = useRef(pane)
  paneRef.current = pane
  const overlayEpoch = useRef(0)
  const vimNonce = vimMode?.nonce
  const vimAttachment = vimMode?.attachment
  const pageUrl = page?.url
  const pageError = page?.error
  const ownsHints =
    remote !== null &&
    id !== undefined &&
    visible &&
    vimEnabled &&
    vimPageReady &&
    vimNonce !== undefined &&
    vimAttachment !== undefined
  const ownershipKey = [
    remote,
    id,
    vimNonce,
    vimAttachment,
    String(visible),
    String(vimEnabled),
    String(vimPageReady),
    pageUrl,
    pageError ? `${pageError.url}:${pageError.description}` : '',
  ].join('\\u0000')

  useLayoutEffect(() => {
    const owner = host.current
    const pane = owner?.closest<HTMLElement>('[data-pane]') ?? null
    if (!ownsHints || remote === null || id === undefined || owner === null || pane === null) return
    paneRef.current = pane
    let active = true
    const bounds = owner.getBoundingClientRect()
    let overlayPresent =
      bounds.width > 0 &&
      bounds.height > 0 &&
      overlaid({ x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height })
    const adapterOverlayEpoch = overlayEpoch.current
    const overlayObserver = new MutationObserver(() => {
      const rect = owner.getBoundingClientRect()
      const present =
        rect.width > 0 &&
        rect.height > 0 &&
        overlaid({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
      if (present !== overlayPresent) {
        if (present) overlayEpoch.current++
        overlayPresent = present
        setOverlayRevision((revision) => revision + 1)
      }
    })
    overlayObserver.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
      attributeFilter: ['class', 'style', 'role', 'data-slot'],
    })
    const adapterNonce = vimNonce!
    const adapterAttachment = vimAttachment!
    const adapter = createBrowserHintAdapter({
      remote,
      tab: id,
      nonce: adapterNonce,
      attachment: adapterAttachment,
      ownerElement: owner,
      current: () => {
        const live = ownershipRef.current
        const livePane = owner.closest<HTMLElement>('[data-pane]')
        const bounds = owner.getBoundingClientRect()
        return (
          active &&
          overlayEpoch.current === adapterOverlayEpoch &&
          live.remote === remote &&
          live.id === id &&
          live.visible &&
          live.vimEnabled &&
          live.vimPageReady &&
          live.vimMode?.nonce === adapterNonce &&
          live.vimMode?.attachment === adapterAttachment &&
          live.page?.id === id &&
          live.page.url !== '' &&
          live.page.error === null &&
          owner.isConnected &&
          livePane === paneRef.current &&
          livePane === pane &&
          bounds.width > 0 &&
          bounds.height > 0 &&
          !overlaid({ x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height })
        )
      },
    })
    const unregister = registerAsyncHostHintAdapter(owner, adapter)
    return () => {
      active = false
      overlayObserver.disconnect()
      unregister()
      adapter.dispose()
    }
  }, [ownershipKey, ownsHints, remote, id, vimNonce, vimAttachment, overlayRevision])

  useEffect(() => {
    if (remote === null || id === undefined || vimMode === undefined) return
    const enabled = vimEnabled && visible && vimPageReady
    const key = `${remote}:${id}:${vimMode.nonce}:${vimMode.attachment}:${enabled}`
    if (configuredVim.current === key) return
    configuredVim.current = key
    window.holi.plugin.send(BROWSER, {
      remote,
      name: 'vim-config',
      payload: {
        id,
        nonce: vimMode.nonce,
        attachment: vimMode.attachment,
        enabled,
        revision: ++vimRequestSequence,
      },
    })
  }, [id, remote, vimEnabled, vimMode, visible, vimPageReady])

  useEffect(() => {
    if (ask === null || ask.id !== id || !visible) return
    input.current?.focus()
    input.current?.select()
  }, [ask, id, visible])

  const blank = page !== undefined && page.url === ''
  useEffect(() => {
    if (visible && blank) input.current?.focus()
  }, [visible, blank])

  if (id === undefined || remote === null) return null
  const tab = { tab: id }
  const run = (call: Promise<unknown>): void => void call.catch(() => {})

  const go = (): void => {
    const url = addressFor(typed ?? page?.url ?? '')
    if (url === null) return
    setTyped(null)
    input.current?.blur()
    run(browserCap.open(remote, { ...tab, url }))
  }

  return (
    <div className="bg-background flex h-full min-h-0 flex-col" data-browser-tab={id}>
      <div className="flex items-center gap-1 border-b px-2 py-1.5">
        <IconButton
          type="button"
          label="Back"
          disabled={!page?.canGoBack}
          onClick={() => run(browserCap.back(remote, tab))}
        >
          <ArrowLeftIcon />
        </IconButton>
        <IconButton
          type="button"
          label="Forward"
          disabled={!page?.canGoForward}
          onClick={() => run(browserCap.forward(remote, tab))}
        >
          <ArrowRightIcon />
        </IconButton>
        {page?.loading ? (
          <IconButton type="button" label="Stop" onClick={() => run(browserCap.stop(remote, tab))}>
            <XIcon />
          </IconButton>
        ) : (
          <IconButton
            type="button"
            label="Reload"
            disabled={page === undefined || page.url === ''}
            onClick={() => run(browserCap.reload(remote, tab))}
          >
            <RotateCwIcon />
          </IconButton>
        )}
        <InputGroup className="flex-1">
          <InputGroupAddon>
            <SiteMark page={page} />
          </InputGroupAddon>
          <InputGroupInput
            ref={input}
            aria-label="Address"
            placeholder="Search or type an address"
            spellCheck={false}
            autoComplete="off"
            value={typed ?? page?.url ?? ''}
            onChange={(e) => setTyped(e.target.value)}
            onFocus={(e) => e.target.select()}
            onBlur={() => setTyped(null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                go()
                return
              }
              if (e.key !== 'Escape') return
              setTyped(null)
              e.currentTarget.blur()
            }}
          />
          {visible && vimPageReady && vimEnabled && vimMode !== undefined ? (
            <InputGroupAddon align="inline-end">
              <Badge variant="secondary" aria-label={`Vim ${vimMode.mode} mode`}>
                {vimMode.mode === 'normal' ? 'NORMAL' : 'INSERT'}
              </Badge>
            </InputGroupAddon>
          ) : null}
          {page !== undefined && page.url !== '' ? (
            <InputGroupAddon align="inline-end">
              <Tooltip>
                <TooltipTrigger asChild>
                  <InputGroupButton
                    size="icon-xs"
                    aria-label="Open in your browser"
                    onClick={() => openExternal(page.url)}
                  >
                    <ExternalLinkIcon />
                  </InputGroupButton>
                </TooltipTrigger>
                <TooltipContent>Open in your browser</TooltipContent>
              </Tooltip>
            </InputGroupAddon>
          ) : null}
        </InputGroup>
        <ZoomMenu remote={remote} />
      </div>
      <div ref={host} className="relative min-h-0 flex-1">
        {page === undefined ? (
          <div className="flex flex-col gap-3 p-6" aria-label="Opening the page">
            <Skeleton className="h-6 w-1/3" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : page.error !== null ? (
          <div className="p-6">
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertTitle>This page didn’t load</AlertTitle>
              <AlertDescription>
                {page.error.description} {page.error.url}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => run(browserCap.reload(remote, tab))}
                >
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          </div>
        ) : page.url === '' ? (
          <Empty className="h-full">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <GlobeIcon />
              </EmptyMedia>
              <EmptyTitle>Go anywhere</EmptyTitle>
              <EmptyDescription>
                Search or type an address. The agent can use this tab too.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => input.current?.focus()}
              >
                Type an address
              </Button>
            </EmptyContent>
          </Empty>
        ) : still !== null ? (
          <img
            src={still}
            alt=""
            draggable={false}
            className="size-full object-cover object-left-top"
          />
        ) : null}
      </div>
    </div>
  )
}
