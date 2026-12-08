import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  selectIOSIntegrationCases,
  selectIOSCommitCases,
  selectIOSReclamationCases,
  selectIOSRetainedCases,
  selectIOSMergeCompletionCases,
  verifyIOSAcceptanceAccounting,
} from '../scripts/ios-acceptance-plan.mjs'

const integration = [
  ['artifact-writing'],
  ['staged'],
  ['lock-acquired', 'index.lock'],
  ['file-old-displaced', 'flip-file'],
  ['file-new-consumed', 'assets/binary.bin'],
  ['metadata-displaced', 'index'],
  ['metadata-published', 'refs/heads/review/mobile'],
  ['lock-retired', 'index.lock'],
].map(([phase, path]) => ({ phase, path }))
const reclamation = [
  ['journal-reclaim-ready', 1],
  ['journal-proof-moved', 1],
  ['journal-leaf-unlinked', 1],
  ['journal-leaf-unlinked', 2],
  ['journal-directory-removed', 1],
].map(([phase, occurrence]) => ({ phase, occurrence, path: `journal/${phase}` }))

test('physical iOS plan contains the approved checkpoint and death budget', () => {
  const plan = {
    integration: selectIOSIntegrationCases(integration),
    reclamation: selectIOSReclamationCases(reclamation),
  }
  assert.equal(plan.integration.length, 8)
  assert.equal(plan.reclamation.length, 4)
  // Two acquisition deaths and a second death in the recovery-interruption case.
  assert.equal(
    2 +
      plan.integration.length +
      plan.reclamation.length +
      plan.reclamation.filter(({ reinterrupt }) => reinterrupt).length,
    15,
  )
  assert.deepEqual(
    plan.reclamation.map(({ phase, occurrence, reinterrupt }) => [
      phase,
      occurrence,
      !!reinterrupt,
    ]),
    [
      ['journal-proof-moved', 1, false],
      ['journal-leaf-unlinked', 2, false],
      ['journal-directory-removed', 1, false],
      ['journal-proof-moved', 1, true],
    ],
  )
})

test('commit interruption plan requires every observed native publication checkpoint', () => {
  const phases = [
    'commit-prepared',
    'commit-journal',
    'commit-index-locked',
    'commit-ref-locked',
    'commit-ref-published',
    'commit-index-published',
    'commit-cleanup',
  ]
  const cases = phases.map((phase) => ({ phase }))
  assert.deepEqual(
    selectIOSCommitCases(cases).map(({ name }) => name),
    phases,
  )
  assert.throws(() => selectIOSCommitCases(cases.slice(1)), /Expected one iOS commit checkpoint/)
  assert.throws(() => selectIOSCommitCases(cases, cases.slice(1)), /observed native commit barrier/)
  assert.throws(
    () => selectIOSCommitCases([...cases, cases[0]]),
    /Expected one iOS commit checkpoint/,
  )
})

test('preparation observes multiple artifacts but interrupts the first registered artifact', () => {
  const artifacts = ['original', 'replacement', 'index'].map((path) => ({
    phase: 'artifact-writing',
    path,
  }))
  const [selected] = selectIOSIntegrationCases(integration, [...artifacts, ...integration.slice(1)])
  assert.equal(selected.occurrence, 1)
  assert.equal(selected.observed.path, 'original')
})

test('ordinary barriers are selected separately from adversarial fault variants', () => {
  const cases = [
    ...integration,
    { phase: 'staged', path: '', mutation: 'unknown-namespace', refusal: true },
    { phase: 'lock-acquired', path: 'index.lock', mutation: 'replaced-lock', refusal: true },
    {
      phase: 'file-new-consumed',
      path: 'assets/binary.bin',
      mutation: 'newer-edit',
      refusal: true,
    },
  ]
  const selected = selectIOSIntegrationCases(cases, integration)
  assert.equal(selected.length, 8)
  assert.ok(selected.every(({ mutation, refusal }) => !mutation && !refusal))
})

test('a missing or ambiguous required checkpoint fails closed', () => {
  assert.throws(() => selectIOSIntegrationCases(integration.slice(1)), /Expected one/)
  assert.throws(
    () => selectIOSIntegrationCases(integration, integration.slice(1)),
    /observed native barrier/,
  )
  assert.throws(() => selectIOSIntegrationCases([...integration, integration[0]]), /Expected one/)
  assert.throws(
    () =>
      selectIOSReclamationCases(reclamation.filter(({ phase }) => phase !== 'journal-proof-moved')),
    /Expected one/,
  )
})

test('retained acceptance selects publication, inverse and cold recovery from native observations', () => {
  const publication = [
    ['staged', ''],
    ['file-new-published', 'clean.md'],
    ['metadata-published', 'index'],
    ['settled', ''],
  ].map(([phase, path]) => ({ phase, path }))
  const inverse = [
    ['aborting', ''],
    ['abort-index-displaced', 'index'],
    ['abort-index-published', 'index'],
  ].map(([phase, path]) => ({ phase, path }))
  const plan = selectIOSRetainedCases(publication, inverse)
  assert.deepEqual(new Set(plan.map(({ action }) => action)), new Set(['abort-merge', 'reopen']))
  const cold = plan.find(({ action }) => action === 'reopen')
  assert.equal(cold.initial.phase, 'staged')
  assert.equal(cold.phase, 'metadata-published')
  assert.throws(
    () => selectIOSRetainedCases(publication.slice(1), inverse),
    /retained native barrier/,
  )
  assert.throws(
    () =>
      selectIOSRetainedCases(
        publication,
        inverse.filter(({ phase }) => phase !== 'abort-index-displaced'),
      ),
    /retained native barrier/,
  )
  assert.throws(
    () => selectIOSRetainedCases([...publication, publication[0]], inverse),
    /retained native barrier/,
  )
})

test('death plan selects observed sides of ref publication plus the published cold recovery window', () => {
  const prepared = { phase: 'merge-completion-prepared', path: '' }
  const published = { phase: 'commit-ref-published', path: '' }
  const interrupted = selectIOSMergeCompletionCases([
    prepared,
    published,
    { phase: 'commit-index-published', path: '' },
  ])
  assert.deepEqual(interrupted, [
    { name: 'before-ref-retry', initial: prepared },
    {
      name: 'after-ref-reinterrupted',
      initial: published,
      cold: { phase: 'merge-completion-recovering' },
    },
  ])
  assert.throws(() => selectIOSMergeCompletionCases([prepared]), /commit-ref-published/)
  assert.throws(
    () => selectIOSMergeCompletionCases([prepared, prepared, published]),
    /merge-completion-prepared/,
  )
})

test('accepted death accounting rejects an extra launch or an unverified interruption', () => {
  const accepted = { storage: 1, mergeCompletion: 3 }
  const observed = {
    verifiedDeaths: 4,
    interruptedRequests: 4,
    launchAttempts: 5,
    confirmedLaunches: 5,
  }
  assert.equal(verifyIOSAcceptanceAccounting(observed, accepted), 4)
  assert.throws(() => verifyIOSAcceptanceAccounting({ ...observed, launchAttempts: 6 }, accepted))
  assert.throws(() => verifyIOSAcceptanceAccounting({ ...observed, verifiedDeaths: 3 }, accepted))
})
