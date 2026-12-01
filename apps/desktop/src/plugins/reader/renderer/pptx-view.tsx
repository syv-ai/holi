/**
 * A PowerPoint deck, drawn by `@syv-ai/pptx-renderer` into an inert frame,
 * every slide one under another. The one module that imports the renderer
 * (and echarts, for a deck's charts), loaded lazily so the main chunk never
 * carries them.
 *
 * - **Nothing outside the file.** `externalMedia: 'block'` skips every linked
 *   image, fill, audio and video; `pdfjs: false` drops the PDF fallback for EMF
 *   previews. What a hostile archive can make it unpack is bounded before it
 *   opens (`checkOfficeArchive`): its own `zipLimits` weigh an entry only once
 *   it is inflated, so they stay as the second line.
 * - **Charts draw as SVG** (`chartRenderer: 'svg'`). A `<canvas>` in a
 *   document with scripting disabled shows only its fallback content, so
 *   echarts' default canvas charts stay blank in the inert frame.
 * - **Text boxes** take the presentation's default text size, not the master's
 *   `otherStyle`, which is for tables and "other" placeholders, as PowerPoint
 *   draws it; **picture placeholders** take their layout placeholder's shape
 *   when they set none of their own.
 * - **Links** are taken by the frame (`InertFrame`) before the renderer's own
 *   handler, which would call `window.open`.
 * - **Large decks** parse their slides and media only as they are drawn.
 * - A deck's embedded fonts register on the app's document, not the frame's,
 *   so its slides fall back to the system's fonts (docs/features/reader.md).
 */
import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@syv-ai/pptx-renderer'
import { checkOfficeArchive } from './archive-size'
import { InertFrame } from './inert-frame-host'

/** Room around the slides, so they sit on the canvas rather than at its edge. */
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
        // A container of its own: the renderer fits slides to its
        // `clientWidth`, which on the body would count the padding.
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
