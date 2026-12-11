import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type AppPush, type AppResponse } from '../shared/bridge'
import { appName, leasedAppHost } from '../shared/bundle'
import { type AppAffordance } from '../shared/manifest'
import {
  activeModeAtom,
  activeRemoteAtom,
  closeSurfaceTabAtom,
  cn,
  FileHistoryDialog,
  snapshotAtom,
  openExternal,
} from '@/plugin-api'
import { AppWindow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/composites/empty-state'
import { appPushSignaturesAtom, storeSignatures } from './app-push'
import {
  frameIsUnobscured,
  PREVIEW_SETTLE_MS,
  previewRequestsAtom,
  previewTakenAtom,
} from './app-previews'
import { appCodeGenerationsAtom, appOpensAtom, appPathsAtom } from './apps'
import { commandsChangedAtom } from './commands'
import { appsCap } from './apps-cap'
import { hostBridgeMessage } from './bridge-host'
import { useAppHints } from './use-app-hints'

const AFFORDANCE_TEXT: Record<AppAffordance, string> = {
  mail: 'your mail',
  calendar: 'your calendar',
}

function useTopicSignatures(bundle: string): Record<string, string> {
  const vault = useAtomValue(appPushSignaturesAtom)
  const snapshot = useAtomValue(snapshotAtom)
  return useMemo(
    () => ({ ...vault, ...storeSignatures(snapshot, bundle) }),
    [vault, snapshot, bundle],
  )
}

interface FrameLease {
  token: string
  nonce: string
}

function useFrameLease(
  remote: string,
  bundle: string,
  enabled: boolean,
): { lease: FrameLease | null; error: boolean; retry: () => void } {
  const [lease, setLease] = useState<FrameLease | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) {
      setLease(null)
      setError(false)
      return
    }
    let live = true
    let issued: FrameLease | null = null
    appsCap.frameLease(remote, { bundle }).then(
      (value) => {
        issued = value
        if (live) {
          setLease(value)
          setError(false)
        } else
          void appsCap.releaseFrameLease(remote, { bundle, token: value.token }).catch(() => {})
      },
      () => {
        if (live) {
          setLease(null)
          setError(true)
        }
      },
    )
    return () => {
      live = false
      if (issued !== null) {
        void appsCap.releaseFrameLease(remote, { bundle, token: issued.token }).catch(() => {})
      }
    }
  }, [remote, bundle, enabled, attempt])
  return {
    lease: enabled ? lease : null,
    error: enabled && error,
    retry: () => setAttempt((value) => value + 1),
  }
}

function usePreviewCapture(
  frameRef: React.RefObject<HTMLIFrameElement | null>,
  path: string,
  loaded: string | null,
  visible: boolean,
  lease: FrameLease | null,
): void {
  const remote = useAtomValue(activeRemoteAtom)
  const request = useAtomValue(previewRequestsAtom)[path] ?? 0
  const taken = useSetAtom(previewTakenAtom)
  const completed = useRef<string | null>(null)
  const generation = useRef(0)
  useLayoutEffect(() => {
    if (!visible || loaded === null || remote === null || lease === null) return
    const captureKey = JSON.stringify([remote, path, loaded, request])
    if (completed.current === captureKey) return
    let live = true
    let idle: number | null = null
    let animationFrame: number | null = null
    let placement: { x: number; y: number; width: number; height: number } | null = null
    let observer: ResizeObserver | null = null
    let mutations: MutationObserver | null = null
    const stopMonitoring = (): void => {
      observer?.disconnect()
      mutations?.disconnect()
      observer = null
      mutations = null
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame)
        animationFrame = null
      }
      window.removeEventListener('scroll', checkPlacement, true)
      window.removeEventListener('resize', checkPlacement)
      document.removeEventListener('visibilitychange', checkPlacement)
    }
    const invalidate = (): void => {
      if (placement === null) return
      placement = null
      generation.current += 1
      window.holi.plugin.send('apps', {
        remote,
        name: 'preview-placement',
        payload: {
          bundle: path,
          token: lease.token,
          nonce: lease.nonce,
          generation: generation.current,
          rect: null,
        },
      })
    }
    const checkPlacement = (): void => {
      const frame = frameRef.current
      if (frame === null || placement === null) return
      const r = frame.getBoundingClientRect()
      if (
        !frameIsUnobscured(frame) ||
        placement.x !== r.left + 2 ||
        placement.y !== r.top + 2 ||
        placement.width !== r.width - 4 ||
        placement.height !== r.height - 4
      )
        invalidate()
    }
    const take = (): void => {
      const frame = frameRef.current
      if (!live || frame === null || !frameIsUnobscured(frame)) return
      const r = frame.getBoundingClientRect()
      const rect = { x: r.left + 2, y: r.top + 2, width: r.width - 4, height: r.height - 4 }
      placement = rect
      const request = ++generation.current
      if (animationFrame === null)
        animationFrame = window.requestAnimationFrame(observePendingPlacement)
      window.holi.plugin.send('apps', {
        remote,
        name: 'preview-placement',
        payload: {
          bundle: path,
          token: lease.token,
          nonce: lease.nonce,
          generation: request,
          rect,
        },
      })
      appsCap
        .capturePreview(remote, {
          bundle: path,
          rect,
          token: lease.token,
          nonce: lease.nonce,
          generation: request,
        })
        .then((res) => {
          checkPlacement()
          stopMonitoring()
          if (!live || request !== generation.current || !res.saved) return
          completed.current = captureKey
          taken(path)
        })
        .catch((e: unknown) => {
          stopMonitoring()
          if (live) console.warn('[apps] preview:', e)
        })
    }
    const observePendingPlacement = (): void => {
      checkPlacement()
      if (live && placement !== null)
        animationFrame = window.requestAnimationFrame(observePendingPlacement)
    }
    observer = new ResizeObserver(checkPlacement)
    mutations = new MutationObserver(checkPlacement)
    const frame = frameRef.current
    if (frame !== null) observer.observe(frame)
    mutations.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
    })
    window.addEventListener('scroll', checkPlacement, true)
    window.addEventListener('resize', checkPlacement)
    document.addEventListener('visibilitychange', checkPlacement)
    const timer = window.setTimeout(() => {
      idle =
        typeof window.requestIdleCallback === 'function'
          ? window.requestIdleCallback(take, { timeout: 1_000 })
          : null
      if (idle === null) take()
    }, PREVIEW_SETTLE_MS)
    return () => {
      live = false
      invalidate()
      stopMonitoring()
      window.clearTimeout(timer)
      if (idle !== null) window.cancelIdleCallback(idle)
    }
  }, [frameRef, path, loaded, remote, request, taken, visible, lease])
}

