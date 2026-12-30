import { describe, expect, it } from 'vitest'
import { describeSendFailure } from '../renderer/mail-send-failure'

function withCode(code: string): Error {
  return Object.assign(new Error('something Google said'), { data: { code } })
}

describe('describeSendFailure', () => {
  it('routes a missing scope to Reconnect', () => {
    expect(describeSendFailure(withCode('FORBIDDEN')).action).toBe('reconnect')
  })

  it('routes a lost connection to Reconnect', () => {
    expect(describeSendFailure(withCode('UNAUTHORIZED')).action).toBe('reconnect')
    expect(describeSendFailure(withCode('PRECONDITION_FAILED')).action).toBe('reconnect')
  })

  it('offers Retry only for a rate limit', () => {
    expect(describeSendFailure(withCode('TOO_MANY_REQUESTS')).action).toBe('retry')
  })

  it('offers no retry when a send may already have completed', () => {
    const failure = describeSendFailure(withCode('uncertain'))

    expect(failure.message).toMatch(/check.*sent/i)
    expect(failure.action).toBeNull()
  })

  it('offers no action for a failure nobody has diagnosed', () => {
    expect(describeSendFailure(withCode('INTERNAL_SERVER_ERROR')).action).toBeNull()
    expect(describeSendFailure(new Error('boom')).action).toBeNull()
  })

  it('falls back to the message when the code was lost in transit', () => {
    expect(describeSendFailure(new Error('insufficient permission')).action).toBe('reconnect')
    expect(describeSendFailure(new Error('rate limit reached')).action).toBe('retry')
  })

  it('says the message survived, when it has nothing else to say', () => {
    const failure = describeSendFailure({})

    expect(failure.message).toMatch(/still here/i)
    expect(failure.action).toBeNull()
  })

  it('prefers the code over the prose', () => {
    const misleading = Object.assign(new Error('rate limit'), { data: { code: 'FORBIDDEN' } })

    expect(describeSendFailure(misleading).action).toBe('reconnect')
  })
})
