import type { GoogleApi } from './api'

const COLORS_URL = 'https://www.googleapis.com/calendar/v3/colors'

interface ColorsResponse {
  event?: Record<string, { background?: string; foreground?: string }>
}

export async function fetchEventColors(api: GoogleApi): Promise<Record<string, string>> {
  try {
    const res = await api.get<ColorsResponse>(COLORS_URL)
    const palette: Record<string, string> = {}
    for (const [id, entry] of Object.entries(res.event ?? {})) {
      if (entry.background !== undefined) palette[id] = entry.background
    }
    return palette
  } catch {
    return {}
  }
}
