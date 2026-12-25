import { shellJobId, shellReadBridgeEnv } from '../../../../main/plugin-api'

const EVENT = 'PermissionRequest'
const ROUTE = '/turn/ask?'

export const ASK_COMMAND = [
  shellJobId(),
  ...shellReadBridgeEnv(['HOLI_BRIDGE_PORT', 'HOLI_BRIDGE_TOKEN']),
  `if [ -n "$job" ] && [ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ]; then curl -s -m 2 -o /dev/null -X POST "http://127.0.0.1:$HOLI_BRIDGE_PORT${ROUTE}t=$HOLI_BRIDGE_TOKEN&job=$job" </dev/null >/dev/null 2>&1; fi`,
  'true',
].join('; ')

const OURS = { hooks: [{ type: 'command', command: ASK_COMMAND, async: true }] }

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const isOurs = (entry: unknown): boolean =>
  isObject(entry) &&
  Array.isArray(entry.hooks) &&
  entry.hooks.length === 1 &&
  isObject(entry.hooks[0]) &&
  typeof entry.hooks[0].command === 'string' &&
  entry.hooks[0].command.includes(ROUTE)

export function withAskHook(existing: unknown): Json {
  const hooks = isObject(existing) ? existing : {}
  const entries = Array.isArray(hooks[EVENT]) ? hooks[EVENT] : []
  return { ...hooks, [EVENT]: [...entries.filter((entry) => !isOurs(entry)), OURS] }
}
