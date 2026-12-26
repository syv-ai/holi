import {
  seedFolder,
  type SeedContribution,
  type SettingsFragment,
  type ToolGate,
} from '../../../main/plugin-api'

const folder = seedFolder(
  import.meta.glob(['./vault/**', '!**/.DS_Store'], {
    query: '?raw',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
)

export const SEND_GATE = { event: 'PreToolUse', matcher: 'Bash', script: 'google-send-gate' }

const CONNECTOR_GATE = { ...SEND_GATE, matcher: 'mcp__.*[Gg]mail.*' }

const SETTINGS: SettingsFragment = {
  hooks: [SEND_GATE, CONNECTOR_GATE],
  permissions: {
    ask: [
      'Bash(holi google send:*)',
      'Bash(holi google reply:*)',
      'Bash(holi google respond:*)',
      'Bash(holi google api POST:*)',
      'Bash(holi google api PUT:*)',
      'Bash(holi google api PATCH:*)',
      'Bash(holi google api DELETE:*)',
    ],
  },
}

export const googleSeed: SeedContribution = {
  id: 'google',
  once: folder.once,
  shipped: folder.shipped,
  fragments: { '.claude/settings.json': [SETTINGS] },
}

export const googleToolGates: readonly ToolGate[] = [
  {
    id: SEND_GATE.script,
    matchers: [SEND_GATE.matcher, CONNECTOR_GATE.matcher],
    script: folder.shipped[`.claude/hooks/${SEND_GATE.script}.mjs`]!,
    instead:
      "Do not retry it in another form; tell the person, who can do this in Holi's Mail or Calendar. `holi google draft` leaves a mail ready for them.",
  },
]
