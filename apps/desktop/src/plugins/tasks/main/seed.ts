import { seedFolder, type SeedContribution } from '../../../main/plugin-api'

const folder = seedFolder(
  import.meta.glob(['./vault/**', '!**/.DS_Store'], {
    query: '?raw',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
)

export const tasksSeed: SeedContribution = {
  id: 'tasks',
  once: folder.once,
  shipped: folder.shipped,
  fragments: {
    '.claude/settings.json': [
      { permissions: { deny: ['TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate'] } },
    ],
  },
}
