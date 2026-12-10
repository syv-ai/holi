import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DAY_MS, formatDate, localDate, parseDate } from '@holi/shared'

export const WORK_LOG_DIR = '.holi/state/log'

export const WORK_LOG_KEEP_DAYS = 30

export const workLogPath = (at: Date): string => `${WORK_LOG_DIR}/${localDate(at)}.local.md`

function workLogLine(at: Date, text: string): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `- ${pad(at.getHours())}:${pad(at.getMinutes())} ${text.replace(/\s*\n\s*/g, ' ').trim()}\n`
}

export async function appendWorkLog(root: string, at: Date, text: string): Promise<void> {
  const path = join(root, workLogPath(at))
  await mkdir(dirname(path), { recursive: true })
  await appendFile(path, workLogLine(at, text), 'utf8')
}

export function staleWorkLogs(names: string[], today: string, keep: number): string[] {
  const first = parseDate(today)
  if (first === null) return []
  const oldest = formatDate(first - (keep - 1) * DAY_MS)
  return names.filter((name) => {
    const day = /^(\d{4}-\d{2}-\d{2})\.local\.md$/.exec(name)?.[1]
    return day !== undefined && parseDate(day) !== null && day < oldest
  })
}
