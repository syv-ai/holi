import { describe, expect, it } from 'vitest'
import { validateRequestedTests } from '../scripts/shell-simulator.mjs'

describe('shell simulator XCTest evidence', () => {
  it('requires every requested selector to report a passed result', () => {
    const result = {
      testNodes: [
        {
          name: 'HoliShellAcceptance',
          children: [
            { name: 'testLaunch', result: 'Passed' },
            { name: 'testAcquire', result: 'Failed' },
          ],
        },
      ],
    }

    expect(validateRequestedTests(result, ['testLaunch'])).toEqual([
      { test: 'testLaunch', passed: true },
    ])
    expect(() => validateRequestedTests(result, ['testLaunch', 'testAcquire'])).toThrow(
      'Requested XCTest selector did not pass: testAcquire',
    )
  })
})
