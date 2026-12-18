import { describe, expect, it } from 'vitest'
import { createConfirmedSettings } from '../app/confirmed-settings'

function settingsStore(initial: Record<string, string> = {}) {
  const cache = new Map(Object.entries(initial))
  const persisted = new Map(cache)
  const flushResults: boolean[] = []
  return {
    values: { cache, persisted, flushResults },
    get(key: string) {
      return cache.get(key)
    },
    set(key: string, value: string) {
      cache.set(key, value)
    },
    remove(key: string) {
      cache.delete(key)
    },
    flush() {
      const result = flushResults.shift() ?? true
      if (result) {
        persisted.clear()
        for (const [key, value] of cache) persisted.set(key, value)
      }
      return result
    },
  }
}

describe('confirmed note settings', () => {
  it('confirms set and remove before exposing the new persisted value', () => {
    const backing = settingsStore({ key: 'old' })
    const settings = createConfirmedSettings(backing)
    settings.set('key', 'new')
    expect(settings.get('key')).toBe('new')
    expect(backing.values.persisted.get('key')).toBe('new')
    settings.remove('key')
    expect(settings.get('key')).toBeUndefined()
    expect(backing.values.persisted.has('key')).toBe(false)
  })

  it('restores the prior acknowledged value after a failed write', () => {
    const backing = settingsStore({ key: 'old' })
    const settings = createConfirmedSettings(backing)
    backing.values.flushResults.push(false, true)
    expect(() => settings.set('key', 'uncertain')).toThrow('Could not persist settings')
    expect(settings.get('key')).toBe('old')
    expect(backing.values.persisted.get('key')).toBe('old')
  })

  it('restores a removed value when removal cannot be flushed', () => {
    const backing = settingsStore({ key: 'old' })
    const settings = createConfirmedSettings(backing)
    backing.values.flushResults.push(false, true)
    expect(() => settings.remove('key')).toThrow('Could not persist settings')
    expect(settings.get('key')).toBe('old')
    expect(backing.values.persisted.get('key')).toBe('old')
  })

  it('refuses the key when rollback cannot be confirmed', () => {
    const backing = settingsStore({ key: 'old' })
    const settings = createConfirmedSettings(backing)
    backing.values.flushResults.push(false, false)
    expect(() => settings.set('key', 'uncertain')).toThrow('Could not persist settings')
    expect(() => settings.get('key')).toThrow('uncertain')
    expect(() => settings.remove('key')).toThrow('uncertain')
    expect(() => settings.set('key', 'later')).toThrow('uncertain')
  })
})
