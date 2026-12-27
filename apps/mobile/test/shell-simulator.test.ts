import { describe, expect, it } from 'vitest'
import { selectShellPhases, validateRequestedTests } from '../scripts/shell-simulator.mjs'

describe('shell simulator phase selection', () => {
  const phases = [
    { name: 'phase-17a-mobile-sync-offline-restart' },
    { name: 'phase-18a-retained-merge-inspection' },
    { name: 'phase-18b-retained-merge-completion' },
  ]

  it('selects a targeted phase family while preserving declared order', () => {
    expect(selectShellPhases(phases, ['phase-18*'])).toEqual(phases.slice(1))
  })

  it('rejects unknown and overlapping selectors instead of silently narrowing evidence', () => {
    expect(() => selectShellPhases(phases, ['phase-19*'])).toThrow()
    expect(() =>
      selectShellPhases(phases, ['phase-18*', 'phase-18a-retained-merge-inspection']),
    ).toThrow()
  })
})

describe('shell simulator XCTest evidence', () => {
  it('accepts passed modern test-tree nodes with parameterized identifiers', () => {
    const result = {
      testNodes: [
        {
          name: 'HoliShellAcceptance',
          nodeType: 'Suite',
          children: [
            {
              name: 'testLaunch()',
              nodeType: 'Test Case',
              testIdentifier: 'ShellAcceptance/HoliShellAcceptance/testLaunch()',
              result: 'Passed',
            },
          ],
        },
      ],
    }
    expect(validateRequestedTests(result, ['testLaunch'])).toEqual([
      { test: 'testLaunch', passed: true },
    ])
  })

  it.each([
    [{ testNodes: [] }, 'testLaunch'],
    [{ testNodes: [{ name: 'testLaunch()', result: 'Skipped' }] }, 'testLaunch'],
    [
      {
        testNodes: [
          { testIdentifier: 'Suite/testLaunch()', result: 'Passed' },
          { testIdentifier: 'Suite/testLaunch()', result: 'Passed' },
        ],
      },
      'testLaunch',
    ],
  ])('rejects missing, skipped, or ambiguous test outcomes', (result, test) => {
    expect(() => validateRequestedTests(result, [test])).toThrow()
  })
})
