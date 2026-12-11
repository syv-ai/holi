import { safeStorage } from 'electron'
import { join } from 'node:path'
import { createSpeechKeyStore, type SpeechKeyStore } from './speech-key'

export function speechKeyStore(userDataDir: string): SpeechKeyStore {
  return createSpeechKeyStore(join(userDataDir, 'speech-key.enc'), safeStorage)
}
