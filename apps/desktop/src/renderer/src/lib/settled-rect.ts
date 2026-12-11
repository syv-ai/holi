export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const TIMEOUT_MS = 8_000
const SETTLE_MS = 400
const POLL_MS = 50
const OVERLAY_WAIT_MS = 1_500

const OVERLAY = ['dialog', 'alertdialog', 'menu', 'listbox']
  .map((role) => `body > :not(#root) [role="${role}"], body > [role="${role}"]`)
  .join(', ')

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function bodyOf(key: string): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>(`[data-tab="${CSS.escape(key)}"]`)
  for (const el of all) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) return el
  }
  return null
}

const overlaid = (): boolean =>
  [...document.querySelectorAll<HTMLElement>(OVERLAY)].some((o) => {
    const r = o.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  })

const busy = (el: HTMLElement): boolean =>
  el.getAttribute('aria-busy') === 'true' || el.querySelector('[aria-busy="true"]') !== null

async function motionDone(el: HTMLElement): Promise<void> {
  const finite = el
    .getAnimations({ subtree: true })
    .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
  await Promise.all(finite.map((a) => a.finished.catch(() => {})))
}

export async function settledRect(key: string): Promise<Rect> {
  const deadline = Date.now() + TIMEOUT_MS
  let overlaySince: number | null = null
  while (Date.now() < deadline) {
    const el = bodyOf(key)
    if (el !== null && overlaid()) {
      overlaySince ??= Date.now()
      if (Date.now() - overlaySince > OVERLAY_WAIT_MS) {
        throw new Error('a dialog or menu is open over Holi; close it and try again')
      }
    } else if (el !== null && !busy(el)) {
      overlaySince = null
      await Promise.race([Promise.all([document.fonts.ready, motionDone(el)]), wait(1_000)])
      await wait(SETTLE_MS)
      if (bodyOf(key) === el && !busy(el) && !overlaid()) {
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }
    }
    await wait(POLL_MS)
  }
  throw new Error('the tab did not finish drawing in time')
}
