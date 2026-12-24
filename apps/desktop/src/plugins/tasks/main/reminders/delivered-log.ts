import { parseSettingsText, SETTINGS_LOCAL_FILE, writeSettingsText } from '@holi/shared'
import { parseDocument } from 'yaml'
import { installedInfos } from '../../../../main/plugin-api'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { exactPathSync } from '@holi/shared/path-safety-node'
import type { Delivered } from './sweep'

export interface DeliveredLog {
  read(remote: string): Delivered
  readForAttempt(remote: string): Delivered
  markDelivered(remote: string, path: string, fireAt: string): void
  fallbackReceipts(): { has(remote: string, path: string, due: string): boolean }
  markFallback(remote: string, path: string, due: string): void
}

const settingsFile = (root: string) => join(root, SETTINGS_LOCAL_FILE)

function assertOwnedSettingsPath(root: string, file: string): void {
  const parent = dirname(SETTINGS_LOCAL_FILE)
  const resolvedParent = exactPathSync(root, parent)
  if (resolvedParent === null || resolvedParent !== join(realpathSync(root), parent))
    throw new Error(`settings directory is not canonical: ${file}`)
  try {
    const target = lstatSync(file)
    if (
      !target.isFile() ||
      exactPathSync(root, SETTINGS_LOCAL_FILE) !== join(realpathSync(root), SETTINGS_LOCAL_FILE)
    )
      throw new Error(`settings file is not a regular owned file: ${file}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function loadSettings(root: string): Record<string, unknown> {
  const file = settingsFile(root)
  assertOwnedSettingsPath(root, file)
  let text: string
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) throw new Error(`settings file is not regular: ${file}`)
      text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  const document = parseDocument(text)
  const value: unknown = document.toJS()
  if (
    document.errors.length > 0 ||
    (document.contents !== null &&
      (value === null || typeof value !== 'object' || Array.isArray(value)))
  )
    throw new Error(`settings file is invalid: ${file}`)
  return parseSettingsText(text)
}

function permissiveSettings(root: string): Record<string, unknown> {
  try {
    return loadSettings(root)
  } catch {
    return {}
  }
}

function validTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function newerDelivered(...values: Delivered[]): Delivered {
  const result: Delivered = {}
  for (const value of values) {
    for (const [path, timestamp] of Object.entries(value)) {
      if (
        validTimestamp(timestamp) &&
        (!validTimestamp(result[path]) || Date.parse(timestamp) > Date.parse(result[path]))
      )
        result[path] = timestamp
    }
  }
  return result
}

function writeSettings(root: string, settings: Record<string, unknown>): void {
  if (!existsSync(root)) throw new Error(`the vault folder is gone: ${root}`)
  const file = settingsFile(root)
  assertOwnedSettingsPath(root, file)
  mkdirSync(dirname(file), { recursive: true })
  let original: Buffer | null = null
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) throw new Error(`settings file is not regular: ${file}`)
      original = readFileSync(fd)
      new TextDecoder('utf-8', { fatal: true }).decode(original)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const tmp = `${file}.tmp`
  writeFileSync(tmp, writeSettingsText(settings, 'local', installedInfos()), 'utf8')
  try {
    let latest: Buffer | null = null
    try {
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        if (!fstatSync(fd).isFile()) throw new Error(`settings file is not regular: ${file}`)
        latest = readFileSync(fd)
      } finally {
        closeSync(fd)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (original === null ? latest !== null : latest === null || !latest.equals(original))
      throw new Error(`settings file changed while writing: ${file}`)
    renameSync(tmp, file)
  } finally {
    try {
      unlinkSync(tmp)
    } catch {}
  }
}

export function createDeliveredLog(rootFor: (remote: string) => string | null): DeliveredLog {
  return {
    read(remote) {
      const root = rootFor(remote)
      if (root === null) return {}
      const reminders = permissiveSettings(root).reminders
      return reminders && typeof reminders === 'object' ? (reminders as Delivered) : {}
    },
    readForAttempt(remote) {
      const root = rootFor(remote)
      if (root === null) return {}
      const reminders = loadSettings(root).reminders
      return reminders && typeof reminders === 'object' ? (reminders as Delivered) : {}
    },
    fallbackReceipts() {
      const cache = new Map<string, Record<string, unknown> | null>()
      return {
        has(remote, path, due) {
          if (!cache.has(remote)) {
            const root = rootFor(remote)
            const value = root === null ? null : loadSettings(root).overdueTaskReceipts
            cache.set(
              remote,
              value !== null && typeof value === 'object' && !Array.isArray(value)
                ? (value as Record<string, unknown>)
                : null,
            )
          }
          const receipts = cache.get(remote)
          return (
            receipts?.[`receipt-${encodeURIComponent(JSON.stringify([remote, path, due]))}`] ===
            true
          )
        },
      }
    },
    markFallback(remote, path, due) {
      const root = rootFor(remote)
      if (root === null) return
      const settings = loadSettings(root)
      const existing = settings.overdueTaskReceipts
      const receipts =
        existing !== null && typeof existing === 'object' && !Array.isArray(existing)
          ? (existing as Record<string, unknown>)
          : {}
      writeSettings(root, {
        ...settings,
        overdueTaskReceipts: {
          ...receipts,
          [`receipt-${encodeURIComponent(JSON.stringify([remote, path, due]))}`]: true,
        },
      })
    },
    markDelivered(remote, path, fireAt) {
      const root = rootFor(remote)
      if (root === null) return
      const settings = loadSettings(root)
      const reminders = newerDelivered(
        settings.reminders && typeof settings.reminders === 'object'
          ? (settings.reminders as Delivered)
          : {},
        { [path]: fireAt },
      )
      writeSettings(root, { ...settings, reminders })
    },
  }
}
