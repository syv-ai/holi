import { atomWithStorage } from 'jotai/utils'

export type AppMode = 'documents' | 'agents'

export const appModeAtom = atomWithStorage<AppMode>('holi.app-mode', 'documents')
