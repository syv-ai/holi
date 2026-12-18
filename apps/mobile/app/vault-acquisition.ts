import { isRemote, isValidWorkingCopyBranch } from '@holi/shared/mobile-path-safety'
import type { VaultSelection } from './vault-selection-registry'
import {
  AcquisitionCancelled,
  isAcquisitionCancelled,
  throwIfAcquisitionCancelled,
  type AcquisitionOptions,
  type AcquisitionSignal,
} from './working-copy'

type Identity = { remote: string; branch: string; nativeId: string }
type Copy = {
  reopen(): Promise<Identity>
  acquire(options?: AcquisitionOptions): Promise<Identity>
}
type Dependencies = {
  registry: {
    list(): VaultSelection[]
    selected(): VaultSelection | null
    activate(selection: VaultSelection): void
  }
  rootFor(remote: string, acquiring: boolean): string
  credential(): string | null
  workingCopy(selection: VaultSelection & { root: string }, credential?: string): Copy
}

const publicFailure = () => new Error('Vault could not be opened')

export function createVaultAcquisition(deps: Dependencies) {
  let pending = Promise.resolve()
  const serialize = <T>(operation: () => Promise<T>) => {
    const result = pending.then(operation, operation)
    pending = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
  const validate = (selection: VaultSelection) => {
    if (
      !selection ||
      typeof selection.remote !== 'string' ||
      typeof selection.branch !== 'string' ||
      !isRemote(selection.remote) ||
      selection.remote.split('/').some((segment) => segment === '.' || segment.length > 100) ||
      !isValidWorkingCopyBranch(selection.branch)
    )
      throw publicFailure()
    return { remote: selection.remote, branch: selection.branch }
  }
  const canonicalize = (selection: VaultSelection) => {
    const existing = deps.registry
      .list()
      .find((entry) => entry.remote.toLowerCase() === selection.remote.toLowerCase())
    return { remote: existing?.remote ?? selection.remote.toLowerCase(), branch: selection.branch }
  }
  const binding = (identity: Identity, selection: VaultSelection) => {
    if (
      !identity ||
      typeof identity.remote !== 'string' ||
      identity.remote.toLowerCase() !== selection.remote.toLowerCase() ||
      identity.branch !== selection.branch ||
      typeof identity.nativeId !== 'string' ||
      !identity.nativeId
    )
      throw publicFailure()
  }
  const copyFor = (selection: VaultSelection, credential?: string) =>
    deps.workingCopy(
      { ...selection, root: deps.rootFor(selection.remote, credential !== undefined) },
      credential,
    )
  const safe = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation()
    } catch (error) {
      if (isAcquisitionCancelled(error)) throw new AcquisitionCancelled()
      throw publicFailure()
    }
  }
  return {
    list: () => {
      try {
        return deps.registry.list()
      } catch {
        throw publicFailure()
      }
    },
    restore: () =>
      serialize(() =>
        safe(async () => {
          const selection = deps.registry.selected()
          if (!selection) return null
          const valid = canonicalize(validate(selection))
          binding(await copyFor(valid).reopen(), valid)
          return valid
        }),
      ),
    open: (input: VaultSelection) => {
      const snapshot = input && { remote: input.remote, branch: input.branch }
      return serialize(() =>
        safe(async () => {
          const selection = canonicalize(validate(snapshot))
          binding(await copyFor(selection).reopen(), selection)
          deps.registry.activate(selection)
          return selection
        }),
      )
    },
    acquire: async (input: VaultSelection, options: AcquisitionOptions = {}) => {
      const snapshot = input && { remote: input.remote, branch: input.branch }
      const signal: AcquisitionSignal | undefined = options.signal
      throwIfAcquisitionCancelled(signal)
      return serialize(() =>
        safe(async () => {
          throwIfAcquisitionCancelled(signal)
          const selection = canonicalize(validate(snapshot))
          const token = deps.credential()
          if (typeof token !== 'string' || !token.trim()) throw publicFailure()
          const identity = await copyFor(selection, token).acquire({ signal })
          binding(identity, selection)
          throwIfAcquisitionCancelled(signal)
          deps.registry.activate(selection)
          return selection
        }),
      )
    },
  }
}
