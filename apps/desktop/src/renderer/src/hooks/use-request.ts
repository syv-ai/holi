import { useAtomValue, useStore } from 'jotai'
import { useEffect, useRef } from 'react'

import type { Request, RequestAtom } from '@/state/request'

const answered = new WeakMap<object, WeakMap<object, number>>()

export function useRequest<T extends object>(
  target: RequestAtom<T>,
  handler: (request: Request<T>) => void | false,
  { catchUp = false }: { catchUp?: boolean } = {},
): void {
  const store = useStore()
  const request = useAtomValue(target)
  const mountedAt = useRef(request?.seq ?? 0)

  useEffect(() => {
    if (request === null) return
    const byAtom = answered.get(store) ?? new WeakMap<object, number>()
    answered.set(store, byAtom)
    const seen = catchUp ? (byAtom.get(target) ?? 0) : mountedAt.current
    if (request.seq <= seen) return
    if (handler(request) === false) return
    if (catchUp) byAtom.set(target, request.seq)
    else mountedAt.current = request.seq
  })
}
