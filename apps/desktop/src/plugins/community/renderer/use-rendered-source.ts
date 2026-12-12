import { useLayoutEffect, useState } from 'react'
import { useAtomValue, useStore } from 'jotai'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  sessionAtom,
  documentRunsAtom,
  documentUpgradesAtom,
  locksDocument,
  invalidateUnread,
  trpc,
} from '@/plugin-api'
import { communityCap } from './community-cap'
import { observeRenderedSource } from './rendered-source'

export function useRenderedSource({
  frame,
  origin,
  lease,
  entry,
  targetPath,
  displayed,
  frameGeneration,
  version,
}: {
  frame: HTMLIFrameElement | null
  origin: string | null
  lease: string | null
  entry: string | null
  targetPath: string | null
  displayed: boolean
  frameGeneration: number
  version: unknown
}): void {
  const [visibilityEpoch, setVisibilityEpoch] = useState(0)
  const store = useStore()
  const remote = useAtomValue(activeRemoteAtom)
  const revision = useAtomValue(activeRemoteRevisionValueAtom)
  const session = useAtomValue(sessionAtom)
  const runs = useAtomValue(documentRunsAtom)
  const upgrades = useAtomValue(documentUpgradesAtom)
  const blocked = [entry, targetPath].some(
    (path) => path !== null && (locksDocument(runs[path]) || upgrades.has(path)),
  )
  useLayoutEffect(() => {
    if (!frame || !origin || !lease || !entry || !remote || !session || !displayed || blocked)
      return
    let live = true
    let evidence: string | null = null
    const send = (id: string, active: boolean) =>
      window.holi.plugin.send('community', {
        remote,
        name: 'render-display',
        payload: { id, active },
      })
    const retire = () => {
      if (evidence) send(evidence, false)
      evidence = null
    }
    const visible = () => {
      if (
        !live ||
        document.visibilityState === 'hidden' ||
        !frame.isConnected ||
        frame.closest('[inert], [hidden], [aria-hidden="true"]') ||
        store.get(activeRemoteAtom) !== remote ||
        store.get(activeRemoteRevisionValueAtom) !== revision ||
        store.get(sessionAtom) !== session ||
        [entry, targetPath].some(
          (path) =>
            path !== null &&
            (locksDocument(store.get(documentRunsAtom)[path]) ||
              store.get(documentUpgradesAtom).has(path)),
        )
      )
        return false
      for (let element: Element | null = frame; element; element = element.parentElement) {
        const style = getComputedStyle(element)
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse'
        )
          return false
      }
      return Array.from(frame.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0)
    }
    const stop = observeRenderedSource({
      frame,
      origin,
      frameGeneration,
      visible,
      retire,
      installed: (fingerprint) => {
        retire()
        const id = crypto.randomUUID()
        evidence = id
        const current = () => evidence === id && visible()
        void communityCap
          .renderDisplay(remote, { id, lease })
          .then(async ({ path, ownerToken }) => {
            if (!current() || path !== entry) {
              if (evidence === id) retire()
              return
            }
            const captured = await trpc.subscriptions.fingerprintForDisplay.query({
              remote,
              path,
              ownerToken,
            })
            if (!current() || captured.fingerprint !== fingerprint || !captured.receipt) {
              if (evidence === id) retire()
              return
            }
            await trpc.subscriptions.acknowledgeDisplay.mutate({
              remote,
              path,
              receipt: captured.receipt,
            })
            if (current()) invalidateUnread(store, remote)
          })
          .catch(() => {
            if (evidence === id) retire()
          })
      },
    })
    const check = () => {
      if (!visible()) {
        live = false
        stop()
      }
    }
    const visibilityChanged = () => {
      check()
      setVisibilityEpoch((epoch) => epoch + 1)
    }
    document.addEventListener('visibilitychange', visibilityChanged)
    const observer = new MutationObserver(check)
    observer.observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
      attributeFilter: ['inert', 'hidden', 'aria-hidden', 'style', 'class'],
    })
    const subscriptions = [
      activeRemoteAtom,
      activeRemoteRevisionValueAtom,
      sessionAtom,
      documentRunsAtom,
      documentUpgradesAtom,
    ].map((atom) => store.sub(atom, check))
    return () => {
      live = false
      stop()
      document.removeEventListener('visibilitychange', visibilityChanged)
      observer.disconnect()
      subscriptions.forEach((unsubscribe) => unsubscribe())
    }
  }, [
    frame,
    origin,
    lease,
    entry,
    targetPath,
    displayed,
    frameGeneration,
    remote,
    revision,
    session,
    blocked,
    store,
    version,
    visibilityEpoch,
  ])
}
