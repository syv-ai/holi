import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { nodeFallbackDir, type ToolGate } from '../../../../main/plugin-api'
import extension from './ask-first-extension.mjs?raw'

const EXTENSION_FILE = 'holi-asks-first.mjs'

export function writeAskFirst(
  root: string,
  dir: string,
  binDir: string,
  gates: readonly ToolGate[],
): string | undefined {
  if (gates.length === 0) return undefined
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const write = (name: string, text: string): string => {
    const path = join(dir, name)
    writeFileSync(`${path}.tmp`, text, { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
    return path
  }
  for (const { id, script } of gates) write(`${id}.mjs`, script)
  write(
    'gates.json',
    JSON.stringify({
      binDir,
      node: join(nodeFallbackDir(binDir), 'node'),
      gates: gates.map(({ id, matchers, instead }) => ({ script: `${id}.mjs`, matchers, instead })),
    }),
  )
  const path = write(EXTENSION_FILE, extension)
  return process.platform === 'win32' ? relative(root, path) : path
}
