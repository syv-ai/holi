export type MoveCheckpoint = {
  phase: string
  direction: string
  path?: string
}

export type MoveAcceptanceCase = MoveCheckpoint & {
  ordinal: number
  id: string
  interruption: 'warm' | 'os-death'
}

const checkpoints: Array<{ id: string; checkpoint: MoveCheckpoint; interruption?: 'os-death' }> = [
  { id: 'journal-before', checkpoint: { phase: 'journal-before', direction: 'before' } },
  {
    id: 'journal-after',
    checkpoint: { phase: 'journal-after', direction: 'after' },
    interruption: 'os-death',
  },
  ...['from.md', 'to.md', 'back-a.md', 'back-b.md'].flatMap((path) => [
    { id: `file-before-${path}`, checkpoint: { phase: 'file-before', direction: 'before', path } },
    {
      id: `file-after-${path}`,
      checkpoint: { phase: 'file-after', direction: 'after', path },
      ...(path === 'from.md' ? { interruption: 'os-death' as const } : {}),
    },
  ]),
  {
    id: 'cleanup-before-journal',
    checkpoint: { phase: 'cleanup-before', direction: 'before', path: 'move-journal' },
    interruption: 'os-death',
  },
  {
    id: 'cleanup-after-journal',
    checkpoint: { phase: 'cleanup-after', direction: 'after', path: 'move-journal' },
  },
  {
    id: 'recovery-file-before-to',
    checkpoint: { phase: 'recovery-file-before', direction: 'before', path: 'to.md' },
    interruption: 'os-death',
  },
]

export const moveAcceptanceCases: readonly MoveAcceptanceCase[] = checkpoints.map(
  ({ id, checkpoint, interruption }, ordinal) => ({
    ordinal,
    id,
    ...checkpoint,
    interruption: interruption ?? 'warm',
  }),
)

export const moveCheckpointEvents: readonly MoveCheckpoint[] = moveAcceptanceCases.map(
  ({ phase, direction, path }) => ({ phase, direction, ...(path ? { path } : {}) }),
)
