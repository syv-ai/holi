import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** @public */
export const HOOKS_LOG_FILE = '.holi/state/hooks.local.log'

const MAX_LINES = 2000

export async function appendHookLog(root: string, notes: string[]): Promise<void> {
  if (notes.length === 0) return
  const at = new Date().toISOString()
  const text = notes.map((note) => `${at}  ${note}`).join('\n') + '\n'
  const abs = join(root, HOOKS_LOG_FILE)

  try {
    await mkdir(dirname(abs), { recursive: true })
    await appendFile(abs, text, 'utf8')
    await trim(abs)
  } catch {}
}

/** @public */
export async function readHookLog(root: string): Promise<string> {
  return readFile(join(root, HOOKS_LOG_FILE), 'utf8').catch(() => '')
}

async function trim(abs: string): Promise<void> {
  const text = await readFile(abs, 'utf8')
  const lines = text.split('\n')
  const hasTrailing = lines.at(-1) === ''
  const body = hasTrailing ? lines.slice(0, -1) : lines
  if (body.length <= MAX_LINES) return
  await writeFile(abs, body.slice(-MAX_LINES).join('\n') + '\n', 'utf8')
}
