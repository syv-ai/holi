/**
 * Pure updater state and check scheduling (docs/features/updates.md).
 * Keep a found or downloading update when checks overlap; a newer release
 * found while one is ready supersedes it.
 */

type UpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'ready'

/** Everything the renderer knows about updating Holi, pushed whole on change. */
export type UpdateChannel = 'stable' | 'dev'

/**
 * What `updates.json` holds, read leniently. `channel` is null until a person
 * picks one: only a choice is stored, so changing a default later reaches every
 * install that never chose.
 */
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

/**
 * The channel an install follows when none was chosen: stable, except on
 * Windows, which publishes only dev builds until it has a stable release. There
 * a fresh install would look for a `latest.yml` that does not exist and never
 * update.
 */
export function defaultUpdateChannel(platform: NodeJS.Platform): UpdateChannel {
  return platform === 'win32' ? 'dev' : 'stable'
}

export interface UpdateStatus {
  channel: UpdateChannel
  /** False in a dev build, where there is nothing to update. */
  supported: boolean
  /** Whether Holi checks on its own (Settings → Updates). */
  enabled: boolean
  /** The running version. */
  version: string
  state: UpdateState
  /** The version found, from `available` until it is installed; once `ready`,
   *  the version downloaded, which is the one an install installs. */
  availableVersion: string | null
  /** 0-100 while downloading, else null. */
  percent: number | null
  /** Epoch ms of the last check that answered, either way. */
  lastCheckAt: number | null
  /** Epoch ms a check in flight began, so a stuck one can be retried. */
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

/**
 * Background checks no closer together than this.
 * @public exported for its test
 */
export const CHECK_COOLDOWN_MS = 5 * 60 * 1000
/** A check with no answer for this long is dead, so it cannot block "Check
 *  now" forever.
 * @public exported for its test
 */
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

/** An update is in hand: a further check can only cause churn. */
function settled(state: UpdateState): boolean {
  return state === 'available' || state === 'downloading' || state === 'ready'
}

/** An update is being fetched: a check would only re-announce it. */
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
        // Never back to "checking" over an update already held.
        state: settled(status.state) ? status.state : 'checking',
        checkStartedAt: now,
        lastError: null,
      }

    case 'available': {
      // electron-updater re-announces a release it is already downloading or
      // holds. A different one while ready supersedes the held download: it is
      // fetched at once, and an install installs only the latest download.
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
        // A failed download leaves the update to retry; a failed check goes
        // quiet. Anything else keeps its state.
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

/**
 * Whether to run a check now. A person's "Check now" skips the cooldown, since
 * someone is waiting on it. Nothing checks over an update being fetched; a
 * ready one keeps checking, so a newer release replaces it before install.
 */
export function shouldCheck(
  status: UpdateStatus,
  source: 'user' | 'background',
  now: number,
): boolean {
  if (!status.supported) return false
  if (source === 'background' && !status.enabled) return false
  if (fetching(status.state)) return false
  // A check in flight, over a ready update too, blocks another until stale.
  if (status.checkStartedAt !== null) return now - status.checkStartedAt >= CHECK_STALE_MS
  if (source === 'user') return true
  return status.lastCheckAt === null || now - status.lastCheckAt >= CHECK_COOLDOWN_MS
}
