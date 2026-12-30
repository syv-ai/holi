import type { ProviderResult, ResourceContactAddress } from '@holi/shared'
import { ProviderSyncError } from '../../../main/plugin-api'

type Run = (args: string[], signal: AbortSignal) => Promise<unknown>
type Row = { name?: unknown; email?: unknown; emails?: unknown }
const pageLimit = 50
const emailPattern = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u

function rows(value: unknown): Row[] {
  const list = (value as { contacts?: unknown } | null)?.contacts
  if (!Array.isArray(list) || list.length > pageLimit)
    throw new Error('Proton returned invalid contact suggestions.')
  return list.filter((item): item is Row => item !== null && typeof item === 'object')
}

export function protonContactSuggestions(run: Run) {
  let pending: AbortController | undefined
  return async (
    request: { query: string },
    bindingSignal: AbortSignal,
  ): Promise<ProviderResult<ResourceContactAddress[]>> => {
    const query = request.query.trim()
    if (!query || query.length > 120 || /\p{Cc}/u.test(query))
      return { ok: false, error: { code: 'invalid-input', message: 'Enter a contact search.' } }
    if (bindingSignal.aborted)
      return { ok: false, error: { code: 'unavailable', message: 'Contact search was cancelled.' } }
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    const signal = AbortSignal.any([bindingSignal, controller.signal])
    try {
      const output = rows(
        await run(
          ['list', '--keyword=' + query, '--page', '0', '--limit', String(pageLimit)],
          signal,
        ),
      )
      if (signal.aborted)
        return {
          ok: false,
          error: { code: 'unavailable', message: 'Contact search was cancelled.' },
        }
      const found = new Map<string, ResourceContactAddress>()
      for (const row of output) {
        const name = typeof row.name === 'string' ? row.name.trim() : ''
        const addresses = [row.email, ...(Array.isArray(row.emails) ? row.emails : [])]
        for (const raw of addresses) {
          if (typeof raw !== 'string') continue
          const address = raw
            .trim()
            .replace(/^(home|work|other):/iu, '')
            .trim()
          if (!emailPattern.test(address)) continue
          const normalized = address.toLowerCase()
          if (!found.has(normalized)) found.set(normalized, { address, ...(name ? { name } : {}) })
          if (found.size === 8) return { ok: true, value: [...found.values()] }
        }
      }
      return { ok: true, value: [...found.values()] }
    } catch (error) {
      if (signal.aborted)
        return {
          ok: false,
          error: { code: 'unavailable', message: 'Contact search was cancelled.' },
        }
      if (error instanceof ProviderSyncError) return { ok: false, error: error.error }
      return { ok: false, error: { code: 'unavailable', message: 'Proton contact search failed.' } }
    } finally {
      if (pending === controller) pending = undefined
    }
  }
}
