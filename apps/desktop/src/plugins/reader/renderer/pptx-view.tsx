import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@syv-ai/pptx-renderer'
import { checkOfficeArchive } from './archive-size'
import { InertFrame } from './inert-frame-host'

const PPTX_CSS = 'body { padding: 24px; box-sizing: border-box; }'

export function PptxView({
  bytes,
  name,
  generation,
  presented,
  failed,
  retry,
}: {
  bytes: Uint8Array<ArrayBuffer>
  name: string
  path: string
  generation: number
  presented(generation: number): void
  failed(generation: number, message?: string): void
  retry(): void
}) {
  return (
    <InertFrame
      label={name}
      css={PPTX_CSS}
      failure="This deck didn’t open"
      generation={generation}
      presented={presented}
      failed={failed}
      retry={retry}
      draw={async (body, signal) => {
        await checkOfficeArchive(bytes)
        if (signal.aborted) return
        const slides = body.appendChild(body.ownerDocument.createElement('div'))
        const firstSlide: { element: HTMLElement | null } = { element: null }
        let renderError: Error | null = null
        const captureError = (error: unknown) => {
          renderError = error instanceof Error ? error : new Error(String(error))
        }
        const viewer = await PptxViewer.open(bytes.buffer, slides, {
          onSlideRendered: (index, element) => {
            if (index === 0) firstSlide.element = element
          },
          onSlideError: (_index, error) => captureError(error),
          onNodeError: (_nodeId, error) => captureError(error),
          renderMode: 'list',
          fitMode: 'contain',
          externalMedia: 'block',
          chartRenderer: 'svg',
          pdfjs: false,
          zipLimits: RECOMMENDED_ZIP_LIMITS,
          lazyMedia: true,
          lazySlides: true,
          signal,
        })
        if (signal.aborted) viewer.destroy()
        else signal.addEventListener('abort', () => viewer.destroy())
        if (renderError !== null) throw renderError
        if (
          firstSlide.element === null ||
          !firstSlide.element.isConnected ||
          !slides.contains(firstSlide.element) ||
          slides.childElementCount === 0
        )
          throw new Error('No slides were rendered.')
      }}
    />
  )
}
