export type RenderSourceReport = {
  type: 'holi:render-source:report'
  version: 1
  nonce: string
  frameGeneration: number
  renderGeneration: number
} & (
  | { status: 'pending' | 'failed'; fingerprint?: never }
  | { status: 'installed'; fingerprint: string }
)
export function parseRenderSourceReport(value: unknown): RenderSourceReport | null
export function createRenderSourceReporter(): {
  pending(renderGeneration: number): void
  installed(input: { renderGeneration: number; fingerprint: string }): void
  failed(renderGeneration: number): void
  dispose(): void
}
