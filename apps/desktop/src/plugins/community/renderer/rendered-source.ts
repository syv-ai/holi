import { parseRenderSourceReport } from '../shared/render-source.js'

export function observeRenderedSource({
  frame,
  origin,
  frameGeneration,
  visible,
  installed,
  retire,
}: {
  frame: HTMLIFrameElement
  origin: string
  frameGeneration: number
  visible: () => boolean
  installed: (fingerprint: string) => void
  retire: () => void
}): () => void {
  const nonce = crypto.randomUUID()
  let generation = 0
  let status = ''
  let fingerprint: string | undefined
  let live = true
  const invalidate = () => {
    status = 'failed'
    fingerprint = undefined
    retire()
  }
  const handshake = () =>
    frame.contentWindow?.postMessage(
      { type: 'holi:render-source:handshake', version: 1, nonce, frameGeneration },
      origin,
    )
  const receive = (event: MessageEvent) => {
    if (!live || event.source !== frame.contentWindow || event.origin !== origin) return
    if (!visible()) {
      invalidate()
      return
    }
    if (event.data?.type === 'holi:render-source:ready' && event.data.version === 1) {
      handshake()
      return
    }
    if (typeof event.data?.type !== 'string' || !event.data.type.startsWith('holi:render-source:'))
      return
    const report = parseRenderSourceReport(event.data)
    if (!report) {
      invalidate()
      return
    }
    if (report.nonce !== nonce || report.frameGeneration !== frameGeneration) return
    if (report.renderGeneration < generation) {
      invalidate()
      return
    }
    if (report.renderGeneration === generation) {
      if (report.status === status && report.fingerprint === fingerprint) return
      if (status !== 'pending' || report.status === 'pending') {
        invalidate()
        return
      }
    } else retire()
    generation = report.renderGeneration
    status = report.status
    fingerprint = report.fingerprint
    if (report.status === 'installed') installed(report.fingerprint)
    else retire()
  }
  window.addEventListener('message', receive)
  handshake()
  return () => {
    live = false
    window.removeEventListener('message', receive)
    retire()
  }
}
