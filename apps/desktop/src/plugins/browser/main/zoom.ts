import { join } from 'node:path'
import { jsonFileStore, type JsonFileStore } from '../../../main/plugin-api'
import { savedZoom, stepZoom, type ZoomStep } from '../shared/zoom'

export interface BrowserZoom {
  factor(): number
  step(step: ZoomStep): number
  follow(changed: () => void): () => void
}

interface Level {
  factor: number
  store: JsonFileStore<{ factor: number }>
  followers: Set<() => void>
}

const levels = new Map<string, Promise<Level>>()

function load(path: string): Promise<Level> {
  let level = levels.get(path)
  if (level === undefined) {
    const store = jsonFileStore(path, (raw) => ({ factor: savedZoom(raw) }), { guard: false })
    level = store
      .read()
      .catch(() => ({ factor: 1 }))
      .then(({ factor }) => ({ factor, store, followers: new Set<() => void>() }))
    levels.set(path, level)
  }
  return level
}

export async function browserZoom(userData: string): Promise<BrowserZoom> {
  const level = await load(join(userData, 'browser-zoom.json'))
  return {
    factor: () => level.factor,
    step(step) {
      const next = stepZoom(level.factor, step)
      if (next === level.factor) return next
      level.factor = next
      for (const changed of level.followers) changed()
      void level.store.update(() => ({ factor: next })).catch(() => {})
      return next
    },
    follow(changed) {
      level.followers.add(changed)
      return () => {
        level.followers.delete(changed)
      }
    },
  }
}
