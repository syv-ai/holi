import { describe, expect, it } from 'vitest'
import { selectMobileLaunch } from '../app/launch.ios'

describe('mobile shell launch selection', () => {
  it('uses the shell when Foundation returns null for an absent launch key', () => {
    expect(selectMobileLaunch({ HOLI_MOBILE_LAUNCH: null })).toBe('production')
  })
  it('uses the production shell unless compatibility diagnostics are explicitly selected', () => {
    expect(selectMobileLaunch({})).toBe('production')
    expect(selectMobileLaunch({ HOLI_MOBILE_LAUNCH: 'compatibility' })).toBe('compatibility')
    expect(() => selectMobileLaunch({ HOLI_MOBILE_LAUNCH: 'other' })).toThrow()
    expect(() => selectMobileLaunch({ HOLI_MOBILE_LAUNCH: 'shell-fixture' })).toThrow()
    expect(
      selectMobileLaunch({
        HOLI_MOBILE_LAUNCH: 'shell-fixture',
        HOLI_MOBILE_SHELL_FIXTURE_RUN_ID: '12345678-1234-4234-8234-123456789abc',
      }),
    ).toBe('fixture')
  })
})
