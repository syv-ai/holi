import { isRemote, isValidWorkingCopyBranch } from '@holi/shared/mobile-path-safety'
import type { VaultSelection } from './vault-selection-registry'

type Identity = { remote: string; branch: string; nativeId: string }
type Copy = { reopen(): Promise<Identity>; acquire(): Promise<Identity> }
type Dependencies = {
  registry: {
    list(): VaultSelection[]
    selected(): VaultSelection | null
    activate(selection: VaultSelection): void
  }
  rootFor(remote: string): string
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
    if (!selection || !isRemote(selection.remote) || !isValidWorkingCopyBranch(selection.branch))
      throw publicFailure()
    return { remote: selection.remote, branch: selection.branch }
  }
  const binding = (identity: Identity, selection: VaultSelection) => {
    if (
      !identity ||
      identity.remote !== selection.remote ||
      identity.branch !== selection.branch ||
      typeof identity.nativeId !== 'string' ||
      !identity.nativeId
    )
      throw publicFailure()
  }
  const copyFor = (selection: VaultSelection, credential?: string) =>
    deps.workingCopy({ ...selection, root: deps.rootFor(selection.remote) }, credential)
  const safe = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation()
    } catch {
      throw publicFailure()
    }
  }
  return {
    list: () => deps.registry.list(),
    restore: () =>
      safe(async () => {
        const selection = deps.registry.selected()
        if (!selection) return null
        const valid = validate(selection)
        binding(await copyFor(valid).reopen(), valid)
        return valid
      }),
    open: (input: VaultSelection) =>
      serialize(() =>
        safe(async () => {
          deps.registry.list()
          const selection = validate(input)
          binding(await copyFor(selection).reopen(), selection)
          deps.registry.activate(selection)
          return selection
        }),
      ),
    acquire: (input: VaultSelection) =>
      serialize(() =>
        safe(async () => {
          deps.registry.list()
          const selection = validate(input)
          const token = deps.credential()
          if (!token) throw publicFailure()
          const identity = await copyFor(selection, token).acquire()
          binding(identity, selection)
          deps.registry.activate(selection)
          return identity
        }),
      ),
  }
}
