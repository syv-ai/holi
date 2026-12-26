import { appendStateFile, readStateFile, writeStateFile } from '../state-files'

/** @public */
export const HOOKS_LOG_FILE = '.holi/state/hooks.local.log'

const MAX_LINES = 2000

export async function appendHookLog(root: string, notes: string[]): Promise<void> {
  if (notes.length === 0) return
  const at = new Date().toISOString()
  const text = notes.map((note) => `${at}  ${note}`).join('\n') + '\n'

  try {
    if (await appendStateFile(root, HOOKS_LOG_FILE, text)) await trim(root)
  } catch {}
}

/** @public */
export async function readHookLog(root: string): Promise<string> {
  return (await readStateFile(root, HOOKS_LOG_FILE).catch(() => null)) ?? ''
}

async function trim(root: string): Promise<void> {
  const text = (await readStateFile(root, HOOKS_LOG_FILE)) ?? ''
  const lines = text.split('\n')
  const hasTrailing = lines.at(-1) === ''
  const body = hasTrailing ? lines.slice(0, -1) : lines
  if (body.length <= MAX_LINES) return
  await writeStateFile(root, HOOKS_LOG_FILE, body.slice(-MAX_LINES).join('\n') + '\n')
}
