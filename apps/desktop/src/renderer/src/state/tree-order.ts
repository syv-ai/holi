import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { activeRemoteAtom } from './vaults'

const treeOrderByVaultAtom = atomWithStorage<Record<string, Record<string, string[]>>>(
  'holi:treeOrder',
  {},
)

export const treeOrderAtom = atom((get): Record<string, string[]> => {
  const remote = get(activeRemoteAtom)
  return remote === null ? {} : (get(treeOrderByVaultAtom)[remote] ?? {})
})

export const setTreeOrderAtom = atom(
  null,
  (get, set, folder: string, children: string[] | null) => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return
    const all = get(treeOrderByVaultAtom)
    const { [folder]: _previous, ...others } = all[remote] ?? {}
    set(treeOrderByVaultAtom, {
      ...all,
      [remote]: children === null ? others : { ...others, [folder]: children },
    })
  },
)
