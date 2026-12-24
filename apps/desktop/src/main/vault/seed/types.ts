export interface SeedContribution {
  id: string
  owns?: readonly string[]
  once: Record<string, string | Uint8Array>
  shipped: Record<string, string>
  fragments?: Record<string, readonly unknown[]>
  merge?: Record<string, MergeFile>
  besideLink?: Record<string, { path: string; merge: MergeFile }>
}

export type MergeFile = (
  existing: string | null,
  fragments: readonly unknown[],
  has: (rel: string) => Promise<boolean>,
  read: (rel: string) => Promise<string | null>,
) => Promise<string | null>

export interface SeedResult {
  written: string[]
}

export interface SettingsFragment {
  hooks?: (
    | { event: string; matcher?: string; script: string; args?: string[] }
    | { event: string; matcher?: string; command: string }
  )[]
  permissions?: { ask?: string[]; allow?: string[]; deny?: string[] }
  retired?: {
    hooks?: { sha256: string[]; replacedBy: string; holding: string[] }
    ask?: string[]
  }
}
