import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect } from 'react'
import { trpc } from '@/lib/trpc'

const FRESH_MS = 10 * 60_000

const sizesAtom = atom<Record<string, number>>({})
const askedAtAtom = atom(() => new Map<string, number>())

export function useRepoSize(remote: string | null): number | null {
  const sizes = useAtomValue(sizesAtom)
  const setSizes = useSetAtom(sizesAtom)
  const askedAt = useAtomValue(askedAtAtom)
  useEffect(() => {
    if (remote === null) return
    const at = askedAt.get(remote)
    if (at !== undefined && Date.now() - at < FRESH_MS) return
    askedAt.set(remote, Date.now())
    trpc.github.repoSize
      .query({ remote })
      .then(({ sizeKb }) => setSizes((prev) => ({ ...prev, [remote]: sizeKb })))
      .catch((err: unknown) => {
        askedAt.delete(remote)
        console.warn('[repo-usage] no size:', err)
      })
  }, [remote, setSizes, askedAt])
  return remote === null ? null : (sizes[remote] ?? null)
}
