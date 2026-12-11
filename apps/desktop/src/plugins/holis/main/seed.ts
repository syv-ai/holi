import { seedFolder, type SeedContribution } from '../../../main/plugin-api'

const folder = seedFolder(
  import.meta.glob(['./vault/**', '!**/.DS_Store'], {
    query: '?raw',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
)

export const holisSeed: SeedContribution = {
  id: 'holis',
  once: folder.once,
  shipped: folder.shipped,
}
