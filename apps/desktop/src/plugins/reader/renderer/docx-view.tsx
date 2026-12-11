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
}: {
  bytes: Uint8Array<ArrayBuffer>
  name: string
  path: string
}) {
  return (
    <InertFrame
      label={name}
      css={DOCX_CSS}
      failure="This document didn’t open"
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
        fit()
      }}
    />
  )
}
