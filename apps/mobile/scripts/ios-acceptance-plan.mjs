const INTEGRATION_CHECKPOINTS = [
  // The first registered private artifact represents preparation before its bytes are written.
  { name: 'artifact-writing', phase: 'artifact-writing', occurrence: 1 },
  { name: 'staged', phase: 'staged' },
  { name: 'lock-acquired', phase: 'lock-acquired', path: 'index.lock' },
  { name: 'file-old-displaced', phase: 'file-old-displaced', path: 'flip-file' },
  { name: 'file-new-consumed', phase: 'file-new-consumed', path: 'assets/binary.bin' },
  { name: 'metadata-displaced', phase: 'metadata-displaced', path: 'index' },
  {
    name: 'metadata-published',
    phase: 'metadata-published',
    matches: (candidate) => candidate.path?.startsWith('refs/heads/'),
  },
  { name: 'lock-retired', phase: 'lock-retired', path: 'index.lock' },
]

const COMMIT_CHECKPOINTS = [
  'commit-prepared',
  'commit-journal',
  'commit-index-locked',
  'commit-ref-locked',
  'commit-ref-published',
  'commit-index-published',
  'commit-cleanup',
].map((phase) => ({ name: phase, phase }))

const RECLAMATION_CHECKPOINTS = [
  { phase: 'journal-proof-moved' },
  { phase: 'journal-leaf-unlinked', occurrence: 2 },
  { phase: 'journal-directory-removed' },
  { phase: 'journal-proof-moved', reinterrupt: true },
]

/** Select approved integration crashes from observed native checkpoints. */
export function selectIOSIntegrationCases(
  integrationCases,
  observedCheckpoints = integrationCases,
) {
  return INTEGRATION_CHECKPOINTS.map((wanted) => {
    const found = integrationCases.filter(
      (candidate) =>
        !candidate.mutation &&
        !candidate.refusal &&
        candidate.phase === wanted.phase &&
        (wanted.path === undefined || candidate.path === wanted.path) &&
        (!wanted.matches || wanted.matches(candidate)),
    )
    if (found.length !== 1)
      throw new Error(
        `Expected one iOS checkpoint for ${wanted.phase}${wanted.path ? `:${wanted.path}` : ''}`,
      )
    const observed = observedCheckpoints.filter(
      (checkpoint) =>
        checkpoint.phase === wanted.phase &&
        (wanted.path === undefined || checkpoint.path === wanted.path) &&
        (!wanted.matches || wanted.matches(checkpoint)),
    )
    if (wanted.occurrence ? observed.length < wanted.occurrence : observed.length !== 1)
      throw new Error(
        `Expected one observed native barrier for ${wanted.phase}${wanted.path ? `:${wanted.path}` : ''}`,
      )
    return {
      ...found[0],
      ...(wanted.occurrence ? { occurrence: wanted.occurrence } : {}),
      observed: observed[(wanted.occurrence ?? 1) - 1],
      name: wanted.name,
    }
  })
}

/** Select commit publication deaths only from observed native checkpoints. */
export function selectIOSCommitCases(commitCases, observedCheckpoints = commitCases) {
  return COMMIT_CHECKPOINTS.map((wanted) => {
    const candidates = commitCases.filter(
      (candidate) => candidate.phase === wanted.phase && !candidate.mutation && !candidate.refusal,
    )
    if (candidates.length !== 1)
      throw new Error(`Expected one iOS commit checkpoint for ${wanted.phase}`)
    const observed = observedCheckpoints.filter((checkpoint) => checkpoint.phase === wanted.phase)
    if (observed.length !== 1)
      throw new Error(`Expected one observed native commit barrier for ${wanted.phase}`)
    return { ...candidates[0], observed: observed[0], name: wanted.name }
  })
}

/** Select approved reclamation crashes from observed native checkpoints. */
export function selectIOSReclamationCases(reclamationWindows) {
  return RECLAMATION_CHECKPOINTS.map((wanted) => {
    const found = reclamationWindows.filter(
      (candidate) =>
        candidate.phase === wanted.phase &&
        (wanted.occurrence === undefined || candidate.occurrence === wanted.occurrence),
    )
    if (found.length !== 1)
      throw new Error(
        `Expected one iOS reclamation checkpoint for ${wanted.phase}${wanted.occurrence ? ` occurrence ${wanted.occurrence}` : ''}`,
      )
    return {
      ...found[0],
      name: `${wanted.reinterrupt ? 'cold-' : ''}${wanted.phase.slice('journal-'.length)}${wanted.occurrence ? `-${wanted.occurrence}` : ''}`,
      ...(wanted.reinterrupt ? { reinterrupt: true } : {}),
    }
  })
}

export function verifyIOSAcceptanceAccounting(summary, acceptedDeaths) {
  const deaths = Object.values(acceptedDeaths)
  if (!deaths.every((count) => Number.isSafeInteger(count) && count >= 0))
    throw new Error('Invalid accepted iOS death count')
  const total = deaths.reduce((sum, count) => sum + count, 0)
  if (
    summary.verifiedDeaths !== total ||
    summary.interruptedRequests !== total ||
    summary.confirmedLaunches !== total + 1 ||
    summary.launchAttempts !== summary.confirmedLaunches
  )
    throw new Error('iOS process accounting does not match the accepted scenarios')
  return total
}

export function selectIOSMergeCompletionCases(checkpoints) {
  const observed = (phase) => {
    const matches = checkpoints.filter((checkpoint) => checkpoint.phase === phase)
    if (matches.length !== 1) throw new Error(`Expected one merge completion barrier for ${phase}`)
    return matches[0]
  }
  return [
    {
      name: 'before-ref-retry',
      initial: observed('merge-completion-prepared'),
    },
    {
      name: 'after-ref-reinterrupted',
      initial: observed('commit-ref-published'),
      cold: { phase: 'merge-completion-recovering' },
    },
  ]
}

export function selectIOSRetainedCases(publicationCheckpoints, abortCheckpoints) {
  const cases = [
    {
      name: 'cold-publication',
      action: 'reopen',
      phase: 'metadata-published',
      path: 'index',
      initial: { phase: 'staged', path: '' },
    },
    {
      name: 'abort-index-displaced',
      action: 'abort-merge',
      phase: 'abort-index-displaced',
      path: 'index',
    },
  ]
  const observed = (checkpoints, window) => {
    const found = checkpoints.filter(
      ({ phase, path }) => phase === window.phase && path === window.path,
    )
    if (found.length !== 1)
      throw new Error(`Expected one retained native barrier for ${window.phase}`)
    return found[0]
  }
  return cases.map((scenario) => ({
    ...scenario,
    observed: observed(
      scenario.action === 'abort-merge' ? abortCheckpoints : publicationCheckpoints,
      scenario,
    ),
    ...(scenario.initial
      ? {
          initial: {
            ...scenario.initial,
            observed: observed(publicationCheckpoints, scenario.initial),
          },
        }
      : {}),
  }))
}
