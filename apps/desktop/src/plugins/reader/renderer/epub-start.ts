import type { View } from './vendor/foliate/view.js'

type Openable = Pick<View, 'init' | 'addEventListener' | 'removeEventListener'>

export async function startReading(
  view: Openable,
  saved: string | undefined,
  forget: () => void,
): Promise<void> {
  let shown = false
  const onLoad = () => (shown = true)
  view.addEventListener('load', onLoad)
  try {
    if (saved !== undefined) {
      const placed = await view.init({ lastLocation: saved }).then(
        () => shown,
        () => false,
      )
      if (placed) return
      forget()
    }
    await view.init({ showTextStart: true })
    if (!shown) throw new Error('The book’s first page didn’t load.')
  } finally {
    view.removeEventListener('load', onLoad)
  }
}
