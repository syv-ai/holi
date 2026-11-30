import { describe, expect, it } from 'vitest'
import { formatUpgradeFailure } from '../scripts/upgrade-failure-diagnostics.mjs'

describe('upgrade failure diagnostics', () => {
  it('keeps operation and process failure data while excluding error payloads', () => {
    const secret = 'credential-value'
    const error = Object.assign(new Error(secret), {
      code: 23,
      exitCode: 42,
      signal: 'SIGTERM',
      args: [secret],
      stdout: secret,
      stderr: secret,
      env: { TOKEN: secret },
    })

    const diagnostic = formatUpgradeFailure('codesign-verify', error)

    expect(diagnostic).toMatchObject({
      operation: 'codesign-verify',
      type: 'Error',
      exitCode: 23,
      signal: 'SIGTERM',
    })
    expect(JSON.stringify(diagnostic)).not.toContain(secret)
    expect(JSON.stringify(diagnostic)).not.toContain('stdout')
    expect(JSON.stringify(diagnostic)).not.toContain('stderr')
    expect(JSON.stringify(diagnostic)).not.toContain('args')
    expect(JSON.stringify(diagnostic)).not.toContain('env')
  })

  it('accepts the owned-process exitCode adapter and rejects unrecognized diagnostics', () => {
    expect(
      formatUpgradeFailure('native-identity', { exitCode: 7, signal: 'SIGTERM' }),
    ).toMatchObject({
      operation: 'native-identity',
      exitCode: 7,
      signal: 'SIGTERM',
    })
    expect(
      formatUpgradeFailure('private-path-secret', { exitCode: 1, signal: 'not-a-signal' }),
    ).toMatchObject({
      operation: 'workflow',
      exitCode: 1,
      signal: null,
    })
  })
})
