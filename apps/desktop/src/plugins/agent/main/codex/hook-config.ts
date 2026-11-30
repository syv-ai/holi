import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { exactPath, exactPathSync } from '@holi/shared/path-safety-node'
import { withFileLock, writeAtomic } from '../../../../main/plugin-api'

const CONFIG_REL = vaultRelPath('.codex/hooks.json')
type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Native Codex hook: the event JSON is passed to Holi unchanged over stdin.
 * @public Used by Windows script-execution coverage.
 */
export const SESSION_START_COMMAND = [
  `case "\${HOLI_AGENT_SESSION:-}" in p????????????) ;; *) exit 0 ;; esac`,
  `case "$HOLI_AGENT_SESSION" in *[!0-9a-fp]*) exit 0 ;; esac`,
  `case "\${HOLI_AGENT_GENERATION:-}" in *[!0-9a-f]*|'') exit 0 ;; esac`,
  '[ "${#HOLI_AGENT_GENERATION}" -eq 32 ] || exit 0',
  `holi_dir="\${HOLI_AGENT_VAULT_ROOT:-}"`,
  '[ -n "$holi_dir" ] && [ -f "$holi_dir/.holi/vault" ] || exit 0',
  'holi_env="$holi_dir/.holi/state/bridge.local.env"',
  'HOLI_BRIDGE_PORT=$(grep \'^HOLI_BRIDGE_PORT=\' "$holi_env" 2>/dev/null | head -n 1 | cut -d= -f2-)',
  'HOLI_BRIDGE_TOKEN=$(grep \'^HOLI_BRIDGE_TOKEN=\' "$holi_env" 2>/dev/null | head -n 1 | cut -d= -f2-)',
  'case "$HOLI_BRIDGE_PORT$HOLI_BRIDGE_TOKEN" in *[!0-9a-f]*) exit 0 ;; esac',
  '[ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ] || exit 0',
  `curl -s -m 2 -o /dev/null -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:$HOLI_BRIDGE_PORT/codex/session-start?t=$HOLI_BRIDGE_TOKEN&session=$HOLI_AGENT_SESSION&generation=$HOLI_AGENT_GENERATION" >/dev/null 2>&1 || true`,
].join('; ')

/** Merge the vault-local native SessionStart hook without touching personal Codex config. */
export async function reconcileCodexSessionStart(
  root: string,
  command: string = SESSION_START_COMMAND,
): Promise<void> {
  const rel = CONFIG_REL
  const initialPath = await exactPath(root, rel)
  if (initialPath === null) throw new Error('Codex hooks config path is not owned by vault')
  const path = join(root, rel)
  const lockedPath = initialPath

  await withFileLock(lockedPath, async () => {
    const assertOwned = async (): Promise<void> => {
      const current = await exactPath(root, rel)
      if (current === null || current !== initialPath || exactPathSync(root, rel) !== initialPath)
        throw new Error('Codex hooks config path is not owned by vault')
    }
    await assertOwned()
    let text: string | null = null
    try {
      await lstat(path)
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    let config: Json
    if (text === null) config = {}
    else {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new Error(`Malformed Codex hooks config: ${rel}`)
      }
      if (!isObject(parsed)) throw new Error(`Malformed Codex hooks config: ${rel}`)
      config = parsed
    }

    let hooks: Json
    if (config.hooks === undefined) hooks = {}
    else if (isObject(config.hooks)) hooks = config.hooks
    else throw new Error(`Malformed Codex hooks config: ${rel}`)

    let groups: unknown[]
    if (hooks.SessionStart === undefined) groups = []
    else if (Array.isArray(hooks.SessionStart)) groups = hooks.SessionStart
    else throw new Error(`Malformed Codex hooks config: ${rel}`)
    const alreadyPresent = groups.some(
      (group) =>
        isObject(group) &&
        Array.isArray(group.hooks) &&
        group.hooks.some((entry) => isObject(entry) && entry.command === command),
    )
    if (alreadyPresent) return

    const nextHooks = {
      ...hooks,
      SessionStart: [...groups, { hooks: [{ type: 'command', command }] }],
    }
    const next = { ...config, hooks: nextHooks }
    await assertOwned()
    await writeAtomic(root, rel, `${JSON.stringify(next, null, 2)}\n`, assertOwned)
  })
}
