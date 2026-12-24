import { parseSettingsText, SETTINGS_LOCAL_FILE, writeSettingsText } from '@holi/shared'
import { parseDocument } from 'yaml'
import { installedInfos } from '../../../../main/plugin-api'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Delivered } from './sweep'

export interface DeliveredLog {
  read(remote: string): Delivered
  readForAttempt(remote: string): Delivered
  markDelivered(remote: string, path: string, fireAt: string): void
  fallbackReceipts(): { has(remote: string, path: string, due: string): boolean }
  markFallback(remote: string, path: string, due: string): void
}

const settingsFile = (root: string) => join(root, SETTINGS_LOCAL_FILE)

function loadSettings(root: string): Record<string, unknown> {
  const file = settingsFile(root)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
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
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, writeSettingsText(settings, 'local', installedInfos()), 'utf8')
  renameSync(tmp, file)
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
