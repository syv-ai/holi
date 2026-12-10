export type RecentKind = 'path' | 'surface' | 'command'

export interface RecentEntry {
  kind: RecentKind
  key: string
  id?: string
}

export const RECENTS_CAP = 50
