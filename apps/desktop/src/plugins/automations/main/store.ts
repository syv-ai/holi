import { join } from 'node:path'
import { jsonFileStore, type JsonFileStore } from '../../../main/plugin-api'
import { parseSchedulesFile, type SchedulesFile } from './scheduler'

export const schedulesStore = (
  userData: string,
  onSetAside: (aside: string) => void,
): JsonFileStore<SchedulesFile> =>
  jsonFileStore(join(userData, 'schedules.json'), parseSchedulesFile, {
    guard: { version: 1, onSetAside },
  })
