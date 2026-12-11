import { atom } from 'jotai'
import { activeRemoteAtom } from '@/plugin-api'
import { appsCap } from './apps-cap'

export const PREVIEW_SETTLE_MS = 1_500

const bump =
  (id: string) =>
  (all: Readonly<Record<string, number>>): Record<string, number> => ({
    ...all,
    [id]: (all[id] ?? 0) + 1,
  })

export const previewVersionsAtom = atom<Readonly<Record<string, number>>>({})

export const previewRequestsAtom = atom<Readonly<Record<string, number>>>({})

export const previewTakenAtom = atom(null, (_get, set, id: string) =>
  set(previewVersionsAtom, bump(id)),
)

export const refreshPreviewAtom = atom(null, async (get, set, id: string): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  await appsCap.forgetPreview(remote, { bundle: id })
  set(previewVersionsAtom, bump(id))
  set(previewRequestsAtom, bump(id))
})

export function frameIsUnobscured(frame: HTMLElement): boolean {
  if (document.visibilityState !== 'visible') return false
  const r = frame.getBoundingClientRect()
  if (r.width < 64 || r.height < 64) return false
  const inset = 16
  const points: [number, number][] = [
    [r.left + r.width / 2, r.top + r.height / 2],
    [r.left + inset, r.top + inset],
    [r.right - inset, r.top + inset],
    [r.left + inset, r.bottom - inset],
    [r.right - inset, r.bottom - inset],
  ]
  return points.every(([x, y]) => document.elementFromPoint(x, y) === frame)
}
