/** Native process-death checkpoints required by working-copy commit acceptance. */
export const WORKING_COPY_COMMIT_CHECKPOINTS = [
  'tree-prepared',
  'commit-prepared',
  'before-publication',
  'index-published',
  'branch-published',
  'locks-cleanup',
  'journal-cleanup',
]

export function selectWorkingCopyCommitScenarios(observed) {
  return WORKING_COPY_COMMIT_CHECKPOINTS.map((phase) => {
    const matches = observed.filter((checkpoint) => checkpoint.phase === phase)
    if (matches.length !== 1) throw new Error(`Expected one observed commit checkpoint: ${phase}`)
    return { phase, checkpoint: matches[0], name: `commit-${phase}` }
  })
}
