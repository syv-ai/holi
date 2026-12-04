import { describe, expect, it } from 'vitest'
import { nullDevice } from '../main/skill-release'

// Each platform's branch, run on whatever machine runs the tests.
describe('the null device git verification hands git', () => {
  it.each([
    ['darwin', '/dev/null'],
    ['linux', '/dev/null'],
    ['win32', 'NUL'],
  ] as const)('on %s is %s', (platform, device) => {
    expect(nullDevice(platform)).toBe(device)
  })
})
