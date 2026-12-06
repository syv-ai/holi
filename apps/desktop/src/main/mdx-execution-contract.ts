import type { MdxArtifactGraph } from '@holi/shared'

export interface MdxExecutionBounds {
  x: number
  y: number
  width: number
  height: number
}

export function validateMdxExecutionBounds(value: unknown): MdxExecutionBounds {
  if (!value || typeof value !== 'object') throw new Error('Invalid MDX execution bounds')
  const { x, y, width, height } = value as Record<string, unknown>
  if (
    [x, y, width, height].some((item) => typeof item !== 'number' || !Number.isFinite(item)) ||
    (width as number) <= 0 ||
    (height as number) <= 0 ||
    Math.abs(x as number) > 100_000 ||
    Math.abs(y as number) > 100_000 ||
    (width as number) > 10_000 ||
    (height as number) > 10_000
  )
    throw new Error('Invalid MDX execution bounds')
  return { x: x as number, y: y as number, width: width as number, height: height as number }
}

export interface MdxExecutionPresentation {
  place(bounds: MdxExecutionBounds): void
  retire(): void
  closed: Promise<void>
}

export interface MdxExecutionHost {
  create(input: {
    graph: MdxArtifactGraph
    bounds: MdxExecutionBounds
    signal: AbortSignal
    current: () => boolean
  }): Promise<MdxExecutionPresentation>
  close(): Promise<void>
}
