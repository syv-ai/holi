import type { BrowserWindow } from 'electron'

type LiquidGlass = {
  isGlassSupported(): boolean
  addView(
    handle: Buffer,
    options?: { cornerRadius?: number; tintColor?: string; opaque?: boolean },
  ): number
  unstable_setSubdued(id: number, subdued: number): void
}

let loaded: LiquidGlass | null | undefined

function liquidGlass(): LiquidGlass | null {
  if (loaded !== undefined) return loaded
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('electron-liquid-glass') as { default?: LiquidGlass } & LiquidGlass
    loaded = mod.default ?? mod
  } catch (error) {
    console.warn('[liquid-glass] unavailable, keeping vibrancy:', error)
    loaded = null
  }
  return loaded
}

export function wantsLiquidGlass(): boolean {
  if (process.platform !== 'darwin') return false
  if (Number(process.getSystemVersion().split('.')[0]) < 26) return false
  return liquidGlass()?.isGlassSupported() === true
}

export function applyLiquidGlass(win: BrowserWindow): void {
  const glass = liquidGlass()
  if (!glass) return
  win.webContents.once('did-finish-load', () => {
    try {
      const id = glass.addView(win.getNativeWindowHandle())
      try {
        if (id >= 0) glass.unstable_setSubdued(id, 1)
      } catch (error) {
        console.warn('[liquid-glass] subdued unavailable:', error)
      }
    } catch (error) {
      console.warn('[liquid-glass] addView failed:', error)
      win.setVibrancy('under-window')
    }
  })
}
