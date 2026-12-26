import { randomBytes } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MACHINE_STATE_DIR } from '@holi/shared'
import { writeStateFile } from './state-files'

/** @public */
export const OUT_DIR = `${MACHINE_STATE_DIR}/out`

const KEEP = 50

export async function writeOut(
  root: string,
  data: string,
  { ext, tag }: { ext: string; tag?: string },
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const parts = [
    'spill',
    stamp,
    ...(tag === undefined ? [] : [tag]),
    randomBytes(3).toString('hex'),
  ]
  const rel = `${OUT_DIR}/${parts.join('-')}.local.${ext}`
  if (!(await writeStateFile(root, rel, data))) throw new Error(`${rel} is in a linked folder`)
  await prune(join(root, OUT_DIR))
  return rel
}

async function prune(dir: string): Promise<void> {
  try {
    const names = (await readdir(dir))
      .filter((n) => n.startsWith('spill-') && n.includes('.local.'))
      .sort()
    await Promise.all(names.slice(0, -KEEP).map((n) => rm(join(dir, n), { force: true })))
  } catch {}
}
