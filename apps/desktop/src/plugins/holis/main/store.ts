import { join } from 'node:path'
import {
  CapabilityError,
  jsonFileStore,
  JsonFileUnreadableError,
  type ActivityLevel,
  type JsonFileStore,
} from '../../../main/plugin-api'
import { parseHolisFile, type HolisFile } from './holis'

const NEWER =
  'The Holi approvals on this computer were written by a newer Holi. Update Holi to use them. Nothing is approved or run until then.'
const STUCK =
  'Holi cannot read its Holi approvals on this computer, and could not set the damaged file aside. Nothing is approved or run until that folder can be written.'
const SET_ASIDE =
  'The Holi approvals on this computer could not be read and were set aside. Every Holi needs approval again.'

const unavailable = (error: unknown): never => {
  if (!(error instanceof JsonFileUnreadableError)) throw error
  throw new CapabilityError('UNAVAILABLE', error.reason === 'newer' ? NEWER : STUCK)
}

export function holisStore(
  userData: string,
  log: (level: ActivityLevel, message: string, detail?: string) => void,
): JsonFileStore<HolisFile> {
  const store = jsonFileStore(join(userData, 'holis.json'), parseHolisFile, {
    guard: { version: 1, onSetAside: (aside) => log('warn', SET_ASIDE, aside) },
  })
  return {
    read: () => store.read().catch(unavailable),
    update: (change, stillOwned, publishOwned) =>
      store.update(change, stillOwned, publishOwned).catch(unavailable),
  }
}
