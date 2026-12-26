import { MACHINE_STATE_DIR } from '@holi/shared'
import { removeStateFile, writeStateFile } from '../vault/state-files'

/** @public */
export const BRIDGE_ENV_FILE = '.holi/state/bridge.local.env'

const KEY = /^HOLI_[A-Z_]+$/
const VALUE = /^[0-9a-f]+$/

type BridgeVars = Readonly<Record<string, string>>

export interface BridgeEnv {
  contribute(remote: string, vars: BridgeVars): () => void
  attach(remote: string, root: string): Promise<void>
  detach(remote: string): Promise<void>
}

function bridgeEnvText(vars: BridgeVars): string {
  return Object.keys(vars)
    .sort()
    .map((key) => {
      const value = vars[key]!
      if (!KEY.test(key)) throw new Error(`${key} is not a HOLI_ key`)
      if (!VALUE.test(value)) throw new Error(`${key} is not digits or hex`)
      return `${key}=${value}\n`
    })
    .join('')
}

export function createBridgeEnv(
  log = (msg: string) => console.error(`[bridge] ${msg}`),
): BridgeEnv {
  const contributions = new Map<string, Set<BridgeVars>>()
  const roots = new Map<string, string>()
  const writes = new Map<string, Promise<void>>()

  const merged = (remote: string): Record<string, string> =>
    Object.assign({}, ...(contributions.get(remote) ?? []))

  const queue = (remote: string, work: () => Promise<void>): Promise<void> => {
    const next = (writes.get(remote) ?? Promise.resolve())
      .then(work)
      .catch((err: unknown) => log(`${BRIDGE_ENV_FILE} for ${remote}: ${String(err)}`))
    writes.set(remote, next)
    return next
  }

  const write = (remote: string): Promise<void> =>
    queue(remote, async () => {
      const root = roots.get(remote)
      if (root === undefined) return
      await writeStateFile(root, BRIDGE_ENV_FILE, bridgeEnvText(merged(remote)), { mode: 0o600 })
    })

  return {
    contribute(remote, vars) {
      bridgeEnvText(vars)
      const held = merged(remote)
      const taken = Object.keys(vars).find((key) => key in held)
      if (taken !== undefined) throw new Error(`${taken} is already contributed`)
      const own = { ...vars }
      let set = contributions.get(remote)
      if (set === undefined) contributions.set(remote, (set = new Set()))
      set.add(own)
      void write(remote)
      return () => {
        if (contributions.get(remote)?.delete(own)) void write(remote)
      }
    },

    attach(remote, root) {
      roots.set(remote, root)
      return write(remote)
    },

    detach(remote) {
      const root = roots.get(remote)
      roots.delete(remote)
      if (root === undefined) return Promise.resolve()
      return queue(remote, async () => {
        await removeStateFile(root, BRIDGE_ENV_FILE)
      })
    },
  }
}

export const JOB_ENV = 'HOLI_JOB'

export function shellJobId(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? `job=$(printf '%s' "\${CLAUDE_JOB_DIR:-}" | tr '\\134' '/' | sed 's|.*/||')`
    : 'job=${CLAUDE_JOB_DIR##*/}'
}

export function shellReadBridgeEnv(
  keys: readonly string[],
  { refuseLinks = false }: { refuseLinks?: boolean } = {},
): string[] {
  for (const key of keys) if (!KEY.test(key)) throw new Error(`${key} is not a HOLI_ key`)
  return [
    'holi_dir=$(pwd -P)',
    'while [ ! -f "$holi_dir/.holi/vault" ] && [ "$holi_dir" != / ]; do holi_dir=$(dirname "$holi_dir"); done',
    `holi_env="$holi_dir/${BRIDGE_ENV_FILE}"`,
    '[ -f "$holi_dir/.holi/vault" ] || holi_env=/dev/null',
    ...(refuseLinks
      ? [
          `for holi_part in .holi ${MACHINE_STATE_DIR} ${BRIDGE_ENV_FILE}; do [ ! -L "$holi_dir/$holi_part" ] || holi_env=/dev/null; done`,
        ]
      : []),
    ...keys.flatMap((key) => [
      `${key}=$({ grep '^${key}=' "$holi_env" | head -n 1 | cut -d= -f2-; } 2>/dev/null || true)`,
      `case "$${key}" in *[!0-9a-f]*) ${key}= ;; esac`,
    ]),
  ]
}
