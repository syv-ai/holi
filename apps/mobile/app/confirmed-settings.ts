export type SettingsStore = {
  get(key: string): string | undefined
  set(key: string, value: string): void
  remove(key: string): void
  flush(): boolean
  keys?(): string[]
}

export function createConfirmedSettings(store: SettingsStore) {
  const poisoned = new Set<string>()
  const assertUsable = (key: string) => {
    if (poisoned.has(key)) throw new Error('Settings persistence is uncertain')
  }
  const change = (key: string, value: string | undefined) => {
    assertUsable(key)
    const previous = store.get(key)
    try {
      if (value === undefined) store.remove(key)
      else store.set(key, value)
      if (!store.flush()) throw new Error('Could not persist settings')
    } catch (error) {
      try {
        if (previous === undefined) store.remove(key)
        else store.set(key, previous)
        if (!store.flush()) throw new Error('Could not confirm settings rollback')
      } catch {
        poisoned.add(key)
      }
      throw error
    }
  }
  return {
    get(key: string) {
      assertUsable(key)
      return store.get(key)
    },
    set: (key: string, value: string) => change(key, value),
    remove: (key: string) => change(key, undefined),
    keys() {
      if (!store.keys) throw new Error('Settings key enumeration unavailable')
      return store.keys()
    },
  }
}
