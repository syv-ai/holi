import { describe, expect, it } from 'vitest'
import { providerRecovery } from '../src/plugin-services'

describe('providerRecovery', () => {
  it('distinguishes safe retries from writes that need verification', () => {
    expect(providerRecovery({ code: 'uncertain', message: 'detail' }, 'send')).toEqual({
      message: 'The send may have completed.',
      action: 'verify',
      next: 'Check the destination before trying again.',
    })
    expect(
      providerRecovery({ code: 'rate-limited', message: 'detail', retryAfterMs: 1200 }, 'list'),
    ).toEqual({
      message: 'The provider is temporarily limiting requests.',
      action: 'wait',
      next: 'Wait before retrying.',
    })
  })

  it('directs confirmed sends with incomplete filing to reconciliation only', () => {
    expect(providerRecovery({ code: 'submitted', message: 'detail' }, 'send')).toEqual({
      message: 'Sent, filing incomplete. Do not send again.',
      action: 'verify',
      next: 'Reconcile filing only; do not submit the message again.',
    })
  })

  it('offers service-specific recovery for disabled, revoked and offline states', () => {
    expect(providerRecovery({ code: 'disabled', message: 'detail' }, 'list').action).toBe(
      'manage-plugins',
    )
    expect(providerRecovery({ code: 'revoked', message: 'detail' }, 'list').action).toBe(
      'reconnect',
    )
    expect(providerRecovery({ code: 'offline', message: 'detail' }, 'list').action).toBe('retry')
    expect(providerRecovery({ code: 'stale', message: 'detail' }, 'list').action).toBe('retry')
    expect(providerRecovery({ code: 'unsupported', message: 'detail' }, 'send').action).toBe('none')
  })
})
