/** Coordinates a single-use shutdown authorization shared by quit and updates. */
export function createQuitCoordinator(options: {
  confirm(): Promise<boolean>
  teardown(): Promise<boolean>
  recover(error: unknown): Promise<void>
}): { request(): Promise<boolean> } {
  let inProgress = false
  let completed = false

  return {
    request() {
      if (completed || inProgress) return Promise.resolve(false)
      inProgress = true
      const request = (async () => {
        let confirmed: boolean
        try {
          confirmed = await options.confirm()
        } catch {
          return false
        }
        if (!confirmed) return false
        try {
          const clean = await options.teardown()
          completed = clean
          return clean
        } catch (error) {
          try {
            await options.recover(error)
          } catch {
            // Recovery UI is best-effort; shutdown remains fail-closed.
          }
          return false
        }
      })()
      void request.finally(() => {
        inProgress = false
      })
      return request
    },
  }
}
