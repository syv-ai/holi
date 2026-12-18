export function prepareWindowClose(deps: {
  isQuitting: () => boolean
  isDestroyed: () => boolean
  request: () => Promise<'flushed' | 'failed' | 'timeout'>
  cancel?: () => void
  close: () => void
  lastWindow?: { isLast: () => boolean; quit: () => Promise<boolean> }
  showFailure: (result: 'failed' | 'timeout') => void
}) {
  let pending = false
  let approved = false
  return (event: { preventDefault: () => void }) => {
    if (deps.isQuitting() || approved) return
    event.preventDefault()
    if (pending) return
    pending = true
    void (async () => {
      try {
        const result = await deps.request()
        if (deps.isDestroyed()) return
        if (result !== 'flushed') {
          deps.showFailure(result)
          return
        }
        if (deps.lastWindow?.isLast()) {
          if (await deps.lastWindow.quit()) approved = true
          else deps.cancel?.()
          return
        }
        approved = true
        deps.close()
      } catch {
        deps.cancel?.()
        if (!deps.isDestroyed()) deps.showFailure('failed')
      } finally {
        pending = false
      }
    })()
  }
}
