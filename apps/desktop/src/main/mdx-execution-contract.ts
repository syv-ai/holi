import type { MdxArtifactGraph } from '@holi/shared'

export interface MdxExecutionBounds {
  x: number
  y: number
  width: number
  height: number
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
