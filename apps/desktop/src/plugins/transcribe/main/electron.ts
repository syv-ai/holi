import { join } from 'node:path'
import type { SafeStorageLike } from '../../../main/plugin-api'
import { createSpeechKeyStore, type SpeechKeyStore } from './speech-key'

export function speechKeyStore(userDataDir: string, credentials: SafeStorageLike): SpeechKeyStore {
  return createSpeechKeyStore(join(userDataDir, 'speech-key.enc'), credentials)
}
