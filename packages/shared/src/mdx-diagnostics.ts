export interface MdxDiagnostic {
  message: string
  line: number
  column: number
}

/** A compiled module graph is inert data; consumers must not evaluate it in a privileged context. */
export interface MdxArtifactGraph {
  id: string
  generation: number
  entry: string
  modules: MdxArtifactModule[]
  resources?: MdxArtifactResource[]
}

export type MdxArtifactResource =
  | {
      path: string
      kind: 'stylesheet'
      source: string
      imports: Record<string, { path: string }>
    }
  | { path: string; kind: 'binary'; mime: string; base64: string }

export interface MdxArtifactModule {
  path: string
  code: string
  imports: Record<
    string,
    { path: string } | { resource: string } | { runtime: 'react' | 'react/jsx-runtime' }
  >
}

export interface MdxArtifactPublication {
  id: string
  generation: number
}

export interface MdxExecutionRef extends MdxArtifactPublication {
  lease: string
  epoch: number
}

export interface MdxExecutionBounds {
  x: number
  y: number
  width: number
  height: number
}

export type MdxExecutionTheme = 'light' | 'dark'

export interface MdxExecutionIntent extends MdxExecutionRef {
  revision: number
  bounds: MdxExecutionBounds | null
  theme: MdxExecutionTheme
}

export type MdxExecutionState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'error'; reason: 'guest' | 'cleanup' }

export const MAX_MDX_ARTIFACT_BYTES = 2 * 1024 * 1024
export const MAX_MDX_ARTIFACT_GRAPH_BYTES = 4 * 1024 * 1024

// The compiler transports raw specifiers; the broker also caps the canonical HTTPS URL.
export const MAX_MDX_SPECIFIER_LENGTH = 4096

// Shared by the offline compiler guest and the main process that validates its reply.
export const MAX_MDX_INSPECTION_DEPENDENCIES = 64
export const MAX_MDX_INSPECTION_DIAGNOSTICS = 32
export const MAX_MDX_DIAGNOSTIC_MESSAGE_LENGTH = 512

export const MDX_RESOURCE_PURPOSE = 'mdx-external-code-preview'

export interface MdxExternalResourceRequest {
  id: string
  origin: string
  purpose: typeof MDX_RESOURCE_PURPOSE
}

export interface MdxExternalResourceGrant {
  id: string
  origin: string
  purpose: typeof MDX_RESOURCE_PURPOSE
  /** Access is already blocked; revoke this same ID again to save the removal. */
  revocationPending?: boolean
}

/** External dependency controls for one diagnostics lease and source generation. */
export interface MdxExternalResourceState {
  generation: number
  pending: MdxExternalResourceRequest[]
  approved: MdxExternalResourceGrant[]
  /** On read failure, approved contains only known Revoke controls and pending is empty. */
  listError?: string
}

/** Push invalidation only; the renderer must re-read controls through authenticated IPC. */
export const MDX_RESOURCE_EVENTS = 'core:mdx-resources'

export type MdxResourceEvent =
  | { remote: string; name: 'changed'; payload: null }
  | { remote: string; name: 'focused'; payload: MdxExecutionRef }

export type MdxCompileState =
  | { kind: 'checking' }
  | { kind: 'clean' }
  | { kind: 'syntax-error'; diagnostics: MdxDiagnostic[] }
  | { kind: 'unavailable'; message: string }
