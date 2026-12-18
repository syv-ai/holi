import { seedFolder, type SeedContribution } from '../../../main/plugin-api'

const folder = seedFolder(
  import.meta.glob(['./vault/**', '!**/*.{ttf,png}', '!**/.DS_Store'], {
    query: '?raw',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
  import.meta.glob('./vault/**/*.{ttf,png}', {
    query: '?inline',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
)

export const pdfSeed: SeedContribution = {
  id: 'pdf',
  once: folder.once,
  shipped: folder.shipped,
  fragments: {
    '.claude/settings.json': [
      { permissions: { allow: ['Bash(holi pdf comments:*)', 'Bash(holi pdf typst:*)'] } },
    ],
  },
}
