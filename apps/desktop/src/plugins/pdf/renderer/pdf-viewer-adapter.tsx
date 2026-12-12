import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react'
import {
  EmbedPdfContainer,
  type PDFViewerProps,
  type DocumentManagerCapability,
  type PDFViewerRef,
  type PluginRegistry,
  type ScrollCapability,
  type ViewportCapability,
  type ZoomCapability,
} from '@embedpdf/react-pdf-viewer'

class HoliPdfContainer extends EmbedPdfContainer {
  afterMove?: () => void

  connectedMoveCallback() {
    this.afterMove?.()
  }
}

const TAG = 'holi-pdf-container'
const LAYOUT_QUIET_MS = 400
if (!customElements.get(TAG)) customElements.define(TAG, HoliPdfContainer)

function preserveReadingPosition(
  element: HoliPdfContainer,
  registry: PluginRegistry,
  getInteractionHost: () => HTMLElement | null,
): () => void {
  const viewport = registry.getPlugin('viewport')?.provides?.() as ViewportCapability | undefined
  const scroll = registry.getPlugin('scroll')?.provides?.() as ScrollCapability | undefined
  const zoom = registry.getPlugin('zoom')?.provides?.() as ZoomCapability | undefined
  if (viewport === undefined || scroll === undefined || zoom === undefined) return () => {}
  type ReadingPosition = { documentId: string; page: number; x: number; y: number }
  const readPosition = (documentId: string): ReadingPosition => {
    const metrics = viewport.forDocument(documentId).getMetrics()
    const page = scroll.forDocument(documentId).getCurrentPage()
    const scale = zoom.forDocument(documentId).getState().currentZoomLevel
    const visible = scroll
      .forDocument(documentId)
      .getMetrics(metrics)
      .pageVisibilityMetrics.find((item) => item.pageNumber === page)
    return {
      documentId,
      page,
      x: visible === undefined ? 0 : visible.original.pageX - visible.viewportX / scale,
      y: visible === undefined ? 0 : visible.original.pageY - visible.viewportY / scale,
    }
  }
  let lastPosition: ReadingPosition | null = null
  let position: ReadingPosition | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let resizeSuppressionTimer: ReturnType<typeof setTimeout> | undefined
  let suppressResize = false
  const hasLayout = (documentId: string) => {
    const metrics = viewport.forDocument(documentId).getMetrics()
    return metrics.width > 0 && metrics.height > 0
  }
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
    position = null
  }
  const restore = () => {
    const target = position
    if (target === null || !element.isConnected) return
    const page = scroll.forDocument(target.documentId)
    const port = viewport.forDocument(target.documentId)
    const metrics = port.getMetrics()
    const pageChanged = page.getCurrentPage() !== target.page
    const scale = zoom.forDocument(target.documentId).getState().currentZoomLevel
    const anchor = page.getRectPositionForPage(
      target.page - 1,
      { origin: { x: target.x, y: target.y }, size: { width: 0, height: 0 } },
      scale,
      0,
    )
    if (pageChanged) page.scrollToPage({ pageNumber: target.page, behavior: 'instant' })
    if (anchor !== null) {
      const { x, y } = anchor.origin
      if (Math.abs(metrics.scrollLeft - x) > 0.5 || Math.abs(metrics.scrollTop - y) > 0.5) {
        port.scrollTo({ x, y, behavior: 'instant' })
      }
    }
  }
  const settle = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      restore()
      position = null
    }, LAYOUT_QUIET_MS)
  }
  element.afterMove = () => {
    const documentId = registry.getStore().getState().core.activeDocumentId
    if (documentId === null) return
    position ??= lastPosition ?? readPosition(documentId)
    settle()
  }
  const changed = () => {
    if (position === null) {
      const documentId = registry.getStore().getState().core.activeDocumentId
      if (documentId !== null && hasLayout(documentId)) lastPosition = readPosition(documentId)
      return
    }
    settle()
  }
  const resized = () => {
    if (suppressResize) {
      clearTimeout(resizeSuppressionTimer)
      resizeSuppressionTimer = setTimeout(() => {
        suppressResize = false
        resizeSuppressionTimer = undefined
      }, LAYOUT_QUIET_MS)
      return
    }
    if (position === null) {
      const documentId = registry.getStore().getState().core.activeDocumentId
      if (documentId === null || !hasLayout(documentId)) return
      if (lastPosition === null) {
        lastPosition = readPosition(documentId)
        return
      }
      position = lastPosition
    }
    settle()
  }
  const documentId = registry.getStore().getState().core.activeDocumentId
  if (documentId !== null && hasLayout(documentId)) lastPosition = readPosition(documentId)
  const unsubscribeResize = viewport.onViewportResize(resized)
  const unsubscribeScroll = viewport.onScrollChange(changed)
  const userInput = (event: Event) => {
    const interactionHost = getInteractionHost() ?? element
    if (!event.composedPath().includes(interactionHost)) return
    if (position !== null) {
      suppressResize = true
      clearTimeout(resizeSuppressionTimer)
      resizeSuppressionTimer = setTimeout(() => {
        suppressResize = false
        resizeSuppressionTimer = undefined
      }, LAYOUT_QUIET_MS)
    }
    cancel()
  }
  for (const event of ['pointerdown', 'keydown', 'wheel'])
    window.addEventListener(event, userInput, true)
  return () => {
    cancel()
    clearTimeout(resizeSuppressionTimer)
    element.afterMove = undefined
    unsubscribeResize()
    unsubscribeScroll()
    for (const event of ['pointerdown', 'keydown', 'wheel'])
      window.removeEventListener(event, userInput, true)
  }
}

