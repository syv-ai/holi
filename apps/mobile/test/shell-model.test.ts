import { describe, expect, it, vi } from 'vitest'
import { createMobileShell, safeVerificationUrl } from '../app/shell-model'

const options = { clientId: 'public-client', fetch: vi.fn() }

function dependencies(overrides: Record<string, unknown> = {}) {
  const credentials = {
    readToken: vi.fn(() => null),
    authorize: vi.fn(),
    signOut: vi.fn(),
  }
  return {
    credentials: () => credentials,
    authOptions: options,
    openUrl: vi.fn(async () => true),
    restoreVault: vi.fn(async () => ({ remote: 'owner/repo', branch: 'main' })),
    openVault: vi.fn(async (selection) => selection),
    credentialHandle: credentials,
    ...overrides,
  }
}

describe('mobile shell model', () => {
  it('accepts only the exact GitHub device verification endpoint', () => {
    expect(safeVerificationUrl('https://github.com/login/device')).toBe(true)
    expect(safeVerificationUrl('https://github.com.evil.example/login/device')).toBe(false)
    expect(safeVerificationUrl('https://user@github.com/login/device')).toBe(false)
    expect(safeVerificationUrl('https://github.com:444/login/device')).toBe(false)
    expect(safeVerificationUrl('https://github.com/login/device?next=evil')).toBe(false)
  })

  it('restores a saved vault while Keychain is unavailable', async () => {
    const deps = dependencies()
    deps.credentialHandle.readToken.mockImplementation(() => {
      throw new Error('unavailable')
    })
    const publish = vi.fn()
    const shell = createMobileShell(deps, publish)
    await shell.restore()
    expect(shell.getState()).toMatchObject({
      credentialAvailable: false,
      credentialError: expect.any(String),
      vault: { remote: 'owner/repo', branch: 'main' },
    })
  })

  it('publishes the code before waiting and preserves it when browser opening fails', async () => {
    let complete!: () => void
    const deps = dependencies({ openUrl: vi.fn(async () => false) })
    deps.credentialHandle.authorize.mockResolvedValue({
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      wait: () =>
        new Promise<void>((resolve) => {
          complete = resolve
        }),
    })
    const shell = createMobileShell(deps, vi.fn())
    const signingIn = shell.signIn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(shell.getState()).toMatchObject({ auth: 'waiting', code: 'ABCD-EFGH' })
    await shell.openVerification()
    expect(shell.getState()).toMatchObject({ code: 'ABCD-EFGH', authError: expect.any(String) })
    complete()
    await signingIn
  })

  it('keeps sign-out failure visible for retry', async () => {
    const deps = dependencies()
    deps.credentialHandle.signOut.mockImplementation(() => {
      throw new Error('keychain')
    })
    const shell = createMobileShell(deps, vi.fn())
    await shell.signOut()
    expect(shell.getState()).toMatchObject({
      credentialAvailable: true,
      credentialError: expect.any(String),
    })
  })
})
