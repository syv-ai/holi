import { atomWithStorage } from 'jotai/utils'

const READING_THEMES = ['light', 'sepia', 'dark', 'app', 'book'] as const
export type ReadingTheme = (typeof READING_THEMES)[number]

export const READING_THEME_LABELS: Record<ReadingTheme, string> = {
  light: 'Light',
  sepia: 'Sepia',
  dark: 'Dark',
  app: 'App',
  book: 'Book default',
}

export const readingThemeAtom = atomWithStorage<ReadingTheme>('holi.reader.epubTheme', 'app')

export function nextReadingTheme(theme: ReadingTheme): ReadingTheme {
  return READING_THEMES[(READING_THEMES.indexOf(theme) + 1) % READING_THEMES.length]!
}

const PAPERS = {
  light: { scheme: 'light', paper: '#ffffff', ink: '#1c1c1c', link: '#1a5fb4' },
  sepia: { scheme: 'light', paper: '#f4ecd8', ink: '#5b4636', link: '#8a4b08' },
  dark: { scheme: 'dark', paper: '#1c1c1e', ink: '#e4e4e4', link: '#8ab4f8' },
} as const

export interface AppColours {
  mode: string
  foreground: string
  primary: string
}

export function readingThemeCss(theme: ReadingTheme, app: AppColours): string {
  if (theme === 'book')
    return ':where(html) { color-scheme: light; background: #ffffff; color: #000000; }'
  if (theme === 'app')
    return `html { color-scheme: ${app.mode}; color: ${app.foreground}; background: transparent; }
a:any-link { color: ${app.primary}; }`
  const { scheme, paper, ink, link } = PAPERS[theme]
  return `html { color-scheme: ${scheme}; background: ${paper} !important; color: ${ink} !important; }
body { background: transparent !important; }
body *:not(a) { color: inherit !important; }
a:any-link, a:any-link * { color: ${link} !important; }`
}
