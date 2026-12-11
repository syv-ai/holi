import { THEME_TOKENS, type ThemeBlock, type ThemeMode } from '@holi/shared'
import TAILWIND_THEME from 'tailwindcss/theme.css?raw'
import { holiTheme } from '../../../main/plugin-api'

const PALETTE: ReadonlyMap<string, string> = new Map(
  [...TAILWIND_THEME.matchAll(/--(color-[a-z]+(?:-\d{2,3})?)\s*:\s*([^;]+);/g)].map((m) => [
    m[1]!,
    m[2]!.trim(),
  ]),
)

export function appBaseTokens(mode: ThemeMode): ThemeBlock {
  return holiTheme()[mode]
}

/** @public */
export function missingBaseTokens(mode: ThemeMode): string[] {
  const base = appBaseTokens(mode)
  return THEME_TOKENS.filter((token) => !(token in base))
}

export function paletteFor(block: ThemeBlock): ThemeBlock {
  const out: ThemeBlock = {}
  for (const value of Object.values(block)) {
    for (const [, name] of value.matchAll(/var\(\s*--(color-[a-z0-9-]+)\s*\)/g)) {
      const colour = PALETTE.get(name!)
      if (colour !== undefined) out[name!] = colour
    }
  }
  return out
}
