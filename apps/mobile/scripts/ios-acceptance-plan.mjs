const INTEGRATION_CHECKPOINTS = [
  { name: 'artifact-writing', phase: 'artifact-writing' },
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
    if (observed.length !== 1)
      throw new Error(
        `Expected one observed native barrier for ${wanted.phase}${wanted.path ? `:${wanted.path}` : ''}`,
      )
    return { ...found[0], observed: observed[0], name: wanted.name }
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

/** Select the complete physical iOS plan from checkpoints observed in a real run. */
export function selectIOSAcceptancePlan(integrationCases, reclamationWindows) {
  const integration = selectIOSIntegrationCases(integrationCases)
  const reclamation = selectIOSReclamationCases(reclamationWindows)
  return {
    platform: 'iOS physical process deaths',
    integration,
    reclamation,
    physicalDeaths: integration.length + reclamation.length + 3,
    launches: 21,
  }
}