function intersects(left: DOMRect, right: DOMRect): boolean {
  return (
    Math.min(left.right, right.right) > Math.max(left.left, right.left) &&
    Math.min(left.bottom, right.bottom) > Math.max(left.top, right.top)
  )
}

function isPdfPageRaster(image: HTMLImageElement): boolean {
  const layer = image.parentElement
  const page = layer?.parentElement
  return (
    image.closest('#document-content') !== null &&
    image.src.startsWith('blob:') &&
    layer?.firstElementChild === image &&
    layer.style.position === 'relative' &&
    page?.style.position === 'absolute' &&
    (page.style.transformOrigin === '0px 0px' || page.style.transformOrigin === '0 0') &&
    page.style.transform.startsWith('matrix(')
  )
}

type PdfViewerAdapterProps = PDFViewerProps & {
  getInteractionHost?: () => HTMLElement | null
}

export const PdfViewerAdapter = forwardRef<PDFViewerRef, PdfViewerAdapterProps>(
  function PdfViewerAdapter(
    { config = {}, className, style, onInit, onReady, getInteractionHost },
    ref,
  ) {
    const holderRef = useRef<HTMLDivElement>(null)
    const elementRef = useRef<HoliPdfContainer | null>(null)
    useImperativeHandle(ref, () => ({
      get container() {
        return elementRef.current
      },
      get registry() {
        return elementRef.current?.registry ?? null
      },
    }))

    useEffect(() => {
      const holder = holderRef.current
      if (!holder) return
      const element = document.createElement(TAG) as HoliPdfContainer & {
        config: typeof config
      }
      element.config = config
      elementRef.current = element
      holder.append(element)
      const ownedRoot = element.shadowRoot
      const publishSurface = (registered: boolean) => {
        if (!ownedRoot) return
        window.dispatchEvent(
          new CustomEvent('holi:vim-host-hint-surface', {
            detail: { root: ownedRoot, owner: element, registered },
          }),
        )
      }
      const replaySurface = () => publishSurface(true)
      window.addEventListener('holi:vim-host-hint-surface-request', replaySurface)
      publishSurface(true)
      onInit?.(element)
      let live = true
      let releasePosition: (() => void) | undefined
      let presentationObserver: MutationObserver | undefined
      let presentationCheck: (() => void) | undefined
      let releaseErrors: (() => void) | undefined
      let imageError: ((event: Event) => void) | undefined
      const registry = element.registry
      void registry.then((ready) => {
        if (!live) return
        releasePosition = preserveReadingPosition(
          element,
          ready,
          getInteractionHost ?? (() => element),
        )
        onReady?.(ready)
        const root = element.shadowRoot
        if (!root) return
        const manager = ready.getPlugin('document-manager')?.provides?.() as
          DocumentManagerCapability | undefined
        releaseErrors = manager?.onDocumentError(({ documentId, message }) => {
          if (live && ready.getStore().getState().core.activeDocumentId === documentId)
            root.dispatchEvent(new CustomEvent('holi:pdf-display-error', { detail: message }))
        })
        const checkRenderedPage = () => {
          const documentContent = root.querySelector<HTMLElement>('#document-content')
          if (documentContent === null) return
          const viewport = root.querySelector<HTMLElement>('.bg-bg-app[style*="overflow: auto"]')
          if (viewport === null) return
          const viewportBounds = viewport.getBoundingClientRect()
          for (const image of documentContent.querySelectorAll<HTMLImageElement>('img')) {
            const imageBounds = image.getBoundingClientRect()
            if (
              !isPdfPageRaster(image) ||
              viewportBounds.width <= 0 ||
              viewportBounds.height <= 0 ||
              !image.complete ||
              image.naturalWidth <= 0 ||
              image.naturalHeight <= 0 ||
              imageBounds.width <= 0 ||
              imageBounds.height <= 0 ||
              !intersects(imageBounds, viewportBounds) ||
              !intersects(imageBounds, element.getBoundingClientRect())
            )
              continue
            let visibleBounds = {
              top: Math.max(imageBounds.top, viewportBounds.top),
              bottom: Math.min(imageBounds.bottom, viewportBounds.bottom),
              left: Math.max(imageBounds.left, viewportBounds.left),
              right: Math.min(imageBounds.right, viewportBounds.right),
            }
            for (
              let ancestor = image.parentElement;
              ancestor !== null;
              ancestor = ancestor.parentElement
            ) {
              const style = getComputedStyle(ancestor)
              if (
                /(auto|scroll|hidden|clip)/.test(
                  `${style.overflow} ${style.overflowX} ${style.overflowY}`,
                )
              ) {
                const clip = ancestor.getBoundingClientRect()
                visibleBounds = {
                  top: Math.max(visibleBounds.top, clip.top),
                  bottom: Math.min(visibleBounds.bottom, clip.bottom),
                  left: Math.max(visibleBounds.left, clip.left),
                  right: Math.min(visibleBounds.right, clip.right),
                }
              }
              if (ancestor === viewport) break
            }
            if (
              visibleBounds.bottom <= visibleBounds.top ||
              visibleBounds.right <= visibleBounds.left
            )
              continue
            if (!image.src.startsWith('blob:')) continue
            root.dispatchEvent(new CustomEvent('holi:pdf-page-presented'))
            return
          }
        }
        presentationCheck = checkRenderedPage
        const observer = new MutationObserver(checkRenderedPage)
        presentationObserver = observer
        observer.observe(root, { childList: true, subtree: true, attributes: true })
        imageError = (event) => {
          if (event.target instanceof HTMLImageElement && isPdfPageRaster(event.target))
            root.dispatchEvent(
              new CustomEvent('holi:pdf-display-error', {
                detail: 'A PDF page could not be rendered.',
              }),
            )
        }
        root.addEventListener('error', imageError, true)
        root.addEventListener('load', checkRenderedPage, true)
        root.addEventListener('holi:pdf-check-presentation', checkRenderedPage)
        checkRenderedPage()
      })
      return () => {
        live = false
        presentationObserver?.disconnect()
        releaseErrors?.()
        if (imageError) element.shadowRoot?.removeEventListener('error', imageError, true)
        if (presentationCheck !== undefined) {
          element.shadowRoot?.removeEventListener('load', presentationCheck, true)
          element.shadowRoot?.removeEventListener('holi:pdf-check-presentation', presentationCheck)
        }
        releasePosition?.()
        window.removeEventListener('holi:vim-host-hint-surface-request', replaySurface)
        publishSurface(false)
        element.remove()
        elementRef.current = null
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return <div ref={holderRef} className={className} style={style} />
  },
)
