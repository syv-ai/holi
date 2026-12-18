type UpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'ready'

export type UpdateChannel = 'stable' | 'dev'

export function parseUpdatePrefs(raw: unknown): {
  enabled: boolean
  channel: UpdateChannel | null
} {
  const value = raw as { enabled?: unknown; channel?: unknown } | null
  return {
    enabled: value?.enabled !== false,
    channel: value?.channel === 'dev' || value?.channel === 'stable' ? value.channel : null,
  }
}

export function defaultUpdateChannel(): UpdateChannel {
  return 'stable'
}

export interface UpdateStatus {
  channel: UpdateChannel
  supported: boolean
  enabled: boolean
  version: string
  state: UpdateState
  availableVersion: string | null
  percent: number | null
  lastCheckAt: number | null
  checkStartedAt: number | null
  lastError: string | null
}

export type UpdateEvent =
  | { type: 'check-started' }
  | { type: 'available'; version: string }
  | { type: 'not-available' }
  | { type: 'progress'; percent: number }
  | { type: 'downloaded'; version: string }
  | { type: 'error'; message: string }

/** @public */
export const CHECK_COOLDOWN_MS = 5 * 60 * 1000
/** @public */
export const CHECK_STALE_MS = 60 * 1000

export function initialStatus(input: {
  supported: boolean
  enabled: boolean
  version: string
  channel?: UpdateChannel
}): UpdateStatus {
  return {
    ...input,
    channel: input.channel ?? 'stable',
    state: 'idle',
    availableVersion: null,
    percent: null,
    lastCheckAt: null,
    checkStartedAt: null,
    lastError: null,
  }
}

function settled(state: UpdateState): boolean {
  return state === 'available' || state === 'downloading' || state === 'ready'
}

function fetching(state: UpdateState): boolean {
  return state === 'available' || state === 'downloading'
}

function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0
  return Math.max(0, Math.min(100, Math.round(percent)))
}

export function reduce(status: UpdateStatus, event: UpdateEvent, now: number): UpdateStatus {
  switch (event.type) {
    case 'check-started':
      return {
        ...status,
        state: settled(status.state) ? status.state : 'checking',
        checkStartedAt: now,
        lastError: null,
      }

    case 'available': {
      const superseded = status.state === 'ready' && event.version !== status.availableVersion
      return {
        ...status,
        state: superseded
          ? 'downloading'
          : status.state === 'downloading' || status.state === 'ready'
            ? status.state
            : 'available',
        availableVersion: event.version,
        percent: superseded ? null : status.percent,
        lastCheckAt: now,
        checkStartedAt: null,
      }
    }

    case 'not-available':
      if (settled(status.state)) return { ...status, lastCheckAt: now, checkStartedAt: null }
      return {
        ...status,
        state: 'idle',
        availableVersion: null,
        percent: null,
        lastCheckAt: now,
        checkStartedAt: null,
      }

    case 'progress':
      return {
        ...status,
        state: 'downloading',
        percent: clampPercent(event.percent),
        checkStartedAt: null,
      }

    case 'downloaded':
      return {
        ...status,
        state: 'ready',
        availableVersion: event.version,
        percent: 100,
        checkStartedAt: null,
        lastError: null,
      }

    case 'error':
      return {
        ...status,
        state:
          status.state === 'downloading'
            ? 'available'
            : status.state === 'checking'
              ? 'idle'
              : status.state,
        percent: null,
        lastError: event.message,
        lastCheckAt: now,
        checkStartedAt: null,
      }
  }
}

export function shouldCheck(
  status: UpdateStatus,
  source: 'user' | 'background',
  now: number,
): boolean {
  if (!status.supported) return false
  if (source === 'background' && !status.enabled) return false
  if (fetching(status.state)) return false
  if (status.checkStartedAt !== null) return now - status.checkStartedAt >= CHECK_STALE_MS
  if (source === 'user') return true
  return status.lastCheckAt === null || now - status.lastCheckAt >= CHECK_COOLDOWN_MS
}
