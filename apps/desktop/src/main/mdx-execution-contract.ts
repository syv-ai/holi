import type {
  MdxArtifactGraph,
  MdxExecutionBounds,
  MdxExecutionRef,
  MdxExecutionTheme,
} from '@holi/shared'

export interface MdxExecutionPlacement {
  bounds: MdxExecutionBounds
  theme: MdxExecutionTheme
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
  place(): void
  retire(): void
  ready: Promise<void>
  retired: Promise<void>
  closed: Promise<void>
}

export interface MdxExecutionHeading {
  heading: string
  current(): boolean
}

export interface MdxExecutionHost {
  start(input: {
    graph: MdxArtifactGraph
    reference: MdxExecutionRef
    focused(): void
    placement: () => MdxExecutionPlacement | null
    activateLink?: (href: string) => Promise<MdxExecutionHeading | null>
  }): MdxExecutionPresentation
  close(): Promise<void>
}
