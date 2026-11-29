/** Browser-safe, serializable contracts for the UI's loaded mail list. */
interface MailListCursor {
  version: 1
  /** Account/list lifetime supplied by the adapter, never just a folder name. */
  owner: string
  /** Includes the query, filters and resolved account identities. */
  key: string
  historyId: string
}

export interface MailListRequest {
  /** All rows held by the caller, including rows beyond the disk cache. */
  loadedIds: string[]
  cursor?: MailListCursor
  /** Refresh the loaded set; omit for initial and continuation pages. */
  refresh?: boolean
}

export interface MailListContext {
  owner: string
  request: MailListRequest
}

export interface MailListResult {
  /** Missing rows are not departures; only explicit removals are authoritative. */
  mode: 'page' | 'delta' | 'coverage'
  cursor: MailListCursor
  removedIds: string[]
  revalidatedIds: string[]
}
