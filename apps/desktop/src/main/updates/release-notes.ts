const RELEASES_REPO = 'syv-ai/holi'

interface ReleaseNotes {
  version: string
  name: string
  body: string
  url: string
}

export type ReleaseNotesAnswer =
  { kind: 'found'; notes: ReleaseNotes } | { kind: 'none' } | { kind: 'unreachable' }

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export const isReleaseVersion = (version: string): boolean => VERSION.test(version)

const releaseUrl = (version: string): string =>
  `https://github.com/${RELEASES_REPO}/releases/tag/v${version}`

export function createReleaseNotes(deps: {
  fetch: (url: string, init: { headers: Record<string, string> }) => Promise<Response>
}): (version: string) => Promise<ReleaseNotesAnswer> {
  const known = new Map<string, ReleaseNotesAnswer>()
  return async (version) => {
    if (!isReleaseVersion(version)) return { kind: 'none' }
    const was = known.get(version)
    if (was !== undefined) return was
    let raw: { name?: unknown; body?: unknown } | null
    try {
      const response = await deps.fetch(
        `https://api.github.com/repos/${RELEASES_REPO}/releases/tags/v${version}`,
        { headers: { Accept: 'application/vnd.github+json' } },
      )
      if (response.status === 404) {
        known.set(version, { kind: 'none' })
        return { kind: 'none' }
      }
      if (!response.ok) return { kind: 'unreachable' }
      raw = (await response.json()) as { name?: unknown; body?: unknown } | null
    } catch {
      return { kind: 'unreachable' }
    }
    const answer: ReleaseNotesAnswer = {
      kind: 'found',
      notes: {
        version,
        name: typeof raw?.name === 'string' && raw.name !== '' ? raw.name : `Holi ${version}`,
        body: typeof raw?.body === 'string' ? raw.body.trim() : '',
        url: releaseUrl(version),
      },
    }
    known.set(version, answer)
    return answer
  }
}
