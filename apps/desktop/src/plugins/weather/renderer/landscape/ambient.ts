/**
 * The two helpers the landscape takes from the design system, as it has
 * them (`motion/code/src/primitives/ambient.ts`, `atmosphere/dither.ts`).
 */
import { prefersReducedMotion } from '@/plugin-api'

/**
 * Stamps `data-ambient` on `el`: `live` while it is on screen, the window
 * visible and nobody has asked for reduced motion, `idle` otherwise. The
 * landscape moves only while it is live. Returns the undo.
 */
export function watchAmbient(el: HTMLElement): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {}
  let visible = false
  const apply = () => {
    el.dataset.ambient = visible && !document.hidden && !prefersReducedMotion() ? 'live' : 'idle'
  }
  const io = new IntersectionObserver(
    (entries) => {
      visible = entries.some((entry) => entry.isIntersecting)
      apply()
    },
    { threshold: 0.1 },
  )
  io.observe(el)
  document.addEventListener('visibilitychange', apply)
  apply()
  return () => {
    io.disconnect()
    document.removeEventListener('visibilitychange', apply)
  }
}

/** A CSS colour as its RGBA bytes, resolved by a 1px canvas. */
export function colorBytes(css: string): [number, number, number, number] {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = css
  ctx.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data
  return [r, g, b, a]
}
