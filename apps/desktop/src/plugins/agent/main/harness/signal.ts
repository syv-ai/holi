import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { shellReadBridgeEnv, type BridgeRoute } from '../../../../main/plugin-api'
import { SESSION_ENV } from '../codex'
import { CONVERSATION_ID, PTY_SESSION_ID } from '../host/pty-sessions'
import type { RouteServer } from '../provider'

const SIGNAL_COMMAND = 'holi-signal'
const SIGNAL_ROUTE = '/agent/signal'

const USAGE =
  'usage: holi-signal turn-end [--conversation <uuid>] | holi-signal status [--context <percent>] [--model <name>]'

/** @public */
export const SIGNAL_SCRIPT = [
  '#!/bin/sh',
  `# ${SIGNAL_COMMAND}: tell Holi about the agent session this runs in. Written by Holi.`,
  'kind=$1',
  `case "$kind" in turn-end|status) shift ;; *) echo '${USAGE}' >&2; exit 2 ;; esac`,
  `case "\${${SESSION_ENV}:-}" in p*) ;; *) exit 0 ;; esac`,
  `case "$${SESSION_ENV}" in *[!0-9a-fp]*) exit 0 ;; esac`,
  ...shellReadBridgeEnv(['HOLI_BRIDGE_PORT', 'HOLI_BRIDGE_TOKEN'], { refuseLinks: true }),
  '[ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ] || exit 0',
  'n=$#',
  'while [ "$n" -gt 0 ]; do set -- "$@" --data-urlencode "arg=$1"; shift; n=$((n - 1)); done',
  `curl -s -m 2 -o /dev/null --data-urlencode "kind=$kind" "$@" "http://127.0.0.1:$HOLI_BRIDGE_PORT${SIGNAL_ROUTE}?t=$HOLI_BRIDGE_TOKEN&session=$${SESSION_ENV}" >/dev/null 2>&1`,
  'exit 0',
  '',
].join('\n')

export async function installSignalCommand(binDir: string): Promise<void> {
  const path = join(binDir, SIGNAL_COMMAND)
  const now = await readFile(path, 'utf8').catch(() => null)
  if (now === SIGNAL_SCRIPT) return
  await mkdir(binDir, { recursive: true })
  const temporary = `${path}.tmp`
  await writeFile(temporary, SIGNAL_SCRIPT, { mode: 0o755 })
  await chmod(temporary, 0o755)
  await rename(temporary, path)
}

type Signal =
  | { kind: 'turn-end'; conversationId?: string }
  | { kind: 'status'; contextPercent?: number; model?: string }

/** @public */
export function readSignal(body: string): Signal | null {
  const form = new URLSearchParams(body)
  const args = form.getAll('arg')
  const option = (name: string): string | undefined => {
    const at = args.lastIndexOf(`--${name}`)
    return at === -1 ? undefined : args[at + 1]
  }
  switch (form.get('kind')) {
    case 'turn-end': {
      const conversation = option('conversation')
      return conversation !== undefined && CONVERSATION_ID.test(conversation)
        ? { kind: 'turn-end', conversationId: conversation }
        : { kind: 'turn-end' }
    }
    case 'status': {
      const context = Number(option('context'))
      const model = option('model')?.trim()
      return {
        kind: 'status',
        ...(Number.isFinite(context) && context >= 0 && context <= 100
          ? { contextPercent: Math.round(context) }
          : {}),
        ...(model !== undefined && model !== '' ? { model: model.slice(0, 80) } : {}),
      }
    }
    default:
      return null
  }
}

export interface SignalRouteDeps {
  onSignal(remote: string, session: string, signal: Signal): void
}

export function registerSignalRoute(server: RouteServer, deps: SignalRouteDeps): () => void {
  const route: BridgeRoute = {
    body: 'text',
    handle(remote, query, body) {
      const session = query.get('session') ?? ''
      const signal = readSignal(body)
      if (PTY_SESSION_ID.test(session) && signal !== null) deps.onSignal(remote, session, signal)
      return { status: 204 }
    },
  }
  return server.route(SIGNAL_ROUTE, route)
}
