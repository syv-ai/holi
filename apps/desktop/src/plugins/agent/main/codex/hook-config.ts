import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { exactPath, exactPathSync } from '@holi/shared/path-safety-node'
import { withFileLock, writeAtomic } from '../../../../main/plugin-api'
import { SCRATCHPAD_GUIDANCE_HOOK } from '../scratchpad-guidance'

const CONFIG_REL = vaultRelPath('.codex/hooks.json')
type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const SESSION_START_PREFIX = [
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
].join('; ')

const SESSION_START_COMMAND = `${SESSION_START_PREFIX}; holi_context=$(curl --noproxy '*' -s -f -m 2 -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:$HOLI_BRIDGE_PORT/codex/session-start?t=$HOLI_BRIDGE_TOKEN&session=$HOLI_AGENT_SESSION&generation=$HOLI_AGENT_GENERATION" 2>/dev/null) && printf '%s' "$holi_context" || true`
const LEGACY_SESSION_START_COMMAND = `${SESSION_START_PREFIX}; curl -s -m 2 -o /dev/null -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:$HOLI_BRIDGE_PORT/codex/session-start?t=$HOLI_BRIDGE_TOKEN&session=$HOLI_AGENT_SESSION&generation=$HOLI_AGENT_GENERATION" >/dev/null 2>&1 || true`

const LEGACY_SESSION_START_WINDOWS_COMMAND = `powershell.exe -NoLogo -NoProfile -NonInteractive -Command "& { $ErrorActionPreference = 'SilentlyContinue'; $session = $env:HOLI_AGENT_SESSION; $generation = $env:HOLI_AGENT_GENERATION; $root = $env:HOLI_AGENT_VAULT_ROOT; if ($session -cnotmatch '^p[0-9a-f]{12}$' -or $generation -cnotmatch '^[0-9a-f]{32}$' -or [string]::IsNullOrWhiteSpace($root) -or -not (Test-Path -LiteralPath (Join-Path $root '.holi/vault') -PathType Leaf)) { exit 0 }; $envFile = Join-Path $root '.holi/state/bridge.local.env'; if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) { exit 0 }; $lines = Get-Content -LiteralPath $envFile; $portLine = $lines | Where-Object { $_ -match '^HOLI_BRIDGE_PORT=' } | Select-Object -First 1; $tokenLine = $lines | Where-Object { $_ -match '^HOLI_BRIDGE_TOKEN=' } | Select-Object -First 1; if (-not $portLine -or -not $tokenLine) { exit 0 }; $port = $portLine.Substring('HOLI_BRIDGE_PORT='.Length); $token = $tokenLine.Substring('HOLI_BRIDGE_TOKEN='.Length); if ($port -notmatch '^[0-9]{1,5}$' -or [int]$port -lt 1 -or [int]$port -gt 65535 -or $token -cnotmatch '^[0-9a-f]+$') { exit 0 }; try { Add-Type -AssemblyName System.Net.Http -ErrorAction Stop; $inputText = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8).ReadToEnd(); $handler = [System.Net.Http.HttpClientHandler]::new(); $handler.UseProxy = $false; $client = [System.Net.Http.HttpClient]::new($handler); $client.Timeout = [TimeSpan]::FromSeconds(2); $content = [System.Net.Http.StringContent]::new($inputText, [System.Text.Encoding]::UTF8, 'application/json'); $uri = 'http://127.0.0.1:' + $port + '/codex/session-start?t=' + $token + '&session=' + $session + '&generation=' + $generation; $response = $client.PostAsync($uri, $content).GetAwaiter().GetResult(); $response.Dispose(); $content.Dispose(); $client.Dispose(); $handler.Dispose() } catch { exit 0 } }"`

const SESSION_START_WINDOWS_COMMAND = LEGACY_SESSION_START_WINDOWS_COMMAND.replace(
  '$response.Dispose();',
  'if ($response.IsSuccessStatusCode) { $outputText = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult(); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::Out.Write($outputText) }; $response.Dispose();',
)

/** Merge the vault-local native SessionStart hook without touching personal Codex config. */
export async function reconcileCodexSessionStart(
  vaultRoot: string,
  command: string = SESSION_START_COMMAND,
): Promise<void> {
  const root = await realpath(vaultRoot)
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
    let upgraded = false
    const nextGroups = groups.map((group) => {
      if (!isObject(group) || !Array.isArray(group.hooks)) return group
      let changed = false
      const entries = group.hooks.map((entry) => {
        if (!isObject(entry)) return entry
        const legacy =
          command === SESSION_START_COMMAND && entry.command === LEGACY_SESSION_START_COMMAND
        if (entry.command !== command && !legacy) return entry
        const windowsOwned =
          entry.command_windows === undefined &&
          (entry.commandWindows === undefined ||
            entry.commandWindows === LEGACY_SESSION_START_WINDOWS_COMMAND)
        const updateWindows = windowsOwned && entry.commandWindows !== SESSION_START_WINDOWS_COMMAND
        if (!legacy && !updateWindows) return entry
        changed = true
        upgraded = true
        return {
          ...entry,
          command,
          ...(updateWindows ? { commandWindows: SESSION_START_WINDOWS_COMMAND } : {}),
        }
      })
      return changed ? { ...group, hooks: entries } : group
    })
    const guidancePresent = groups.some(
      (group) =>
        isObject(group) &&
        Array.isArray(group.hooks) &&
        group.hooks.some((entry) => isObject(entry) && entry.command === SCRATCHPAD_GUIDANCE_HOOK),
    )
    const alreadyPresent = nextGroups.some(
      (group) =>
        isObject(group) &&
        Array.isArray(group.hooks) &&
        group.hooks.some((entry) => isObject(entry) && entry.command === command),
    )
    if (alreadyPresent && !upgraded && guidancePresent) return

    const baseGroups = alreadyPresent
      ? nextGroups
      : [
          ...groups,
          {
            hooks: [{ type: 'command', command, commandWindows: SESSION_START_WINDOWS_COMMAND }],
          },
        ]
    const nextHooks = {
      ...hooks,
      SessionStart: guidancePresent
        ? baseGroups
        : [
            ...baseGroups,
            {
              hooks: [
                {
                  type: 'command',
                  command: SCRATCHPAD_GUIDANCE_HOOK,
                  commandWindows: SCRATCHPAD_GUIDANCE_HOOK,
                },
              ],
            },
          ],
    }
    const next = { ...config, hooks: nextHooks }
    await assertOwned()
    await writeAtomic(root, rel, `${JSON.stringify(next, null, 2)}\n`, assertOwned)
  })
}