export function AppFrame({
  path,
  visible = true,
}: {
  path: string
  visible?: boolean
}): React.JSX.Element {
  const appPaths = useAtomValue(appPathsAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const codeGeneration = useAtomValue(appCodeGenerationsAtom)[remote ?? '']?.[path] ?? 0
  const mode = useAtomValue(activeModeAtom)
  const commandsChanged = useAtomValue(commandsChangedAtom)
  const reloads = useAtomValue(appOpensAtom)[path] ?? 0
  const closeTab = useSetAtom(closeSurfaceTabAtom)
  const [revision, setRevision] = useState(0)
  const recheck = useCallback(() => setRevision((n) => n + 1), [])
  if (!appPaths.includes(path)) {
    return (
      <EmptyState
        icon={AppWindow}
        title={`${appName(path)} was deleted.`}
        action={{ label: 'Close tab', onClick: () => closeTab('app', path) }}
      />
    )
  }
  if (remote === null) return <></>
  return (
    <AppLoad
      key={JSON.stringify([remote, path, mode, reloads, codeGeneration, revision])}
      path={path}
      remote={remote}
      mode={mode}
      visible={visible}
      commandsChanged={commandsChanged}
      recheck={recheck}
    />
  )
}

function AppLoad({
  path,
  remote,
  mode,
  visible,
  commandsChanged,
  recheck,
}: {
  path: string
  remote: string
  mode: string
  visible: boolean
  commandsChanged: number
  recheck: () => void
}): React.JSX.Element {
  const store = useStore()
  const activeRemote = useAtomValue(activeRemoteAtom)
  const remoteGeneration = useRef(0)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const documentLoaded = useRef(false)
  const live = useRef(false)
  const [ask, setAsk] = useState<{ affordances: AppAffordance[]; codeHash: string } | null>(null)
  const [gateOpen, setGateOpen] = useState(false)
  const previewLeaseState = useFrameLease(remote, path, ask !== null)
  const mainLeaseState = useFrameLease(remote, path, gateOpen)
  const previewLease = previewLeaseState.lease
  const mainLease = mainLeaseState.lease
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useLayoutEffect(() => {
    remoteGeneration.current += 1
  }, [activeRemote])
  const name = appName(path)
  const [loaded, setLoaded] = useState<string | null>(null)
  useLayoutEffect(() => {
    const activation = remoteGeneration.current
    const frame = frameRef.current
    if (!live.current || frame === null || mainLease === null) return
    const target = frame.contentWindow
    const current = () =>
      live.current &&
      remoteGeneration.current === activation &&
      store.get(activeRemoteAtom) === remote &&
      frameRef.current === frame &&
      frame.contentWindow === target
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== target || !current()) return
      hostBridgeMessage(event.data, {
        store,
        remote,
        bundle: path,
        token: mainLease.token,
        nonce: mainLease.nonce,
        current,
        authorize: async () =>
          current() &&
          (await appsCap.frameLeaseValid(remote, {
            bundle: path,
            token: mainLease.token,
            nonce: mainLease.nonce,
          })),
        reply: (response: AppResponse) => {
          if (current()) target?.postMessage({ ...response, nonce: mainLease.nonce }, '*')
        },
      })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [store, remote, path, mainLease])

  const authorizeHints = useCallback(async () => {
    if (!mainLease) return false
    try {
      return await appsCap.frameLeaseValid(remote, {
        bundle: path,
        token: mainLease.token,
        nonce: mainLease.nonce,
      })
    } catch {
      return false
    }
  }, [remote, path, mainLease])
  useAppHints({
    frame: frameRef.current,
    lease: mainLease,
    remote,
    bundle: path,
    visible,
    gateOpen,
    loaded,
    activeRemote,
    store,
    authorize: authorizeHints,
  })

  const signatures = useTopicSignatures(path)
  const lastSignatures = useRef(signatures)
  useEffect(() => {
    const previous = lastSignatures.current
    lastSignatures.current = signatures
    const target = frameRef.current?.contentWindow
    if (target == null) return
    const topics = new Set([...Object.keys(previous), ...Object.keys(signatures)])
    for (const topic of topics) {
      if (previous[topic] !== signatures[topic]) {
        if (mainLease !== null) {
          const push: AppPush = { push: topic, nonce: mainLease.nonce }
          target.postMessage(push, '*')
        }
      }
    }
  }, [signatures, mainLease])

  const [authorship, setAuthorship] = useState<Authorship>({ added: null, last: null })
  const [reasons, setReasons] = useState<Partial<Record<AppAffordance, string>>>({})
  const [error, setError] = useState(false)
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const permissionCheck = useRef<'checking' | 'ready' | 'error'>('checking')
  const previousCommandsChanged = useRef(commandsChanged)
  useEffect(() => {
    if (previousCommandsChanged.current === commandsChanged) return
    previousCommandsChanged.current = commandsChanged
    if (permissionCheck.current !== 'ready') recheck()
  }, [commandsChanged, recheck])
  useEffect(() => {
    let current = true
    appsCap.grants(remote, { bundle: path }).then(
      (status) => {
        if (!current || !live.current) return
        const ungranted = status.affordances.filter((s) => !s.granted).map((s) => s.affordance)
        setAsk(ungranted.length > 0 ? { affordances: ungranted, codeHash: status.codeHash } : null)
        setAuthorship({ added: status.added ?? null, last: status.lastChange ?? null })
        setReasons(status.reasons ?? {})
        setExpiresAt(status.expiresAt ?? null)
        setGateOpen(ungranted.length === 0)
        permissionCheck.current = 'ready'
      },
      () => {
        if (current && live.current) {
          permissionCheck.current = 'error'
          setError(true)
        }
      },
    )
    return () => {
      current = false
    }
  }, [remote, path])

  useEffect(() => {
    if (expiresAt === null) return
    const remaining = () => expiresAt - Date.now()
    const check = () => {
      if (live.current && remaining() <= 0) recheck()
    }
    let timer: number
    const schedule = () => {
      timer = window.setTimeout(
        () => {
          if (remaining() <= 0) check()
          else schedule()
        },
        Math.max(0, Math.min(remaining(), 2_147_483_647)),
      )
    }
    schedule()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [expiresAt, recheck])

  usePreviewCapture(frameRef, path, gateOpen ? loaded : null, visible, mainLease)

  const decide = (allow: boolean): void => {
    const shown = ask
    setAsk(null)
    if (!live.current || shown === null) return
    if (!allow) {
      setGateOpen(true)
      return
    }
    appsCap.grant(remote, { bundle: path, ...shown }).then(
      () => {
        if (!live.current) return
        recheck()
      },
      (e: unknown) => {
        if (!live.current) return
        console.warn('[apps] grant failed:', e)
        setGateOpen(true)
      },
    )
  }

  if (error || (gateOpen && mainLeaseState.error)) {
    return (
      <EmptyState
        icon={AppWindow}
        title={error ? 'Could not check app permissions.' : 'Could not open this app.'}
        action={{
          label: 'Retry',
          onClick: error ? recheck : mainLeaseState.retry,
        }}
      />
    )
  }

  const reads = (ask?.affordances ?? []).map((a) => AFFORDANCE_TEXT[a]).join(' and ')

  return (
    <div inert={!visible} aria-hidden={!visible} className="relative flex h-full min-h-0 flex-col">
      {ask !== null && previewLease !== null && (
        <iframe
          src={
            previewLease === null
              ? undefined
              : `holi-app://${leasedAppHost(path, previewLease.token)}/index.html?mode=${mode}`
          }
          sandbox=""
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-none absolute inset-0 size-full border-0 opacity-60 blur-sm"
        />
      )}
      {ask !== null && (
        <Card
          role="dialog"
          aria-modal="false"
          aria-labelledby="app-approval-title"
          tabIndex={-1}
          ref={(card) => {
            if (visible) card?.focus()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') decide(false)
          }}
          className="absolute top-1/2 left-1/2 z-20 w-11/12 max-w-md -translate-x-1/2 -translate-y-1/2"
        >
          <CardHeader>
            <CardTitle id="app-approval-title">
              {name} wants permission to read {reads}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex min-w-0 flex-col gap-4">
              <div className="grid gap-3 type-label text-pretty">
                <p>
                  {name} can store what it reads, and what it stores may sync to others in this
                  vault or leave this machine. Allow it only if you trust who wrote it.
                </p>
                <AppsWords asked={ask.affordances} reasons={reasons} />
                <p>Holi asks again in 30 days, or sooner if the app changes.</p>
              </div>
              {visible && <WrittenBy path={path} authorship={authorship} />}
            </div>
          </CardContent>
          <CardFooter className="justify-end">
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => decide(false)}>
                Not now
              </Button>
              <Button size="sm" onClick={() => decide(true)}>
                Allow for 30 days
              </Button>
            </div>
          </CardFooter>
        </Card>
      )}
      {gateOpen && mainLease !== null && (
        <iframe
          ref={frameRef}
          src={`holi-app://${leasedAppHost(path, mainLease.token)}/index.html?mode=${mode}`}
          aria-label={name}
          aria-hidden={!visible}
          tabIndex={visible ? 0 : -1}
          sandbox="allow-scripts allow-popups"
          onLoad={(event) => {
            if (!live.current || event.currentTarget !== frameRef.current) return
            if (documentLoaded.current) {
              recheck()
              return
            }
            documentLoaded.current = true
            setLoaded(path)
          }}
          className={cn(
            'min-h-0 flex-1 border-0',
            loaded !== null ? 'motion-in-fade' : 'opacity-0',
          )}
        />
      )}
    </div>
  )
}

function AppsWords({
  asked,
  reasons,
}: {
  asked: readonly AppAffordance[]
  reasons: Partial<Record<AppAffordance, string>>
}): React.JSX.Element | null {
  const said = asked.flatMap((a) => (reasons[a] === undefined ? [] : [[a, reasons[a]!] as const]))
  if (said.length === 0) return null
  return (
    <figure className="grid gap-1">
      <figcaption>In the developer&rsquo;s words:</figcaption>
      {said.map(([affordance, reason]) => (
        <blockquote key={affordance} className="pt-1.5 italic text-foreground">
          &ldquo;{reason}&rdquo;
        </blockquote>
      ))}
    </figure>
  )
}

type AppCommit = { sha: string; author: string; date: string; login: string | null }
type Authorship = { added: AppCommit | null; last: AppCommit | null }

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function WrittenBy({
  path,
  authorship,
}: {
  path: string
  authorship: Authorship
}): React.JSX.Element {
  const { added, last } = authorship
  const [historyAt, setHistoryAt] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const openAt = (sha: string) => {
    setHistoryAt(sha)
    setHistoryOpen(true)
  }
  return (
    <div className="grid gap-1.5 rounded-xl bg-muted/60 px-4 py-3 type-caption">
      {added == null ? (
        <span>Not committed yet: written on this machine.</span>
      ) : (
        <>
          <CommitLine lead="Added by" commit={added} onOpen={() => openAt(added.sha)} />
          {last != null && last.sha !== added.sha && (
            <CommitLine lead="Last changed by" commit={last} onOpen={() => openAt(last.sha)} />
          )}
          {historyAt !== null && (
            <FileHistoryDialog
              path={path}
              sha={historyAt}
              open={historyOpen}
              onOpenChange={setHistoryOpen}
            />
          )}
        </>
      )}
    </div>
  )
}

function CommitLine({
  lead,
  commit,
  onOpen,
}: {
  lead: string
  commit: AppCommit
  onOpen: () => void
}): React.JSX.Element {
  const link = '-mx-2 type-caption text-foreground'
  return (
    <span className="min-w-0">
      {lead}{' '}
      {commit.login === null ? (
        <span className="text-foreground">{commit.author}</span>
      ) : (
        <Button
          variant="link"
          className={link}
          onClick={() => openExternal(`https://github.com/${commit.login}`)}
        >
          {commit.author}
        </Button>
      )}{' '}
      in{' '}
      <Button variant="link" className={cn(link, 'font-mono')} onClick={onOpen}>
        {commit.sha.slice(0, 7)}
      </Button>
      , {day(commit.date)}
    </span>
  )
}
