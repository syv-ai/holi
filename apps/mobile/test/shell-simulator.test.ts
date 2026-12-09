import { describe, expect, it } from 'vitest'
import { validateRequestedTests } from '../scripts/shell-simulator.mjs'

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
