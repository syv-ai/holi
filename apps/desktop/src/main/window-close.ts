export function prepareWindowClose(deps: {
  isQuitting: () => boolean
  isDestroyed: () => boolean
  request: () => Promise<'flushed' | 'failed' | 'timeout'>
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
    void deps.request().then(
      (result) => {
        pending = false
        if (deps.isDestroyed()) return
        if (result !== 'flushed') {
          deps.showFailure(result)
          return
        }
        if (deps.lastWindow?.isLast()) {
          void deps.lastWindow.quit().then(
            (quit) => {
              if (quit && !deps.isDestroyed()) approved = true
            },
            () => {
              if (!deps.isDestroyed()) deps.showFailure('failed')
            },
          )
          return
        }
        approved = true
        deps.close()
      },
      () => {
        pending = false
        if (!deps.isDestroyed()) deps.showFailure('failed')
      },
    )
  }
}
