import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useAtomValue, useStore } from 'jotai'
import { MDX_RESOURCE_EVENTS, type MdxExecutionBounds, type MdxExecutionRef } from '@holi/shared'
import { trpc } from '@/lib/trpc'
import { activeModeAtom } from '@/state/color-scheme'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { focusMember, isSplit } from '@/state/shell-workspace'

export type MdxPreviewState =
  | { kind: 'empty' | 'blocked' | 'loading' | 'ready' | 'suspended' }
  | { kind: 'error'; message: string }

export type MdxPreviewPublication = {
  reference: Omit<MdxExecutionRef, 'epoch'>
  current: () => boolean
  source: string
}

export type MdxDisplayedEvidence = {
  reference: MdxExecutionRef
  source: string
  current: () => boolean
}

const OVERLAY =
  '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"], [data-slot$="-overlay"], [data-drag-overlay], [data-drop-target]'
const POLL_MS = 250
const STATUS_TIMEOUT_MS = 5000

function boundsOf(node: HTMLElement | null): MdxExecutionBounds | null {
  if (!node?.isConnected) return null
  const rect = node.getBoundingClientRect()
  let left = Math.max(0, rect.left)
  let top = Math.max(0, rect.top)
  let right = Math.min(window.innerWidth, rect.right)
  let bottom = Math.min(window.innerHeight, rect.bottom)
  for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor)
    if (
      ancestor.hidden ||
      ancestor.inert ||
      ancestor.getAttribute('aria-hidden') === 'true' ||
      style.display === 'none' ||
      style.visibility === 'hidden'
    )
      return null
    const box = ancestor.getBoundingClientRect()
    if (/(hidden|clip|scroll|auto)/.test(style.overflowX)) {
      left = Math.max(left, box.left)
      right = Math.min(right, box.right)
    }
    if (/(hidden|clip|scroll|auto)/.test(style.overflowY)) {
      top = Math.max(top, box.top)
      bottom = Math.min(bottom, box.bottom)
    }
  }
  if (right <= left || bottom <= top) return null
  for (const overlay of document.querySelectorAll<HTMLElement>(OVERLAY)) {
    if (overlay.contains(node) || node.contains(overlay)) continue
    const style = getComputedStyle(overlay)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const box = overlay.getBoundingClientRect()
    if (
      box.width > 0 &&
      box.height > 0 &&
      box.left < right &&
      box.right > left &&
      box.top < bottom &&
      box.bottom > top
    )
      return null
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function useMdxExecution(input: {
  requested: boolean
  host: RefObject<HTMLDivElement | null>
  publication: MdxPreviewPublication | null
  source: string
  remote: string | null
  path: string
  retryRevision: number
}): { state: MdxPreviewState; displayed: MdxDisplayedEvidence | null } {
  const mode = useAtomValue(activeModeAtom)
  const store = useStore()
  const latest = useRef({ ...input, mode })
  latest.current = { ...input, mode }
  const epoch = useRef(0)
  const [state, setState] = useState<MdxPreviewState>({ kind: 'loading' })
  const { requested, host, publication, retryRevision, remote, path } = input
  const displayed = useRef<MdxDisplayedEvidence | null>(null)
  const source = input.source

  useLayoutEffect(() => {
    if (!requested || !publication) return
    let stopped = false
    let terminal = false
    let frame = 0
    let polling: { reference: MdxExecutionRef; timeout: number } | null = null
    let reference: MdxExecutionRef | null = null
    let revision = 0
    let placed = ''
    const valid = () =>
      !stopped &&
      latest.current.requested &&
      latest.current.publication === publication &&
      latest.current.source === publication.source &&
      publication.current()
    const update = (next: MdxPreviewState) => {
      if (valid())
        setState((old) =>
          old.kind === next.kind &&
          (old.kind !== 'error' || next.kind !== 'error' || old.message === next.message)
            ? old
            : next,
        )
    }
    const send = (ref: MdxExecutionRef, bounds: MdxExecutionBounds | null) => {
      const intentRevision = ++revision
      void trpc.mdxTrust.presentExecution
        .mutate({ ...ref, revision: intentRevision, bounds, theme: latest.current.mode })
        .catch(() => {
          if (valid() && reference === ref && revision === intentRevision)
            fail('Offline MDX execution could not be started. Retry or edit the source.')
        })
    }
    const retire = () => {
      const old = reference
      reference = null
      window.clearTimeout(polling?.timeout)
      polling = null
      placed = ''
      displayed.current = null
      if (old) send(old, null)
    }
    const fail = (message: string) => {
      terminal = true
      update({ kind: 'error', message })
      retire()
    }
    const tick = () => {
      if (!valid()) {
        retire()
        return
      }
      if (terminal) return
      const bounds = boundsOf(host.current)
      if (!bounds) {
        retire()
        update({ kind: 'suspended' })
        return
      }
      if (!reference) {
        reference = { ...publication.reference, epoch: ++epoch.current }
        update({ kind: 'loading' })
      }
      const placement = JSON.stringify({ bounds, theme: latest.current.mode })
      if (placement !== placed) {
        placed = placement
        send(reference, bounds)
      }
    }
    const animate = () => {
      tick()
      if (!stopped) frame = requestAnimationFrame(animate)
    }
    const poll = () => {
      if (!valid() || terminal || polling || !reference) return
      const captured = reference
      const attempt = {
        reference: captured,
        timeout: window.setTimeout(() => {
          if (valid() && reference === captured)
            fail('The MDX preview did not respond. Edit source or retry.')
        }, STATUS_TIMEOUT_MS),
      }
      polling = attempt
      void trpc.mdxTrust.executionState
        .query(captured)
        .then((result) => {
          if (!valid() || reference !== captured || terminal) return
          if (result.kind === 'error')
            fail(
              result.reason === 'cleanup'
                ? 'The previous MDX preview could not be retired. Edit source or retry.'
                : 'The MDX preview stopped after an execution error. Edit source or retry.',
            )
          else {
            update({ kind: result.kind === 'ready' ? 'ready' : 'loading' })
            displayed.current =
              result.kind === 'ready' && placed && boundsOf(host.current)
                ? {
                    reference: captured,
                    source,
                    current: () =>
                      valid() &&
                      reference === captured &&
                      placed !== '' &&
                      boundsOf(host.current) !== null,
                  }
                : null
          }
        })
        .catch(() => {
          if (valid() && reference === captured)
            fail('The MDX preview status is unavailable. Edit source or retry.')
        })
        .finally(() => {
          window.clearTimeout(attempt.timeout)
          if (polling === attempt) polling = null
        })
    }
    const off = window.holi?.plugin?.on(MDX_RESOURCE_EVENTS, (event) => {
      if (
        event.name !== 'focused' ||
        event.remote !== remote?.toLowerCase() ||
        !valid() ||
        terminal ||
        !reference ||
        !boundsOf(host.current)
      )
        return
      const payload = event.payload as Partial<MdxExecutionRef> | null
      if (
        !payload ||
        payload.lease !== reference.lease ||
        payload.id !== reference.id ||
        payload.generation !== reference.generation ||
        payload.epoch !== reference.epoch
      )
        return
      store.set(shellWorkspaceAtom, (workspace) => {
        const split = workspace.entries.find(
          (entry) => isSplit(entry) && entry.views.includes(path),
        )
        return split && isSplit(split) && workspace.active === split.id
          ? focusMember(workspace, split.id, path)
          : workspace
      })
    })
    const observer = new MutationObserver(tick)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden', 'role', 'data-state'],
    })
    const pollingTimer = window.setInterval(poll, POLL_MS)
    animate()
    poll()
    return () => {
      stopped = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.clearInterval(pollingTimer)
      window.clearTimeout(polling?.timeout)
      off?.()
      retire()
    }
  }, [requested, host, publication, source, retryRevision, remote, path, store])

  return { state, displayed: displayed.current?.current() ? displayed.current : null }
}
