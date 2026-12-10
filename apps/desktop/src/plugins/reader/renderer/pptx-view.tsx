import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@syv-ai/pptx-renderer'
import { checkOfficeArchive } from './archive-size'
import { InertFrame } from './inert-frame-host'

const PPTX_CSS = 'body { padding: 24px; box-sizing: border-box; }'

export function PptxView({
  bytes,
  name,
}: {
  bytes: Uint8Array<ArrayBuffer>
  name: string
  path: string
}) {
  return (
    <InertFrame
      label={name}
      css={PPTX_CSS}
      failure="This deck didn’t open"
      draw={async (body, signal) => {
        await checkOfficeArchive(bytes)
        if (signal.aborted) return
        const slides = body.appendChild(body.ownerDocument.createElement('div'))
        const viewer = await PptxViewer.open(bytes.buffer, slides, {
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
      }}
    />
  )
}
