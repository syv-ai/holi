interface MailListCursor {
  version: 1
  owner: string
  key: string
  historyId: string
}

interface MailListRequest {
  loadedIds: string[]
  cursor?: MailListCursor
  refresh?: boolean
}

export interface MailListContext {
  owner: string
  request: MailListRequest
}

export interface MailListResult {
  mode: 'page' | 'delta' | 'coverage'
  cursor: MailListCursor
  removedIds: string[]
  revalidatedIds: string[]
}
