import { describe, expect, it } from 'vitest'
import { parseAccount, parseVersion, validProfile } from '../shared/cli'
import { createProtonCliAdapter } from '../main/cli'

describe('Proton CLI response contract', () => {
  it('accepts only a valid unlocked account for the selected profile', () => {
    const response = JSON.stringify({
      profile: 'work',
      session: 'valid',
      unlocked: true,
      id: 'user-id',
      email: 'person@example.test',
      username: 'person',
      access_token: 'must-not-escape',
    })

    expect(parseAccount(response, 'work')).toEqual({
      profile: 'work',
      session: 'valid',
      unlocked: true,
      id: 'user-id',
      email: 'person@example.test',
      username: 'person',
    })
    expect(parseAccount(response, 'personal')).toBeNull()
    expect(parseAccount('{broken', 'work')).toBeNull()
    expect(
      parseAccount(
        JSON.stringify({ profile: 'work', session: 'expired', unlocked: false }),
        'work',
      ),
    ).toBeNull()
  })

  it('uses only the fixed account-read operation and passes the profile as one argument', async () => {
    const calls: string[][] = []
    const adapter = createProtonCliAdapter(async (args) => {
      calls.push(args)
      return calls.length === 1
        ? 'proton version 5.11.0'
        : JSON.stringify({
            profile: 'work',
            session: 'valid',
            unlocked: true,
            id: 'user-id',
            email: 'person@example.test',
            username: 'person',
          })
    })
    await expect(adapter('work')).resolves.toMatchObject({
      profile: 'work',
      email: 'person@example.test',
    })
    expect(calls).toEqual([
      ['--version'],
      ['--no-log', '--no-input', '--output', 'json', '--profile', 'work', 'account', 'get'],
    ])
    await expect(adapter('--help')).rejects.toThrow('valid Proton profile')
  })

  it('does not start account reads after cancellation and redacts CLI failures', async () => {
    const alreadyStopped = new AbortController()
    alreadyStopped.abort()
    let started = false
    const disabled = createProtonCliAdapter(async () => {
      started = true
      return 'proton version 5.11.0'
    })
    await expect(disabled('work', alreadyStopped.signal)).rejects.toThrow('cancelled')
    expect(started).toBe(false)

    const controller = new AbortController()
    const calls: string[][] = []
    const cancelled = createProtonCliAdapter(async (args) => {
      calls.push(args)
      controller.abort()
      return 'proton version 5.11.0'
    })
    await expect(cancelled('work', controller.signal)).rejects.toThrow('cancelled')
    expect(calls).toEqual([['--version']])

    const failed = createProtonCliAdapter(async (args) => {
      if (args[0] === '--version') return 'proton version 5.11.0'
      throw new Error('secret-session-token')
    })
    await expect(failed('work')).rejects.not.toThrow('secret-session-token')
  })

  it('recognizes the approved CLI version and safe profile identifiers', () => {
    expect(parseVersion('proton version 5.11.0')).toBe('5.11.0')
    expect(parseVersion('proton version 5.12.0\n')).toBe('5.12.0')
    expect(validProfile('work-1')).toBe(true)
    expect(validProfile('../other')).toBe(false)
    expect(validProfile('--help')).toBe(false)
  })
})
