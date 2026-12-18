import { DatabaseSync } from 'node:sqlite'
import { rmSync } from 'node:fs'
import type { CalendarEvent } from './calendar'
import { applyLabelDelta, type MailThreadSummary } from './gmail'

const MAX_THREADS = 500

const SIDECARS = ['-wal', '-shm', '-journal']

export interface GoogleCache {
  ensureShape(): void
  latestMailListKey(key: string): string | null
  updateMailList<T>(write: () => T): T
  readThreads(key: string): MailThreadSummary[] | null
  writeThreads(key: string, threads: MailThreadSummary[]): void
  unreadableThreads(key: string): string[]
  updateUnreadableThreads(key: string, checked: string[], unreadable: string[]): string[]
  patchThread(id: string, change: { added: string[]; removed: string[] }): void
  dropThread(id: string): void
  readAgenda(key: string): CalendarEvent[] | null
  writeAgenda(key: string, events: CalendarEvent[]): void
  historyId(key: string): string | null
  setHistoryId(key: string, id: string | null): void
  destroy(): void
  retire(): void
  close(): void
}

const SHAPE_VERSION = '8'

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS threads (
    key      TEXT    NOT NULL,
    position INTEGER NOT NULL,
    id       TEXT    NOT NULL,
    json     TEXT    NOT NULL,
    PRIMARY KEY (key, position)
  );
  CREATE TABLE IF NOT EXISTS agenda (
    key      TEXT    NOT NULL,
    position INTEGER NOT NULL,
    json     TEXT    NOT NULL,
    PRIMARY KEY (key, position)
  );
  CREATE TABLE IF NOT EXISTS answered (
    kind TEXT NOT NULL,
    key  TEXT NOT NULL,
    PRIMARY KEY (kind, key)
  );
`

export function openGoogleCache(path: string): GoogleCache {
  let handle: DatabaseSync | null = open(path)
  let closed = false

  function database(): DatabaseSync {
    if (closed) throw new Error('the Google cache is closed')
    handle ??= open(path)
    return handle
  }

  function isAnswered(kind: string, key: string): boolean {
    return (
      database().prepare('SELECT 1 FROM answered WHERE kind = ? AND key = ?').get(kind, key) !==
      undefined
    )
  }

  function markAnswered(kind: string, key: string): void {
    database().prepare('INSERT OR REPLACE INTO answered (kind, key) VALUES (?, ?)').run(kind, key)
  }

  function unreadableThreads(key: string): string[] {
    const row = database()
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(`unreadableThreads:${key}`) as { value: string } | undefined
    return row ? (JSON.parse(row.value) as string[]) : []
  }

  return {
    ensureShape() {
      const read = (key: string): string | undefined =>
        (
          database().prepare('SELECT value FROM meta WHERE key = ?').get(key) as
            { value?: string } | undefined
        )?.value

      if (read('shape') === SHAPE_VERSION) return

      database().exec(
        'DELETE FROM threads; DELETE FROM agenda; DELETE FROM answered; DELETE FROM meta;',
      )
      database().prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('shape', SHAPE_VERSION)
    },

    latestMailListKey(key) {
      const row = database()
        .prepare(
          "SELECT key FROM answered WHERE kind = 'threads' AND (key = ? OR instr(key, ?) = 1) ORDER BY rowid DESC LIMIT 1",
        )
        .get(key, `${key}|identity:`) as { key: string } | undefined
      return row?.key ?? null
    },

    updateMailList(write) {
      const db = database()
      db.exec('BEGIN')
      try {
        const result = write()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },

    readThreads(key) {
      if (!isAnswered('threads', key)) return null
      const rows = database()
        .prepare('SELECT json FROM threads WHERE key = ? ORDER BY position')
        .all(key) as { json: string }[]
      return rows.map((row) => JSON.parse(row.json) as MailThreadSummary)
    },

    writeThreads(key, threads) {
      database().prepare('DELETE FROM threads WHERE key = ?').run(key)
      const insert = database().prepare(
        'INSERT INTO threads (key, position, id, json) VALUES (?, ?, ?, ?)',
      )
      threads.slice(0, MAX_THREADS).forEach((thread, position) => {
        insert.run(key, position, thread.id, JSON.stringify(thread))
      })
      markAnswered('threads', key)
    },

    unreadableThreads,

    updateUnreadableThreads(key, checked, unreadable) {
      const previous = unreadableThreads(key)
      if (!previous.length && !unreadable.length) return previous
      const pending = new Set(previous)
      for (const id of checked) pending.delete(id)
      for (const id of unreadable) pending.add(id)
      const ids = [...pending]
      if (previous.length === ids.length && previous.every((id, index) => ids[index] === id))
        return previous
      const storageKey = `unreadableThreads:${key}`
      if (ids.length)
        database()
          .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
          .run(storageKey, JSON.stringify(ids))
      else database().prepare('DELETE FROM meta WHERE key = ?').run(storageKey)
      return ids
    },

    patchThread(id, change) {
      const rows = database()
        .prepare('SELECT key, position, json FROM threads WHERE id = ?')
        .all(id) as { key: string; position: number; json: string }[]
      if (rows.length === 0) return

      const added = new Set(change.added)
      const removed = new Set(change.removed)
      const update = database().prepare(
        'UPDATE threads SET json = ? WHERE key = ? AND position = ?',
      )
      for (const row of rows) {
        const patched = applyLabelDelta(JSON.parse(row.json) as MailThreadSummary, {
          added,
          removed,
        })
        update.run(JSON.stringify(patched), row.key, row.position)
      }
    },

    dropThread(id) {
      database().prepare('DELETE FROM threads WHERE id = ?').run(id)
    },

    readAgenda(key) {
      if (!isAnswered('agenda', key)) return null
      const rows = database()
        .prepare('SELECT json FROM agenda WHERE key = ? ORDER BY position')
        .all(key) as { json: string }[]
      return rows.map((row) => JSON.parse(row.json) as CalendarEvent)
    },

    writeAgenda(key, events) {
      database().prepare('DELETE FROM agenda WHERE key = ?').run(key)
      const insert = database().prepare('INSERT INTO agenda (key, position, json) VALUES (?, ?, ?)')
      events.forEach((event, position) => {
        insert.run(key, position, JSON.stringify(event))
      })
      markAnswered('agenda', key)
    },

    historyId(key) {
      const row = database()
        .prepare('SELECT value FROM meta WHERE key = ?')
        .get(historyKey(key)) as { value?: string } | undefined
      return row?.value ?? null
    },

    setHistoryId(key, id) {
      if (id === null) database().prepare('DELETE FROM meta WHERE key = ?').run(historyKey(key))
      else
        database()
          .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
          .run(historyKey(key), id)
    },

    destroy() {
      handle?.close()
      handle = null
      removeFiles(path)
    },

    retire() {
      if (closed) return
      closed = true
      handle?.close()
      handle = null
      removeFiles(path)
    },

    close() {
      if (closed) return
      closed = true
      handle?.close()
      handle = null
    },
  }
}

function open(at: string): DatabaseSync {
  const opened = new DatabaseSync(at)
  try {
    opened.exec(SCHEMA)
    return opened
  } catch {
    opened.close()
    removeFiles(at)
    const fresh = new DatabaseSync(at)
    fresh.exec(SCHEMA)
    return fresh
  }
}

function historyKey(key: string): string {
  return `historyId:${key}`
}

function removeFiles(path: string): void {
  rmSync(path, { force: true })
  for (const suffix of SIDECARS) rmSync(`${path}${suffix}`, { force: true })
}
