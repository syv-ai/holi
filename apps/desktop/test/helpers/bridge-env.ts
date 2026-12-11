import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRIDGE_ENV_FILE } from '../../src/main/bridge/env-file'

export async function writeVaultEnv(root: string, text: string | null): Promise<void> {
  await mkdir(join(root, '.holi/state'), { recursive: true })
  await writeFile(join(root, '.holi/vault'), '', 'utf8')
  if (text === null) await rm(join(root, BRIDGE_ENV_FILE), { force: true })
  else await writeFile(join(root, BRIDGE_ENV_FILE), text, { mode: 0o600 })
}

export const bridgeLines = (port: number | string, token: string): string =>
  `HOLI_BRIDGE_PORT=${port}\nHOLI_BRIDGE_TOKEN=${token}\n`
