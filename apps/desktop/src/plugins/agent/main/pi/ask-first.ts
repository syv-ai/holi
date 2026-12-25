import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { nodeFallbackDir, type PluginCtx, type ToolGate } from '../../../../main/plugin-api'
import extension from './ask-first-extension.mjs?raw'

const EXTENSION_FILE = 'holi-asks-first.mjs'

export interface AskFirst {
  extension: string
  env: Record<string, string>
}

export function askFirstFor(
  ctx: Pick<PluginCtx, 'root' | 'toolGates' | 'privateRoute' | 'acceptOnce'>,
  binDir: string,
  sessionIsOpen: () => boolean,
): AskFirst | undefined {
  const gates = ctx.toolGates()
  if (gates.length === 0) return undefined
  const extension = writeExtension(ctx.root, binDir, gates)
  const { url, token } = ctx.privateRoute(`/agent/${randomUUID()}`, (body) => {
    const command = answeredCommand(body)
    if (command === null) return { status: 400 }
    if (!sessionIsOpen() || ctx.toolGates().length === 0) return { status: 403 }
    return { status: 200, body: ctx.acceptOnce(command) }
  })
  return { extension, env: { HOLI_ASK_URL: url, HOLI_ASK_TOKEN: token } }
}

function answeredCommand(body: string): { argv: string[]; stdin: string } | null {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { argv, stdin } = value as { argv?: unknown; stdin?: unknown }
  if (!Array.isArray(argv) || !argv.every((word) => typeof word === 'string')) return null
  return typeof stdin === 'string' ? { argv, stdin } : null
}

function writeExtension(root: string, binDir: string, gates: readonly ToolGate[]): string {
  const dir = join(binDir, '..', 'pi')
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
      node: join(nodeFallbackDir(binDir), 'node'),
      gates: gates.map(({ id, matchers, instead }) => ({ script: `${id}.mjs`, matchers, instead })),
    }),
  )
  const path = write(EXTENSION_FILE, extension)
  return process.platform === 'win32' ? relative(root, path) : path
}
