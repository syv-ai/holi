import {
  seedFolder,
  shellJobId,
  shellReadBridgeEnv,
  type MergeFile,
  type SeedContribution,
  type SettingsFragment,
  type ToolGate,
} from '../../../../main/plugin-api'
import { hookScript, LOCAL_SETTINGS, mergeClaudeSettings, readSettings, SETTINGS } from './settings'
import { SCRATCHPAD_GUIDANCE_HOOK } from '../scratchpad-guidance'

const folder = seedFolder(
  import.meta.glob(['./vault/**', '!**/.DS_Store'], {
    query: '?raw',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
)

const LEGACY_STATUS_LINE = [
  'input=$(cat)',
  `printf '%s' "$input" | jq -j '[.model.display_name, (.context_window.used_percentage // empty | round | tostring + "% context")] | map(select(. != null and . != "")) | join(" · ")'`,
  `if [ -n "\${CLAUDE_JOB_DIR:-}" ]; then ${shellReadBridgeEnv(['HOLI_BRIDGE_PORT', 'HOLI_BRIDGE_TOKEN']).join('; ')}; if [ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ]; then printf '%s' "$input" | curl -s -m 2 -o /dev/null -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:$HOLI_BRIDGE_PORT/statusline?t=$HOLI_BRIDGE_TOKEN&job=\${CLAUDE_JOB_DIR##*/}" >/dev/null 2>&1 & fi; fi`,
  'true',
].join('; ')

const STATUS_FORMATTER = `let s=\"\";process.stdin.setEncoding(\"utf8\");process.stdin.on(\"data\",c=>s+=c);process.stdin.on(\"end\",()=>{try{const x=JSON.parse(s);const m=x?.model?.display_name;const n=x?.context_window?.used_percentage;const a=[];if(typeof m===\"string\"&&m)a.push(m);if(typeof n===\"number\"&&Number.isFinite(n))a.push(Math.floor(n+0.5)+\"% context\");process.stdout.write(a.join(\" · \"))}catch{}})`

/** @public */
export const POSIX_STATUS_LINE = LEGACY_STATUS_LINE

/** @public */
export const WINDOWS_STATUS_LINE = [
  'input=$(cat)',
  `if command -v jq >/dev/null 2>&1; then printf '%s' "$input" | jq -j '[.model.display_name, (.context_window.used_percentage // empty | round | tostring + "% context")] | map(select(. != null and . != "")) | join(" · ")' 2>/dev/null; else printf '%s' "$input" | node -e '${STATUS_FORMATTER}'; fi`,
  `${shellJobId('win32')}; case "$job" in ???????? ) case "$job" in *[!0-9a-f]* ) job= ;; esac ;; *) job= ;; esac; if [ -n "$job" ]; then ${shellReadBridgeEnv(['HOLI_BRIDGE_PORT', 'HOLI_BRIDGE_TOKEN']).join('; ')}; if [ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ]; then printf '%s' "$input" | curl -s -m 2 -o /dev/null -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:$HOLI_BRIDGE_PORT/statusline?t=$HOLI_BRIDGE_TOKEN&job=$job" >/dev/null 2>&1 & fi; fi`,
  'true',
].join('; ')

/** @public */
export const STATUS_LINE = process.platform === 'win32' ? WINDOWS_STATUS_LINE : POSIX_STATUS_LINE

const OFF_SKILLS = [
  'code-review',
  'simplify',
  'security-review',
  'run',
  'init',
  'claude-api',
  'workflow-authoring',
  'update-config',
  'fewer-permission-prompts',
  'keybindings-help',
  'import-memory',
  'schedule',
]

const CONNECTORS_OFF = { disableClaudeAiConnectors: true }

const SETTINGS_BASE = {
  ...CONNECTORS_OFF,
  autoMemoryEnabled: false,
  awaySummaryEnabled: false,
  promptSuggestionEnabled: false,
  statusLine: { type: 'command', command: STATUS_LINE },
  worktree: { bgIsolation: 'none' },
  skillOverrides: Object.fromEntries(OFF_SKILLS.map((name) => [name, 'off'])),
}

const AGENT_SETTINGS: SettingsFragment = {
  retired: {
    hooks: {
      sha256: [
        'c6d21ee4a373b314cb3631d9513b85b7dac647cb4870bdc88d6ba874f52e65d2',
        '9a78405b52906801ba40755988142fe67ffce3cb67b6eecfbf289fad92b05c07',
      ],
      replacedBy: hookScript('google-send-gate'),
      holding: ['respond:', 'api:'],
    },
    ask: [
      'Bash(holi google archive:*)',
      'Bash(holi google trash:*)',
      'Bash(holi google unschedule:*)',
    ],
  },
  hooks: [
    { event: 'UserPromptSubmit', script: 'user-prompt-submit' },
    { event: 'UserPromptSubmit', script: 'turn-signal', args: ['start'] },
    { event: 'Stop', script: 'turn-signal', args: ['end'] },
    { event: 'SessionStart', script: 'memory-overview' },
    { event: 'SessionStart', script: 'turn-signal', args: ['session'] },
    { event: 'SessionStart', command: SCRATCHPAD_GUIDANCE_HOOK },
    { event: 'PreToolUse', matcher: 'Write|Edit|MultiEdit', script: 'memory-index-guard' },
    { event: 'PreToolUse', matcher: 'Bash', script: 'google-send-gate' },
  ],
  permissions: {
    ask: ['Bash(curl:*)', 'Bash(wget:*)', 'Bash(holi mail send:*)'],
    allow: [
      'Bash(node .claude/skills/memory/lint.mjs:*)',
      'Bash(holi agent notify:*)',
      'Bash(holi agent log:*)',
      'Bash(holi agent version:*)',
      'Bash(holi comments list:*)',
    ],
    deny: [
      'NotebookEdit',
      'EnterPlanMode',
      'ExitPlanMode',
      'EnterWorktree',
      'ExitWorktree',
      'ReportFindings',
      'SendFeedback',
      'EndConversation',
    ],
  },
}

/** @public */
export const agentSettings = (
  existing: string | null,
  fragments: readonly SettingsFragment[],
  has: (rel: string) => boolean,
  read?: (rel: string) => string | null,
  platform: NodeJS.Platform = process.platform,
): string | null => {
  let migrated = existing
  if (existing !== null) {
    try {
      const parsed: unknown = JSON.parse(existing)
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { statusLine?: unknown }).statusLine !== null &&
        typeof (parsed as { statusLine?: unknown }).statusLine === 'object'
      ) {
        const statusLine = (parsed as { statusLine: { type?: unknown; command?: unknown } })
          .statusLine
        if (
          platform === 'win32' &&
          statusLine.type === 'command' &&
          statusLine.command === LEGACY_STATUS_LINE
        ) {
          statusLine.command = WINDOWS_STATUS_LINE
          migrated = JSON.stringify(parsed, null, 2) + '\n'
        }
      }
    } catch {}
  }
  const base = {
    ...SETTINGS_BASE,
    statusLine: {
      type: 'command',
      command: platform === 'win32' ? WINDOWS_STATUS_LINE : POSIX_STATUS_LINE,
    },
  }
  const merged = mergeClaudeSettings(migrated, base, fragments, has, read)
  return merged ?? (migrated !== existing ? migrated : null)
}

