import { join } from 'node:path'
import { jsonFileStore, type JsonFileStore } from '../../../main/plugin-api'
import { parseHolisFile, type HolisFile } from './holis'

export const holisStore = (
  userData: string,
  onSetAside: (aside: string) => void,
): JsonFileStore<HolisFile> =>
  jsonFileStore(join(userData, 'holis.json'), parseHolisFile, {
    guard: { version: 1, onSetAside },
  })
