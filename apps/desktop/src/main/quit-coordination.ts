export function createQuitCoordinator(options: {
  vaultStartup?: Promise<void>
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
          if (options.vaultStartup) await options.vaultStartup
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
          } catch {}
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
