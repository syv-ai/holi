import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CapabilityError,
  jsonFileStore,
  JsonFileUnreadableError,
  type ActivityLevel,
  type JsonFileStore,
} from '../../../main/plugin-api'
import { parseSchedulesFile, type SchedulesFile } from './scheduler'

const NEWER =
  'The automation approvals on this computer were written by a newer Holi. Update Holi to use them. Nothing is turned on or run until then.'
const STUCK =
  'Holi cannot read its automation approvals on this computer, and could not set the damaged file aside. Nothing is turned on or run until that folder can be written.'
const SET_ASIDE =
  'The automation approvals and run history on this computer could not be read and were set aside. Every automation is off until it is turned on again.'

const unavailable = (error: unknown): never => {
  if (!(error instanceof JsonFileUnreadableError)) throw error
  throw new CapabilityError('UNAVAILABLE', error.reason === 'newer' ? NEWER : STUCK)
}

export function schedulesStore(
  userData: string,
  log: (level: ActivityLevel, message: string, detail?: string) => void,
): JsonFileStore<SchedulesFile> {
  const path = join(userData, 'schedules.json')
  const store = jsonFileStore(path, parseSchedulesFile, {
    guard: { version: 1, onSetAside: (aside) => log('warn', SET_ASIDE, aside) },
  })
  let cached: { stamp: string; value: SchedulesFile } | undefined
  return {
    async read() {
      const info = await stat(path, { bigint: true }).catch(() => null)
      const stamp =
        info === null ? null : [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(':')
      if (cached?.stamp === stamp) return cached.value
      const value = await store.read().catch(unavailable)
      cached = stamp === null ? undefined : { stamp, value }
      return value
    },
    async update(change, stillOwned, publishOwned) {
      const next = await store.update(change, stillOwned, publishOwned).catch(unavailable)
      cached = undefined
      return next
    },
  }
}
