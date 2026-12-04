import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { jsonFileStore } from '../../../main/plugin-api'

const VERSION = 1

interface Receipt {
  hash: string
  expiresAt: number
}
interface ReceiptFile {
  version: 1
  receipts: Receipt[]
}

function parse(raw: unknown, text: string | null): ReceiptFile {
  if (raw === null && text === null) return { version: VERSION, receipts: [] }
  if (
    typeof raw !== 'object' ||
    raw === null ||
    (raw as { version?: unknown }).version !== VERSION ||
    !Array.isArray((raw as { receipts?: unknown }).receipts)
  )
    throw new Error('invalid Google calendar reminder receipts')
  const receipts = (raw as { receipts: unknown[] }).receipts
  if (
    !receipts.every((entry) => {
      if (typeof entry !== 'object' || entry === null) return false
      const item = entry as { hash?: unknown; expiresAt?: unknown }
      return (
        typeof item.hash === 'string' &&
        /^[a-f0-9]{64}$/.test(item.hash) &&
        typeof item.expiresAt === 'number' &&
        Number.isFinite(item.expiresAt)
      )
    })
  )
    throw new Error('invalid Google calendar reminder receipts')
  return { version: VERSION, receipts: receipts as Receipt[] }
}

export interface CalendarReminderReceipts {
  /** Persist a claim before notification; errors deliberately fail closed. */
  claim(identity: string, expiresAt: number, now: number): Promise<boolean>
}

export function createCalendarReminderReceipts(userData: string): CalendarReminderReceipts {
  const store = jsonFileStore<ReceiptFile>(
    join(userData, 'google-calendar-reminder-receipts.json'),
    parse,
    { mode: 0o600 },
  )
  return {
    async claim(identity, expiresAt, now) {
      if (expiresAt <= now) return false
      const hash = createHash('sha256').update(identity).digest('hex')
      let claimed = false
      await store.update((current) => {
        const receipts = current.receipts.filter((entry) => entry.expiresAt > now)
        if (receipts.some((entry) => entry.hash === hash)) return { version: VERSION, receipts }
        receipts.push({ hash, expiresAt })
        claimed = true
        return { version: VERSION, receipts }
      })
      return claimed
    },
  }
}
