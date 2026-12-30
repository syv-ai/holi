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

  it('does not offer retry when a send outcome is unknown', () => {
    const failure = describeSendFailure(withCode('uncertain'))

    expect(failure.message).toMatch(/check.*sent/i)
    expect(failure.action).toBeNull()
  })

  it('recognizes the rich composer IPC error for an uncertain Gmail send', () => {
    const failure = describeSendFailure(
      Object.assign(
        new Error('Google may have sent this message. Check Sent before trying again.'),
        { data: { code: 'PRECONDITION_FAILED' } },
      ),
    )

    expect(failure.action).toBeNull()
    expect(failure.message).toMatch(/check sent before trying again/i)
  })

  it('keeps safe retries for ordinary draft failures but verifies uncertain writes', () => {
    const offline = new Error('offline')

    expect(describeSendFailure(offline, 'load').action).toBe('retry')
    expect(describeSendFailure(offline, 'save').action).toBe('retry')
    expect(describeSendFailure(offline, 'discard').action).toBe('retry')
    expect(
      describeSendFailure(
        new Error('Google may have saved this draft. Check Drafts before trying again.'),
        'save',
      ),
    ).toMatchObject({ action: null, message: expect.stringMatching(/check drafts/i) })
  })

  it('does not offer retry for a structured failure without a recovery path', () => {
    expect(describeSendFailure(withCode('INTERNAL_SERVER_ERROR')).action).toBeNull()
  })

  it('falls back to the message when the code was lost in transit', () => {
    expect(describeSendFailure(new Error('insufficient permission')).action).toBe('reconnect')
    expect(describeSendFailure(new Error('rate limit reached')).action).toBe('retry')
  })

  it('warns to check Sent before retrying an unclassified send failure', () => {
    const failure = describeSendFailure(new Error('boom'))

    expect(failure.message).toMatch(/check sent before trying again/i)
    expect(failure.action).toBe('retry')
  })

  it('prefers the code over the prose', () => {
    const misleading = Object.assign(new Error('rate limit'), { data: { code: 'FORBIDDEN' } })

    expect(describeSendFailure(misleading).action).toBe('reconnect')
  })
})
