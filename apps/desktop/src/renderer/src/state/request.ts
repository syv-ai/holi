import { atom, type Getter, type PrimitiveAtom, type Setter } from 'jotai'

export type Request<T extends object> = T & { seq: number }

export type RequestAtom<T extends object> = PrimitiveAtom<Request<T> | null>

export function requestAtom<T extends object>(): RequestAtom<T> {
  return atom<Request<T> | null>(null)
}

export function raise<T extends object>(
  get: Getter,
  set: Setter,
  target: RequestAtom<T>,
  payload: T,
): void {
  set(target, { ...payload, seq: (get(target)?.seq ?? 0) + 1 })
}
