const positive = (value) => Number.isSafeInteger(value) && value > 0
const correlation = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256

export function parseRenderSourceReport(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { type, version, nonce, frameGeneration, renderGeneration, status, fingerprint } = value
  if (
    type !== 'holi:render-source:report' ||
    version !== 1 ||
    !correlation(nonce) ||
    !positive(frameGeneration) ||
    !positive(renderGeneration) ||
    !['pending', 'installed', 'failed'].includes(status)
  )
    return null
  if (
    status === 'installed'
      ? typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)
      : fingerprint !== undefined
  )
    return null
  return {
    type,
    version,
    nonce,
    frameGeneration,
    renderGeneration,
    status,
    ...(status === 'installed' ? { fingerprint } : {}),
  }
}

export function createRenderSourceReporter() {
  const host = typeof window === 'undefined' ? null : window
  let handshake = null
  let latest = null
  let disposed = false
  const send = () => {
    if (!host || !handshake || !latest || disposed) return
    host.parent.postMessage(
      { type: 'holi:render-source:report', version: 1, ...handshake.correlation, ...latest },
      handshake.origin,
    )
  }
  const receive = (event) => {
    if (!host || host.parent === host || event.source !== host.parent || disposed) return
    const data = event.data
    if (
      !data ||
      data.type !== 'holi:render-source:handshake' ||
      data.version !== 1 ||
      !correlation(data.nonce) ||
      !positive(data.frameGeneration)
    )
      return
    handshake = {
      correlation: { nonce: data.nonce, frameGeneration: data.frameGeneration },
      origin: event.origin === 'null' ? '*' : event.origin,
    }
    send()
  }
  if (host && host.parent !== host) {
    host.addEventListener('message', receive)
    host.parent.postMessage({ type: 'holi:render-source:ready', version: 1 }, '*')
  }
  const report = (state) => {
    if (
      disposed ||
      !parseRenderSourceReport({
        type: 'holi:render-source:report',
        version: 1,
        nonce: 'local',
        frameGeneration: 1,
        ...state,
      })
    )
      return
    latest = state
    send()
  }
  const dispose = () => {
    if (!disposed && latest) {
      latest = { renderGeneration: latest.renderGeneration, status: 'failed' }
      send()
    }
    disposed = true
    handshake = null
    latest = null
    host?.removeEventListener('message', receive)
    host?.removeEventListener('pagehide', dispose)
  }
  if (host && host.parent !== host) host.addEventListener('pagehide', dispose)
  return {
    pending: (renderGeneration) => report({ renderGeneration, status: 'pending' }),
    installed: ({ renderGeneration, fingerprint }) =>
      report({ renderGeneration, status: 'installed', fingerprint }),
    failed: (renderGeneration) => report({ renderGeneration, status: 'failed' }),
    dispose,
  }
}
