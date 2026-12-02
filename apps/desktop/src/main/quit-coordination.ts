/** Coordinates the one confirmed shutdown path shared by ordinary quit and updates. */
export function createQuitCoordinator(options: {
  confirm(): Promise<boolean>
  teardown(): Promise<boolean>
  recover(error: unknown): Promise<void>
}): { request(): Promise<boolean> } {
  let inFlight: Promise<boolean> | null = null
  let completed = false

  return {
    request() {
      if (completed) return Promise.resolve(true)
      if (inFlight) return inFlight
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
      inFlight = request
      void request.finally(() => {
        if (inFlight === request) inFlight = null
      })
      return request
    },
  }
}
