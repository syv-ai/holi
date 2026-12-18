import {
  authorizeWithGitHub,
  type DeviceAuthOptions,
  type DeviceAuthorization,
  createCancellation,
} from './device-auth'

export type CredentialStore = {
  read(): string | null
  write(token: string): void
  remove(): void
}

const keychainOperations = ['read', 'write', 'remove', 'metadata'] as const
export type KeychainOperation = (typeof keychainOperations)[number]

export class KeychainError extends Error {
  readonly #operation: KeychainOperation
  readonly #status: number

  constructor(operation: KeychainOperation, status: number) {
    super('iOS Keychain operation failed')
    this.#operation = operation
    this.#status = status
  }

  static diagnostic(error: unknown) {
    if (typeof error !== 'object' || error === null || !(#operation in error)) return
    const operation = error.#operation
    const status = error.#status
    if (
      !keychainOperations.includes(operation) ||
      !Number.isInteger(status) ||
      status < -2147483648 ||
      status > 2147483647
    )
      return
    return { kind: 'keychain' as const, operation, status }
  }
}

function storageError(error: unknown, operation: KeychainOperation, fallback: string): Error {
  const details = KeychainError.diagnostic(error)
  return details?.operation === operation
    ? new KeychainError(operation, details.status)
    : new Error(fallback)
}

type Authorization = DeviceAuthorization & { wait(): Promise<void> }

let generation = 0
let active: (() => void) | undefined

export function createGitHubCredentials(store: CredentialStore) {
  return {
    readToken(): string | null {
      try {
        return store.read()
      } catch (error) {
        throw storageError(error, 'read', 'Could not read GitHub credential')
      }
    },

    async authorize(options: DeviceAuthOptions): Promise<Authorization> {
      const externalSignal = options.signal
      const controller = createCancellation()
      const signal = controller.signal
      const current = ++generation
      const cancelled = () => current !== generation || signal.aborted
      const cleanup = () => {
        if (active === cancel) active = undefined
        try {
          externalSignal?.removeEventListener('abort', cancel)
        } catch {
          void 0
        }
      }
      const cancel = () => {
        if (active === cancel) active = undefined
        controller.abort()
        cleanup()
      }
      const previous = active
      active = cancel
      previous?.()
      let session
      try {
        if (!cancelled()) {
          externalSignal?.addEventListener('abort', cancel)
          if (externalSignal?.aborted) cancel()
          const request = { ...options, signal }
          if (!cancelled()) session = await authorizeWithGitHub(request)
        }
      } catch {
        cleanup()
        if (cancelled()) throw new Error('Authorization cancelled')
        throw new Error('GitHub authorization failed')
      }
      if (!session || cancelled()) {
        cleanup()
        throw new Error('Authorization cancelled')
      }
      let used = false
      return {
        userCode: session.userCode,
        verificationUri: session.verificationUri,
        expiresIn: session.expiresIn,
        wait: async () => {
          if (used) throw new Error('Authorization has already been awaited')
          used = true
          try {
            let token: string
            try {
              token = await session.wait()
            } catch {
              throw new Error(
                cancelled() ? 'Authorization cancelled' : 'GitHub authorization failed',
              )
            }
            if (cancelled()) throw new Error('Authorization cancelled')
            try {
              store.write(token)
            } catch (error) {
              throw storageError(error, 'write', 'Could not save GitHub credential')
            }
          } finally {
            cleanup()
          }
        },
      }
    },

    cancelAuthorization(): void {
      generation++
      const previous = active
      active = undefined
      previous?.()
    },

    signOut(): void {
      generation++
      const previous = active
      active = undefined
      previous?.()
      try {
        store.remove()
      } catch (error) {
        throw storageError(error, 'remove', 'Could not remove GitHub credential')
      }
    },
  }
}
