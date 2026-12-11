import { ARCADE_MODES, type ArcadeMode } from './grid-arcade'

const SCORES_DIR = '.holi/arcade/scores/'

interface BestRun {
  score: number
  at: string
}

export interface PlayerScores {
  login: string
  name?: string
  avatarUrl?: string
  best: Partial<Record<ArcadeMode, BestRun>>
}

export interface BoardRow {
  login: string
  name?: string
  avatarUrl?: string
  score: number
  at: string
}

export function scoresPath(login: string): string {
  return `${SCORES_DIR}${login.toLowerCase().replace(/[^a-z0-9-]/g, '-')}.json`
}

export function isScoresPath(path: string): boolean {
  return (
    path.startsWith(SCORES_DIR) &&
    path.endsWith('.json') &&
    !path.slice(SCORES_DIR.length).includes('/')
  )
}

function bestRun(raw: unknown): BestRun | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { score, at } = raw as Record<string, unknown>
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0) return undefined
  return { score: Math.floor(score), at: typeof at === 'string' ? at : '' }
}

export function parsePlayerScores(text: string): PlayerScores | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const data = raw as Record<string, unknown>
  if (typeof data.login !== 'string' || data.login === '') return null
  const best: PlayerScores['best'] = {}
  const rawBest =
    typeof data.best === 'object' && data.best !== null
      ? (data.best as Record<string, unknown>)
      : {}
  for (const mode of ARCADE_MODES) {
    const run = bestRun(rawBest[mode])
    if (run) best[mode] = run
  }
  return {
    login: data.login,
    ...(typeof data.name === 'string' ? { name: data.name } : {}),
    ...(typeof data.avatarUrl === 'string' ? { avatarUrl: data.avatarUrl } : {}),
    best,
  }
}

export function serializePlayerScores(scores: PlayerScores): string {
  return `${JSON.stringify(scores, null, 2)}\n`
}

export function recordRun(
  current: PlayerScores | null,
  player: { login: string; name?: string; avatarUrl?: string },
  mode: ArcadeMode,
  score: number,
  at: string,
): PlayerScores | null {
  if (score <= 0) return null
  const previous = current?.best[mode]
  if (previous !== undefined && previous.score >= score) return null
  return {
    login: player.login,
    ...(player.name ? { name: player.name } : {}),
    ...(player.avatarUrl ? { avatarUrl: player.avatarUrl } : {}),
    best: { ...current?.best, [mode]: { score, at } },
  }
}

export function boardFor(players: readonly PlayerScores[], mode: ArcadeMode): BoardRow[] {
  const rows: BoardRow[] = []
  for (const player of players) {
    const run = player.best[mode]
    if (!run) continue
    rows.push({
      login: player.login,
      ...(player.name ? { name: player.name } : {}),
      ...(player.avatarUrl ? { avatarUrl: player.avatarUrl } : {}),
      score: run.score,
      at: run.at,
    })
  }
  return rows.sort((a, b) => b.score - a.score || a.at.localeCompare(b.at))
}

const SPEED_ORDER: Record<ArcadeMode, number> = { low: 0, mid: 1, hard: 2 }

export function slowerMode(a: ArcadeMode, b: ArcadeMode): ArcadeMode {
  return SPEED_ORDER[a] <= SPEED_ORDER[b] ? a : b
}
