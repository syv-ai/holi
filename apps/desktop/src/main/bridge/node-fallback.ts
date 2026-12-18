import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { nodeFallbackDir } from '../bin'

const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

function script(execPath: string): string {
  return `#!/bin/sh
# Holi's last-resort node: the app's own executable, run as Node. Used only
# when no other node is on PATH ahead of this directory.
exec env ELECTRON_RUN_AS_NODE=1 ${quote(execPath)} "$@"
`
}

export async function installNodeFallback(userDataDir: string, execPath: string): Promise<string> {
  const dir = nodeFallbackDir(join(userDataDir, 'bin'))
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'node')
  await writeFile(path, script(execPath), { mode: 0o755 })
  await chmod(path, 0o755)
  return dir
}
