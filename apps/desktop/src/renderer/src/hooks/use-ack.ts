import { useCallback, useEffect, useRef } from 'react'
import { prefersReducedMotion } from '@/lib/motion'

const VARIANTS = {
  bloom: { travels: false },
  tick: { travels: true },
  flash: { travels: false },
  nudge: { travels: true },
} as const

export type AckVariant = keyof typeof VARIANTS

const CLASSES = Object.keys(VARIANTS).map((v) => `motion-ack-${v}`)

export function useAck<T extends HTMLElement>() {
  const ref = useRef<T | null>(null)
  const cleanup = useRef<(() => void) | null>(null)

  useEffect(() => () => cleanup.current?.(), [])

  const ack = useCallback((variant: AckVariant) => {
    const node = ref.current
    if (node == null) return
    if (VARIANTS[variant].travels && prefersReducedMotion()) return

    cleanup.current?.()
    const className = `motion-ack-${variant}`

    node.classList.remove(...CLASSES)
    void node.offsetWidth
    node.classList.add(className)

    const done = (e: AnimationEvent) => {
      if (e.target !== node) return
      node.classList.remove(className)
      node.removeEventListener('animationend', done)
      cleanup.current = null
    }
    node.addEventListener('animationend', done)
    cleanup.current = () => {
      node.classList.remove(className)
      node.removeEventListener('animationend', done)
      cleanup.current = null
    }
  }, [])

  return { ref, ack }
}
