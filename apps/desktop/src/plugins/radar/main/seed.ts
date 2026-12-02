/**
 * What Radar seeds into a vault (`vault/` beside this module): the radar
 * skill, shipped, in the agent's `.claude/`, and `holi radar list` allowed
 * unasked, since it only reads. The verbs that change something (add, done,
 * snooze, drop, pin) ask, as any command does.
 */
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
  permissions: { allow: ['Bash(holi radar list:*)'] },
}

export const radarSeed: SeedContribution = {
  id: 'radar',
  once: folder.once,
  shipped: folder.shipped,
  fragments: { '.claude/settings.json': [SETTINGS] },
}
