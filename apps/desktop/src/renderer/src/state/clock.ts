import { stampDate } from '@holi/shared'
import { atom } from 'jotai'

function localNow(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
  )
}

export const nowAtom = atom<string>(localNow())

export const todayAtom = atom((get) => stampDate(get(nowAtom)) ?? get(nowAtom).slice(0, 10))

export const tickNowAtom = atom(null, (get, set) => {
  const next = localNow()
  if (next !== get(nowAtom)) set(nowAtom, next)
})
