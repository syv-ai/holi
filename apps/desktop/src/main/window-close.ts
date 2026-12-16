export function prepareWindowClose(deps: {
  isQuitting: () => boolean
  isDestroyed: () => boolean
  request: () => Promise<'flushed' | 'failed' | 'timeout'>
  close: () => void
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
