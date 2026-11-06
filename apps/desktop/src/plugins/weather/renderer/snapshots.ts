/**
 * The last finished picture of each landscape, so the start page shows it at
 * once while the live scene bakes behind it (docs/features/weather.md). Held
 * in memory for this window and in IndexedDB for the next launch; both are
 * best-effort, and a picture that cannot be kept is simply drawn again.
 */

const DB = 'holi-weather'
const STORE = 'snapshots'

/** One picture per landscape and theme (the sky melts into the theme's
 *  paper), and per framing: a change to how it is drawn bumps `FRAMING`, so
 *  an old picture is never shown under a new one. */
const FRAMING = 4
export const snapshotKey = (mood: string, theme: string) => `${mood}|${theme}|${FRAMING}`

const memory = new Map<string, string>()

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('indexedDB'))
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('indexedDB'))
    })
  } finally {
    db.close()
  }
}

/** The picture kept for `key` as an object URL, or null. */
export async function readSnapshot(key: string): Promise<string | null> {
  const held = memory.get(key)
  if (held !== undefined) return held
  try {
    const blob = await withStore<unknown>('readonly', (store) => store.get(key))
    if (!(blob instanceof Blob)) return null
    const url = URL.createObjectURL(blob)
    memory.set(key, url)
    return url
  } catch {
    return null
  }
}

/** The picture held in memory for `key`, without waiting. */
export const heldSnapshot = (key: string): string | null => memory.get(key) ?? null

/** Keep what `canvas` shows now as the picture for `key`. */
export function keepSnapshot(key: string, canvas: HTMLCanvasElement): void {
  canvas.toBlob((blob) => {
    if (blob === null) return
    const old = memory.get(key)
    memory.set(key, URL.createObjectURL(blob))
    if (old !== undefined) URL.revokeObjectURL(old)
    withStore('readwrite', (store) => store.put(blob, key)).catch(() => {})
  }, 'image/png')
}
