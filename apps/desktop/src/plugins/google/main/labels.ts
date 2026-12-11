import type { GoogleApi } from './api'

const LABELS_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/labels'

interface RawLabel {
  id?: string
  name?: string
  type?: string
}

export async function fetchLabelNamesStrict(api: GoogleApi): Promise<Map<string, string>> {
  const page = await api.get<{ labels?: RawLabel[] }>(LABELS_URL)
  return new Map(
    (page.labels ?? []).flatMap((label) =>
      label.type === 'user' && label.id !== undefined && label.name !== undefined
        ? [[label.id, label.name] as const]
        : [],
    ),
  )
}

export async function fetchLabelNames(api: GoogleApi): Promise<Map<string, string>> {
  try {
    return await fetchLabelNamesStrict(api)
  } catch {
    return new Map()
  }
}
