import { renderAsync } from 'docx-preview'
import { checkOfficeArchive } from './archive-size'
import { InertFrame } from './inert-frame-host'

const DOCX_CSS = `
.docx-wrapper { background: transparent !important; padding: 24px 0 !important; }
.docx-wrapper > section.docx { margin-bottom: 24px !important; }
`

const GUTTER = 24

function fitToWidth(body: HTMLElement, pages: HTMLElement): void {
  const page = pages.querySelector<HTMLElement>('section.docx')
  if (page === null) return
  const room = body.clientWidth - 2 * GUTTER
  pages.style.zoom = String(Math.min(1, room / page.offsetWidth))
}

export function DocxView({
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
      css={DOCX_CSS}
      failure="This document didn’t open"
      generation={generation}
      presented={presented}
      failed={failed}
      retry={retry}
      onInternalLink={(href, doc) => {
        if (href.startsWith('#'))
          doc.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView()
      }}
      draw={async (body, signal) => {
        await checkOfficeArchive(bytes)
        if (signal.aborted) return
        const doc = body.ownerDocument
        const styles = body.appendChild(doc.createElement('div'))
        const pages = body.appendChild(doc.createElement('div'))
        const fit = () => fitToWidth(body, pages)
        const resize = new ResizeObserver(fit)
        resize.observe(body)
        signal.addEventListener('abort', () => resize.disconnect())
        await renderAsync(bytes, pages, styles, {
          inWrapper: true,
          useBase64URL: true,
          ignoreLastRenderedPageBreak: false,
          renderComments: false,
          renderAltChunks: false,
          experimental: false,
        })
        const page = pages.querySelector('section.docx')
        if (page === null) throw new Error('No document pages were rendered.')
        await Promise.all(
          Array.from(page.querySelectorAll('img')).map(async (image) => {
            await Promise.race([
              image.decode(),
              new Promise<never>((_, reject) => {
                signal.addEventListener(
                  'abort',
                  () => reject(new DOMException('Aborted', 'AbortError')),
                  { once: true },
                )
              }),
            ])
            if (image.naturalWidth === 0 || image.naturalHeight === 0)
              throw new Error('A document image could not be displayed.')
          }),
        )
        fit()
      }}
    />
  )
}
