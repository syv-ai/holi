/** GitHub release updates for packaged Holi (docs/features/updates.md). */
import { join } from 'node:path'
import { app, powerMonitor } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import { jsonFileStore } from '../json-file-store'
import {
  initialStatus,
  defaultUpdateChannel,
  parseUpdatePrefs,
  reduce,
  shouldCheck,
  type UpdateChannel,
  type UpdateEvent,
  type UpdateStatus,
} from './state'

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const FIRST_CHECK_DELAY_MS = 10 * 1000

export interface Updater {
  status(): UpdateStatus
  /** A person's "Check now". */
  check(): Promise<UpdateStatus>
  /** Retry a download that failed. */
  download(): Promise<UpdateStatus>
  /** Quit and install the downloaded update after the normal quit teardown. */
  installOnQuit(): Promise<boolean>
  /** Quit and install the downloaded update after explicit restart confirmation. */
  install(): Promise<boolean>
  setEnabled(enabled: boolean): Promise<UpdateStatus>
  setChannel(channel: UpdateChannel): Promise<UpdateStatus>
  dispose(): void
}

export function createUpdater(deps: {
  send: (status: UpdateStatus) => void
  /** Before the app quits to install: what a quit through ⌘Q runs too, its
   *  confirm included. False when the person kept the app open. */
  beforeInstall: () => Promise<boolean>
  /** The installer refused after the teardown already ran (a deb's cancelled
   *  password prompt, a failed dpkg): Holi can no longer go on, so it says why
   *  and finishes the exit. */
  installFailed: (message: string) => void
}): Updater {
  const prefs = jsonFileStore(join(app.getPath('userData'), 'updates.json'), parseUpdatePrefs)
  let status = initialStatus({
    supported: app.isPackaged,
    enabled: true,
    version: app.getVersion(),
  })
  let interval: ReturnType<typeof setInterval> | null = null
  let firstCheck: ReturnType<typeof setTimeout> | null = null
  let switching = false
  let installing = false
  let installHandoff = false
  let installCallActive = false
  let generation = 0
  let operation: Promise<unknown> = Promise.resolve()
  let channelQueue: Promise<unknown> = Promise.resolve()
  let cancellationToken: { cancel(): void } | null = null
  let installChannel: UpdateChannel | null = null
  let activeOperations = 0
  const operations = new Set<Promise<unknown>>()
  let initialized = false

  const apply = (event: UpdateEvent): void => {
    if (switching || !initialized) return
    status = reduce(status, event, Date.now())
    if (event.type === 'available' || event.type === 'downloaded') installChannel = status.channel
    deps.send(status)
  }

  const run = async (source: 'user' | 'background'): Promise<UpdateStatus> => {
    await initialization
    if (switching || installing || !shouldCheck(status, source, Date.now())) return status
    apply({ type: 'check-started' })
    const runGeneration = generation
    activeOperations += 1
    const active = (async () => {
      try {
        const result = await autoUpdater.checkForUpdates()
        if (!result) return
        cancellationToken = result.cancellationToken ?? null
        if (runGeneration !== generation) cancellationToken?.cancel()
        // checkForUpdates resolves before electron-updater's auto-download.
        // Drain the download before a channel switch starts its new check.
        await result.downloadPromise
      } catch (err) {
        if (runGeneration === generation) {
          apply({ type: 'error', message: err instanceof Error ? err.message : String(err) })
        }
      } finally {
        if (runGeneration === generation) cancellationToken = null
        activeOperations -= 1
      }
    })()
    operation = active
    operations.add(active)
    void active.finally(() => operations.delete(active))
    await active
    return status
  }
  const background = (): void => void run('background')

  /**
   * Hand over to the installer. A deb installs through pkexec synchronously
   * inside `quitAndInstall`, which on failure emits `error` and returns without
   * quitting; that error, caught while the call runs, is the install's. True
   * when the installer took over the quit.
   */
  const quitAndInstall = (): boolean => {
    if (installHandoff) return true
    let failure: Error | null = null
    const onError = (err: Error): void => {
      failure = err
    }
    installHandoff = true
    installCallActive = true
    autoUpdater.on('error', onError)
    try {
      autoUpdater.quitAndInstall()
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err))
    } finally {
      installCallActive = false
      autoUpdater.removeListener('error', onError)
    }
    if (failure === null) return true
    installHandoff = false
    installing = false
    deps.installFailed(failure.message)
    return false
  }

  if (status.supported) {
    // Squirrel cannot unstage ZIPs; install only the selected one after quit teardown.
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.logger = {
      info: (m: unknown) => console.log('[updates]', m),
      warn: (m: unknown) => console.warn('[updates]', m),
      error: (m: unknown) => console.error('[updates]', m),
    }
    autoUpdater.on('update-available', (info: UpdateInfo) =>
      apply({ type: 'available', version: info.version }),
    )
    autoUpdater.on('update-not-available', () => apply({ type: 'not-available' }))
    autoUpdater.on('download-progress', (p: ProgressInfo) =>
      apply({ type: 'progress', percent: p.percent }),
    )
    autoUpdater.on('update-downloaded', (info: UpdateInfo) =>
      apply({ type: 'downloaded', version: info.version }),
    )
    autoUpdater.on('error', (err: Error) => {
      apply({ type: 'error', message: err.message })
      // macOS stages the update after quitAndInstall returns. Its native error
      // is the only signal that this asynchronous handoff did not take over.
      if (installHandoff && !installCallActive) {
        installHandoff = false
        installing = false
        deps.installFailed(err.message)
      }
    })

    // A laptop shut for a week notices on the way back, not hours later;
    // `shouldCheck` holds both to the cooldown.
    interval = setInterval(background, CHECK_INTERVAL_MS)
    firstCheck = setTimeout(background, FIRST_CHECK_DELAY_MS)
    app.on('browser-window-focus', background)
    powerMonitor.on('resume', background)
  }

  const initialization = prefs.read().then(
    ({ enabled, channel: chosen }) => {
      const channel = chosen ?? defaultUpdateChannel(process.platform)
      status = { ...status, enabled, channel }
      autoUpdater.channel = channel === 'dev' ? 'dev' : 'latest'
      autoUpdater.allowPrerelease = channel === 'dev'
      initialized = true
      deps.send(status)
    },
    (err: unknown) => {
      initialized = true
      status = { ...status, lastError: err instanceof Error ? err.message : String(err) }
    },
  )

  return {
    status: () => status,
    check: () => run('user'),
    async download() {
      await initialization
      if (!status.supported || installing || status.state !== 'available') return status
      apply({ type: 'progress', percent: 0 })
      activeOperations += 1
      const active = (async () => {
        try {
          await autoUpdater.downloadUpdate()
        } catch (err) {
          apply({ type: 'error', message: err instanceof Error ? err.message : String(err) })
        } finally {
          activeOperations -= 1
        }
      })()
      operation = active
      operations.add(active)
      void active.finally(() => operations.delete(active))
      await active
      return status
    },
    async installOnQuit() {
      if (!status.supported || status.state !== 'ready' || installChannel !== status.channel)
        return false
      // Lock before draining: feed events can announce another ready update
      // while an earlier check is still settling.
      installing = true
      await initialization
      await channelQueue
      await drainOperations()
      if (installHandoff) return true
      if (switching || status.state !== 'ready' || installChannel !== status.channel) {
        installing = false
        return false
      }
      // macOS returns before native staging finishes. A synchronous installer
      // failure opens a notice that owns the eventual quit, so keep terminal
      // ownership with that notice rather than falling through to app.quit.
      quitAndInstall()
      return true
    },
    async install() {
      if (!status.supported || installing || status.state !== 'ready') return false
      // Freeze feed activity and drain any check/download before teardown. A
      // replacement download can remove the ready installer before it finishes.
      installing = true
      try {
        await channelQueue
        await drainOperations()
        if (switching || status.state !== 'ready' || installChannel !== status.channel) return false

        // The person clicked "Restart to update": that is the confirmation.
        // Flush, commit and push first, as on any quit.
        let go: boolean
        try {
          go = await deps.beforeInstall()
        } catch (err) {
          // A rejected shared quit preflight never authorizes installation.
          console.error('[updates] quit preflight failed; install cancelled:', err)
          go = false
        }
        if (!go || status.state !== 'ready' || installChannel !== status.channel) return false
        return quitAndInstall()
      } finally {
        if (!installHandoff) installing = false
      }
    },
    setChannel(channel) {
      if (installing) return Promise.resolve(status)
      const request = channelQueue.then(() => switchChannel(channel))
      channelQueue = request.catch(() => {})
      return request
    },
    async setEnabled(enabled) {
      await prefs.update((current) => ({ ...current, enabled }))
      status = { ...status, enabled }
      deps.send(status)
      return status
    },
    dispose() {
      if (interval !== null) clearInterval(interval)
      if (firstCheck !== null) clearTimeout(firstCheck)
      app.removeListener('browser-window-focus', background)
      powerMonitor.removeListener('resume', background)
      // The updater's own listeners stay for a downloaded update's explicit
      // quit-and-install path.
    },
  }

  async function drainOperations(): Promise<void> {
    while (operations.size > 0) await Promise.all([...operations])
  }

  async function switchChannel(channel: UpdateChannel): Promise<UpdateStatus> {
    await initialization
    if (installing || channel === status.channel) return status
    switching = true
    generation += 1
    cancellationToken?.cancel()
    cancellationToken = null
    try {
      await prefs.update((current) => ({ ...current, channel }))
    } catch (err) {
      // The old operation was invalidated before persisting. Drain it and
      // clear its transient state so a failed write cannot strand checking.
      await operation
      if (status.state === 'checking' || status.state === 'downloading') {
        installChannel = null
        status = {
          ...status,
          state: 'idle',
          availableVersion: null,
          percent: null,
          checkStartedAt: null,
        }
        deps.send(status)
      }
      switching = false
      throw err
    }
    await operation
    autoUpdater.channel = channel === 'dev' ? 'dev' : 'latest'
    autoUpdater.allowPrerelease = channel === 'dev'
    installChannel = null
    status = {
      ...status,
      channel,
      state: 'idle',
      availableVersion: null,
      percent: null,
      checkStartedAt: null,
      lastError: null,
    }
    switching = false
    deps.send(status)
    return run('user')
  }
}