const NOT_WIRED =
  "Holi's hooks and permission rules are not wired there, nor the question before an agent sends mail"

const mergeWith =
  (
    rel: string,
    settingsFrom: (
      existing: string | null,
      fragments: readonly SettingsFragment[],
      has: (rel: string) => boolean,
      read: (rel: string) => string | null,
    ) => string | null,
  ): MergeFile =>
  async (existing, fragments, has, read) => {
    readSettings(rel, existing, NOT_WIRED)
    const all = fragments as SettingsFragment[]
    const present = new Set<string>()
    for (const hook of all.flatMap((f) => f.hooks ?? [])) {
      if ('script' in hook && (await has(hookScript(hook.script)))) {
        present.add(hookScript(hook.script))
      }
    }
    const replacements = new Map<string, string | null>()
    for (const hooks of all.flatMap((f) => f.retired?.hooks ?? [])) {
      replacements.set(hooks.replacedBy, await read(hooks.replacedBy))
    }
    return settingsFrom(
      existing,
      all,
      (rel) => present.has(rel),
      (rel) => replacements.get(rel) ?? null,
    )
  }

export const claudeSeed: SeedContribution = {
  id: 'agent',
  owns: ['.claude/'],
  once: folder.once,
  shipped: folder.shipped,
  fragments: { [SETTINGS]: [AGENT_SETTINGS] },
  merge: { [SETTINGS]: mergeWith(SETTINGS, agentSettings) },
  besideLink: {
    [SETTINGS]: {
      path: LOCAL_SETTINGS,
      merge: mergeWith(LOCAL_SETTINGS, (existing, fragments, has, read) =>
        mergeClaudeSettings(
          existing,
          CONNECTORS_OFF,
          fragments.map((fragment) => ({ ...fragment, retired: undefined })),
          has,
          read,
        ),
      ),
    },
  },
}

export const SEND_GATE = { event: 'PreToolUse', matcher: 'Bash', script: 'google-send-gate' }

export const agentToolGates: readonly ToolGate[] = [
  {
    id: SEND_GATE.script,
    matchers: [SEND_GATE.matcher, 'mcp__.*[Gg]mail.*'],
    script: folder.shipped[`.claude/hooks/${SEND_GATE.script}.mjs`]!,
    instead: "Do not retry it in another form; tell the person, who can send from Holi's Mail.",
  },
]
