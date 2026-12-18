import { seedFolder, type SeedContribution, type SettingsFragment } from '../../../main/plugin-api'

const folder = seedFolder(
  import.meta.glob(['./vault/**', '!**/.DS_Store'], {
    query: '?raw',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
)

const SETTINGS: SettingsFragment = {
  hooks: [{ event: 'PostToolUse', matcher: 'Write|Edit|MultiEdit', script: 'vault-app-check' }],
  permissions: { allow: ['Bash(holi apps:*)', 'Bash(holi store:*)'] },
}

export const appsSeed: SeedContribution = {
  id: 'apps',
  once: folder.once,
  shipped: folder.shipped,
  fragments: { '.claude/settings.json': [SETTINGS] },
}
