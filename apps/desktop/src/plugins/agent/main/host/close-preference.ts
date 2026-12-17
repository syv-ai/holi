type ClosePreferenceDeps = {
  enabled(): Promise<boolean>
  active(): boolean
  keepAlive(): () => void
}

export function createAgentClosePreference(deps: ClosePreferenceDeps): () => Promise<boolean> {
  let release: (() => void) | undefined
  let generation = 0
  return async () => {
    const requested = ++generation
    const enabled = await deps.enabled()
    if (deps.active()) {
      if (enabled) release ??= deps.keepAlive()
      else if (requested === generation) {
        release?.()
        release = undefined
      }
    }
    return enabled
  }
}
