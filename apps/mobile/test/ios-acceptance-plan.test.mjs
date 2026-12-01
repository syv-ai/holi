import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  selectIOSAcceptancePlan,
  selectIOSIntegrationCases,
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
  const plan = selectIOSAcceptancePlan(integration, reclamation)
  assert.equal(plan.integration.length, 8)
  assert.equal(plan.reclamation.length, 4)
  assert.equal(plan.physicalDeaths, 15)
  assert.equal(plan.launches, 21)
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

test('a missing or ambiguous required checkpoint fails closed', () => {
  assert.throws(() => selectIOSAcceptancePlan(integration.slice(1), reclamation), /Expected one/)
  assert.throws(
    () => selectIOSIntegrationCases(integration, integration.slice(1)),
    /observed native barrier/,
  )
  assert.throws(
    () => selectIOSAcceptancePlan([...integration, integration[0]], reclamation),
    /Expected one/,
  )
  assert.throws(
    () =>
      selectIOSAcceptancePlan(
        integration,
        reclamation.filter(({ phase }) => phase !== 'journal-proof-moved'),
      ),
    /Expected one/,
  )
})
