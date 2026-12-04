import { describe, expect, it } from 'vitest'
import { nullDevice } from '../main/skill-release'
import { slashRelative } from '../main/skill-transaction'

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

describe('a checkout path relative to its plugin, as the release names it', () => {
  it.each([
    ['darwin', '/plugins/demo', '/plugins/demo/shared/refs/a.md'],
    ['linux', '/plugins/demo', '/plugins/demo/shared/refs/a.md'],
    ['win32', 'C:\\plugins\\demo', 'C:\\plugins\\demo\\shared\\refs\\a.md'],
  ] as const)('on %s uses its own separator', (platform, root, path) => {
    expect(slashRelative(root, path, platform)).toBe('shared/refs/a.md')
  })

  it.each(['darwin', 'linux'] as const)('on %s keeps a backslash as part of a name', (platform) => {
    expect(slashRelative('/plugins/demo', '/plugins/demo/odd\\name.md', platform)).toBe(
      'odd\\name.md',
    )
  })
})
