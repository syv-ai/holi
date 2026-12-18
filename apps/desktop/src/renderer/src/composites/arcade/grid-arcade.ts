/**
 * Adapted from MonoCode's `features/terminal/arcade/gridArcade.ts`
 * (https://github.com/hardbeat920/monocode), MIT License, Copyright (c) 2026 Nick;
 * see license in this folder.
 */
import type { ArcadeCastMember } from '@/state/plugin-types'

export type { ArcadeCastMember }

export const ARCADE_MODES = ['low', 'mid', 'hard'] as const
export type ArcadeMode = (typeof ARCADE_MODES)[number]

export type SpeechBubble = {
  text: string
  x: number
  y: number
  alpha: number
  accent: string
}

export type CellRect = { x: number; y: number; w: number; h: number }

export type PaperKind = 'doc' | 'task'

export type ArcadeSprite =
  | {
      kind: 'holi'
      cx: number
      cy: number
      size: number
      dx: number
      dy: number
      alpha: number
      mascot: string
      color: string
      frame: 'rest' | 'walk' | 'talk'
      player: boolean
    }
  | {
      kind: 'paper'
      paper: PaperKind
      cx: number
      cy: number
      size: number
      alpha: number
      color: string
    }
  | {
      kind: 'conflict'
      cx: number
      cy: number
      size: number
      alpha: number
    }

export type GridArcade = {
  resize(nextCols: number, nextRows: number): void
  setKeepOut(rects: readonly CellRect[]): void
  setCast(cast: readonly ArcadeCastMember[]): void
  takeControl(): void
  releaseControl(): void
  steer(x: number, y: number): void
  setMode(next: ArcadeMode): void
  mode(): ArcadeMode
  controlled(): boolean
  score(): number
  carrying(): number
  lead(): ArcadeCastMember | null
  step(dt: number): void
  speechBubble(): SpeechBubble | null
  sprites(): ArcadeSprite[]
  fade(): number
  stamp(out: Float32Array, stampCols: number, stampRows: number): void
}
