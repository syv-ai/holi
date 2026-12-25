import { useState, type Dispatch, type SetStateAction } from 'react'

export interface KeptEdit<T> {
  value: T
  set: Dispatch<SetStateAction<T>>
  edited: boolean
  stored: T
}

export function useKeptEdit<T>(stored: T, same: (a: T, b: T) => boolean = Object.is): KeptEdit<T> {
  const [value, set] = useState(stored)
  const [seen, setSeen] = useState(stored)
  if (!same(seen, stored)) {
    setSeen(stored)
    if (same(value, seen)) set(stored)
  }
  return { value, set, edited: !same(value, stored), stored }
}
