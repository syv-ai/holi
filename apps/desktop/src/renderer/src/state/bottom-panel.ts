import { atom } from 'jotai'
import { readStoredSize, writeStoredSize } from '@/lib/stored-size'

export type PanelTab = 'terminal' | 'output' | 'logs'

export interface BottomPanelState {
  open: boolean
  tab: PanelTab
  maximized: boolean
}

export const bottomPanelAtom = atom<BottomPanelState>({
  open: false,
  tab: 'terminal',
  maximized: false,
})

/** @public */
export function togglePanel(state: BottomPanelState, tab: PanelTab): BottomPanelState {
  if (state.open && state.tab === tab) return { ...state, open: false, maximized: false }
  return { ...state, open: true, tab }
}

export const togglePanelAtom = atom(null, (get, set, tab: PanelTab) =>
  set(bottomPanelAtom, togglePanel(get(bottomPanelAtom), tab)),
)

export const showPanelAtom = atom(null, (get, set, tab: PanelTab) =>
  set(bottomPanelAtom, { ...get(bottomPanelAtom), open: true, tab }),
)

export const PANEL_DEFAULT_HEIGHT = 280
export const PANEL_MIN_HEIGHT = 120
const PANEL_MAX_SHARE = 0.7

const HEIGHT_KEY = 'holi.bottom-panel.height'

export function clampPanelHeight(height: number, available: number): number {
  const max = Math.max(PANEL_MIN_HEIGHT, Math.floor(available * PANEL_MAX_SHARE))
  return Math.round(Math.min(max, Math.max(PANEL_MIN_HEIGHT, height)))
}

export function readPanelHeight(): number {
  return readStoredSize(HEIGHT_KEY, PANEL_DEFAULT_HEIGHT, PANEL_MIN_HEIGHT)
}

export function writePanelHeight(height: number): void {
  writeStoredSize(HEIGHT_KEY, height)
}
