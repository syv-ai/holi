import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const updater = {
    on: (event: string, listener: (...args: any[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return updater
    },
    removeListener: (event: string, listener: (...args: any[]) => void) => {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((l) => l !== listener),
      )
      return updater
    },
    removeAllListeners: () => listeners.clear(),
    emit: (event: string, ...args: any[]) => {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
    listeners,
  } as Record<string, any>
  return {
    updater,
    read: vi.fn(),
    update: vi.fn(),
    macUpdater: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => `/tmp/holi-test/${name}`,
    isPackaged: true,
    getVersion: () => '0.1.2-dev.42',
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
}))
vi.mock('electron-updater', () => ({
  autoUpdater: mocks.updater,
  MacUpdater: mocks.macUpdater,
}))
vi.mock('../src/main/json-file-store', () => ({
  jsonFileStore: () => ({ read: mocks.read, update: mocks.update }),
}))

import { createUpdater } from '../src/main/updates/updater'
import { createMdxConsentStore, withMdxConsentQuit } from '../src/main/mdx-consent'
import { createQuitCoordinator } from '../src/main/quit-coordination'
import { finishQuit } from '../src/main/quit-tail'

const tick = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => {
  mocks.updater.removeAllListeners()
  Object.assign(mocks.updater, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: false,
    _channel: null,
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
  })
  // electron-updater's channel setter enables downgrades automatically.
  Object.defineProperty(mocks.updater, 'channel', {
    configurable: true,
    get() {
      return this._channel
    },
    set(channel) {
      this._channel = channel
      this.allowDowngrade = true
    },
  })
  mocks.read.mockResolvedValue({ enabled: true, channel: 'stable' })
  mocks.update.mockImplementation(async (change) => change({ enabled: true, channel: 'stable' }))
})

describe('updater channel switching', () => {
  it('uses Electron app.getVersion with the default updater adapter', () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    expect(updater.status().version).toBe('0.1.2-dev.42')
    expect(mocks.macUpdater).not.toHaveBeenCalled()
  })

  it('applies rapid channel selections in order', async () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    let persistFirst!: () => void
    const firstPersist = new Promise<void>((resolve) => {
      persistFirst = resolve
    })
    mocks.update.mockImplementationOnce(async (change) => {
      await firstPersist
      return change({ enabled: true, channel: 'stable' })
    })
    mocks.updater.checkForUpdates.mockResolvedValue({
      downloadPromise: Promise.resolve(),
      cancellationToken: { cancel: vi.fn() },
    })
    const toDev = updater.setChannel('dev')
    const toStable = updater.setChannel('stable')
    await tick()
    persistFirst()
    await Promise.all([toDev, toStable])
    expect(updater.status().channel).toBe('stable')
    expect(mocks.updater.channel).toBe('latest')
    updater.dispose()
  })
  it('keeps native install-on-quit disabled and only explicitly installs a ready candidate', async () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    expect(mocks.updater.channel).toBe('latest')
    expect(mocks.updater.autoDownload).toBe(true)
    expect(mocks.updater.autoInstallOnAppQuit).toBe(false)
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })
    expect(mocks.updater.autoInstallOnAppQuit).toBe(false)
    expect(updater.status()).toMatchObject({ state: 'ready', availableVersion: '1.1.0' })
    await expect(updater.installOnQuit()).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    updater.dispose()
  })

  it('keeps update operations frozen until the asynchronous native install handoff fails', async () => {
    const installFailed = vi.fn()
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed,
    })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    await expect(updater.installOnQuit()).resolves.toBe(true)
    expect(await updater.install()).toBe(false)
    await updater.check()
    await updater.download()
    await updater.setChannel('dev')

    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
    expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
    expect(mocks.updater.channel).toBe('latest')
    expect(updater.status()).toMatchObject({ channel: 'stable', state: 'ready' })

    // electron-updater forwards the later native Squirrel failure as an error.
    mocks.updater.emit('error', new Error('native staging cancelled'))
    expect(installFailed).toHaveBeenCalledExactlyOnceWith('native staging cancelled')
    updater.dispose()
  })

  it('waits for persisted preferences before checking and migrates unknown preferences to stable', async () => {
    let resolveRead!: (value: { enabled: boolean; channel: 'stable' }) => void
    mocks.read.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve
      }),
    )
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    const check = updater.check()
    await tick()
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
    resolveRead({ enabled: true, channel: 'stable' })
    mocks.updater.checkForUpdates.mockResolvedValue({
      downloadPromise: Promise.resolve(),
      cancellationToken: { cancel: vi.fn() },
    })
    await check
    expect(mocks.updater.channel).toBe('latest')
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledOnce()
    expect(mocks.updater.allowDowngrade).toBe(true)
    updater.dispose()
  })

  it('cancels and drains the previous channel download before checking the selected channel', async () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    let finish!: () => void
    const downloadPromise = new Promise<void>((resolve) => {
      finish = resolve
    })
    const cancel = vi.fn()
    mocks.updater.checkForUpdates.mockResolvedValue({
      downloadPromise,
      cancellationToken: { cancel },
    })
    const priorCheck = updater.check()
    await tick()
    const switching = updater.setChannel('dev')
    await tick()
    expect(cancel).toHaveBeenCalledOnce()
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledOnce()
    finish()
    await priorCheck
    mocks.updater.checkForUpdates.mockResolvedValue({
      downloadPromise: Promise.resolve(),
      cancellationToken: { cancel: vi.fn() },
    })
    await switching
    expect(mocks.updater.channel).toBe('dev')
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(updater.status().channel).toBe('dev')
    updater.dispose()
  })

  it('keeps a ready update until an MDX revocation can be saved, even if the vault is gone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'holi-updater-consent-'))
    const file = join(dir, 'mdx-consent.json')
    const scope = {
      root: join(dir, 'vault'),
      remote: 'octocat/notes',
      accountId: '123',
      origin: 'https://packages.example',
    }
    const consent = createMdxConsentStore(file)
    const reportBlocked = vi.fn(async () => {})
    const teardown = vi.fn(async () => {
      expect(await createMdxConsentStore(file).allows(scope)).toBe(false)
      return true
    })
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: () =>
        withMdxConsentQuit({
          consent,
          pauseAdmission: () => {},
          resumeAdmission: () => {},
          reportBlocked,
          proceed: teardown,
        }),
      installFailed: vi.fn(),
    })
    try {
      await mkdir(scope.root)
      await consent.grant(scope)
      const backup = `${file}.backup`
      await rename(file, backup)
      await mkdir(file)
      await expect(consent.revoke(scope)).rejects.toThrow()
      await rm(scope.root, { recursive: true })

      await tick()
      mocks.updater.emit('update-available', { version: '1.1.0' })
      mocks.updater.emit('update-downloaded', { version: '1.1.0' })
      await expect(updater.install()).resolves.toBe(false)
      expect(reportBlocked).toHaveBeenCalledOnce()
      expect(teardown).not.toHaveBeenCalled()
      expect(updater.status()).toMatchObject({ state: 'ready', availableVersion: '1.1.0' })
      expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()

      await rm(file, { recursive: true })
      await rename(backup, file)
      expect(await consent.allows(scope)).toBe(false)
      await expect(updater.install()).resolves.toBe(true)
      expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    } finally {
      updater.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not install when beforeInstall rejects directly', async () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => {
        throw new Error('preflight failed')
      },
      installFailed: vi.fn(),
    })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    await expect(updater.install()).resolves.toBe(false)
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    updater.dispose()
  })

  it('does not install after shared quit coordination reports unconfirmed cleanup', async () => {
    const coordinator = createQuitCoordinator({
      confirm: async () => true,
      teardown: async () => {
        throw new AggregateError([new Error('plugin cleanup failed')], 'cleanup unconfirmed')
      },
      recover: vi.fn(async () => {}),
    })
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: coordinator.request,
      installFailed: vi.fn(),
    })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    await expect(updater.install()).resolves.toBe(false)
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    updater.dispose()
  })

  it.each(['ordinary quit', 'update restart'] as const)(
    'gives only the first %s caller the terminal handoff',
    async (firstCaller) => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const confirm = vi.fn(async () => {
        await gate
        return true
      })
      const teardown = vi.fn(async () => true)
      const coordinator = createQuitCoordinator({
        confirm,
        teardown,
        recover: vi.fn(async () => {}),
      })
      const updater = createUpdater({
        send: vi.fn(),
        beforeInstall: coordinator.request,
        installFailed: vi.fn(),
      })
      await tick()
      mocks.updater.emit('update-available', { version: '1.1.0' })
      mocks.updater.emit('update-downloaded', { version: '1.1.0' })
      let ordinaryQuit = 0
      const ordinary = () =>
        coordinator.request().then((allowed) => {
          if (allowed) ordinaryQuit++
          return allowed
        })
      let first: Promise<boolean>
      if (firstCaller === 'ordinary quit') first = ordinary()
      else first = updater.install()
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
      const second = firstCaller === 'ordinary quit' ? updater.install() : ordinary()
      release()
      await expect(first).resolves.toBe(true)
      await expect(second).resolves.toBe(false)

      expect(teardown).toHaveBeenCalledOnce()
      expect(ordinaryQuit + Number(mocks.updater.quitAndInstall.mock.calls.length > 0)).toBe(1)
      expect(mocks.updater.quitAndInstall).toHaveBeenCalledTimes(
        firstCaller === 'update restart' ? 1 : 0,
      )
      updater.dispose()
    },
  )

  it('transfers an ordinary quit to a renderer install after draining its held feed operation', async () => {
    let releaseFeed!: () => void
    const feed = new Promise<void>((resolve) => {
      releaseFeed = resolve
    })
    mocks.updater.checkForUpdates.mockResolvedValue({ downloadPromise: feed })
    const coordinator = createQuitCoordinator({
      confirm: async () => true,
      teardown: async () => true,
      recover: vi.fn(async () => {}),
    })
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: coordinator.request,
      installFailed: vi.fn(),
    })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })
    const check = updater.check()
    await tick()
    const rendererInstall = updater.install()
    const quit = coordinator.request().then(async (authorized) => {
      if (authorized) await finishQuit({ installOnQuit: updater.installOnQuit, quit: vi.fn() })
      return authorized
    })
    await tick()
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    releaseFeed()
    await expect(quit).resolves.toBe(true)
    await check
    await expect(rendererInstall).resolves.toBe(false)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    updater.dispose()
  })

  it('drains a replacement download before teardown and blocks checks until install', async () => {
    let finishDownload!: () => void
    const downloadPromise = new Promise<void>((resolve) => {
      finishDownload = resolve
    })
    let resolveCheck!: (result: { downloadPromise: Promise<void> }) => void
    mocks.updater.checkForUpdates.mockReturnValue(
      new Promise((resolve) => {
        resolveCheck = resolve
      }),
    )
    let allowInstall!: (go: boolean) => void
    const beforeInstall = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          allowInstall = resolve
        }),
    )
    const updater = createUpdater({ send: vi.fn(), beforeInstall, installFailed: vi.fn() })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    const check = updater.check()
    await tick()
    const installing = updater.install()
    mocks.updater.emit('update-available', { version: '1.2.0' })
    resolveCheck({ downloadPromise })
    await tick()
    expect(beforeInstall).not.toHaveBeenCalled()
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()

    finishDownload()
    mocks.updater.emit('update-downloaded', { version: '1.2.0' })
    await check
    await tick()
    expect(beforeInstall).toHaveBeenCalledOnce()
    await updater.check()
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledOnce()

    allowInstall(true)
    await expect(installing).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    updater.dispose()
  })

  it('transfers terminal ownership to an authorized quit while renderer preflight is pending', async () => {
    let allowInstall!: (go: boolean) => void
    const beforeInstall = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          allowInstall = resolve
        }),
    )
    const updater = createUpdater({ send: vi.fn(), beforeInstall, installFailed: vi.fn() })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    const installing = updater.install()
    await tick()
    expect(beforeInstall).toHaveBeenCalledOnce()
    await expect(updater.installOnQuit()).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    allowInstall(true)
    await expect(installing).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    updater.dispose()
  })

  // electron-updater's deb install runs pkexec synchronously inside
  // quitAndInstall: a cancelled prompt or a failed dpkg emits `error` there
  // and returns without quitting, after Holi's teardown already ran.
  const failingInstall = () =>
    mocks.updater.quitAndInstall.mockImplementation(() => {
      mocks.updater.emit('error', new Error('pkexec: authorization dismissed'))
    })

  it('reports a restart-to-update whose installer fails, so Holi can still exit', async () => {
    const installFailed = vi.fn()
    const updater = createUpdater({ send: vi.fn(), beforeInstall: async () => true, installFailed })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })
    failingInstall()

    await expect(updater.install()).resolves.toBe(false)

    expect(installFailed).toHaveBeenCalledExactlyOnceWith('pkexec: authorization dismissed')
    updater.dispose()
  })

  it('leaves a failed install-on-quit to finish after its failure notice is acknowledged', async () => {
    let acknowledge!: () => void
    const notice = new Promise<void>((resolve) => {
      acknowledge = resolve
    })
    const quit = vi.fn()
    const installFailed = vi.fn(() => {
      void notice.then(quit)
    })
    const updater = createUpdater({ send: vi.fn(), beforeInstall: async () => true, installFailed })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })
    failingInstall()

    await finishQuit({ installOnQuit: updater.installOnQuit, quit })

    expect(installFailed).toHaveBeenCalledExactlyOnceWith('pkexec: authorization dismissed')
    expect(quit).not.toHaveBeenCalled()
    acknowledge()
    await notice
    await tick()
    expect(quit).toHaveBeenCalledOnce()
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    updater.dispose()
  })

  it('drains every outstanding feed operation and freezes new work during quit handoff', async () => {
    let finishA!: (result: { downloadPromise: Promise<void> }) => void
    let finishB!: (result: { downloadPromise: Promise<void> }) => void
    const feedA = new Promise<{ downloadPromise: Promise<void> }>((resolve) => {
      finishA = resolve
    })
    const feedB = new Promise<{ downloadPromise: Promise<void> }>((resolve) => {
      finishB = resolve
    })
    mocks.updater.checkForUpdates.mockReturnValueOnce(feedA).mockReturnValueOnce(feedB)
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    const checkA = updater.check()
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })
    const checkB = updater.check()
    await tick()
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2)

    const quit = updater.installOnQuit()
    await updater.check()
    await updater.download()
    await updater.setChannel('dev')
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    expect(mocks.updater.channel).toBe('latest')

    finishA({ downloadPromise: Promise.resolve() })
    await checkA
    await tick()
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    finishB({ downloadPromise: Promise.resolve() })
    await checkB
    await expect(quit).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(mocks.updater.channel).toBe('latest')
    updater.dispose()
  })

  it('reports an asynchronous native handoff failure after install-on-quit starts', async () => {
    const installFailed = vi.fn()
    const updater = createUpdater({ send: vi.fn(), beforeInstall: async () => true, installFailed })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    await expect(updater.installOnQuit()).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    expect(installFailed).not.toHaveBeenCalled()

    // macOS reports native staging failures after quitAndInstall returns.
    mocks.updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'))

    expect(installFailed).toHaveBeenCalledExactlyOnceWith('net::ERR_INTERNET_DISCONNECTED')
    updater.dispose()
  })

  it('drains an active check before handing off the latest ready update', async () => {
    let finishCheck!: (result: { downloadPromise: Promise<void> }) => void
    mocks.updater.checkForUpdates.mockReturnValue(
      new Promise((resolve) => {
        finishCheck = resolve
      }),
    )
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    const check = updater.check()
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    const installing = updater.installOnQuit()
    await tick()
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()

    finishCheck({ downloadPromise: Promise.resolve() })
    await check
    await expect(installing).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    updater.dispose()
  })

  it('drains an active explicit download before handing off the ready update', async () => {
    let finishDownload!: () => void
    mocks.updater.downloadUpdate.mockReturnValue(
      new Promise<void>((resolve) => {
        finishDownload = resolve
      }),
    )
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    const download = updater.download()
    await tick()
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })

    const installing = updater.installOnQuit()
    await tick()
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()

    finishDownload()
    await download
    await expect(installing).resolves.toBe(true)
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    updater.dispose()
  })

  it('does not install a ready candidate staged on the previous channel', async () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    mocks.updater.emit('update-downloaded', { version: '1.1.0' })
    mocks.updater.checkForUpdates.mockResolvedValue({
      downloadPromise: Promise.resolve(),
      cancellationToken: { cancel: vi.fn() },
    })
    await updater.setChannel('dev')
    expect(updater.status()).toMatchObject({
      channel: 'dev',
      state: 'checking',
      availableVersion: null,
    })
    await expect(updater.installOnQuit()).resolves.toBe(false)
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    expect(mocks.updater.autoInstallOnAppQuit).toBe(false)
    updater.dispose()
  })

  it('restores channel switching after a failed preference write', async () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    mocks.update.mockRejectedValueOnce(new Error('disk full'))
    await expect(updater.setChannel('dev')).rejects.toThrow('disk full')
    expect(updater.status().channel).toBe('stable')
    mocks.updater.checkForUpdates.mockResolvedValue({
      downloadPromise: Promise.resolve(),
      cancellationToken: { cancel: vi.fn() },
    })
    await updater.check()
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledOnce()
    updater.dispose()
  })

  it('drains an explicit download before changing channel', async () => {
    const updater = createUpdater({
      send: vi.fn(),
      beforeInstall: async () => true,
      installFailed: vi.fn(),
    })
    await tick()
    mocks.updater.emit('update-available', { version: '1.1.0' })
    let finish!: () => void
    mocks.updater.downloadUpdate.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    const downloading = updater.download()
    await tick()
    const switching = updater.setChannel('dev')
    await tick()
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
    finish()
    await downloading
    mocks.updater.checkForUpdates.mockResolvedValue({
      downloadPromise: Promise.resolve(),
      cancellationToken: { cancel: vi.fn() },
    })
    await switching
    expect(updater.status().channel).toBe('dev')
    await expect(updater.installOnQuit()).resolves.toBe(false)
    updater.dispose()
  })
})

describe('updater default channel', () => {
  const originalPlatform = process.platform
  const onPlatform = (platform: NodeJS.Platform) =>
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  const create = () =>
    createUpdater({ send: vi.fn(), beforeInstall: async () => true, installFailed: vi.fn() })

  afterEach(() => {
    onPlatform(originalPlatform)
  })

  it.each([
    ['win32', 'dev', 'dev'],
    ['darwin', 'stable', 'latest'],
    ['linux', 'stable', 'latest'],
  ] as const)(
    'follows the %s default when no channel was chosen',
    async (platform, channel, feed) => {
      onPlatform(platform)
      mocks.read.mockResolvedValue({ enabled: true, channel: null })
      const updater = create()
      await tick()
      expect(updater.status().channel).toBe(channel)
      expect(mocks.updater.channel).toBe(feed)
      updater.dispose()
    },
  )

  it('keeps a chosen channel over the default on every platform', async () => {
    onPlatform('win32')
    mocks.read.mockResolvedValue({ enabled: true, channel: 'stable' })
    const updater = create()
    await tick()
    expect(updater.status().channel).toBe('stable')
    expect(mocks.updater.channel).toBe('latest')
    updater.dispose()
  })

  it('does not store the default when another setting changes', async () => {
    onPlatform('win32')
    mocks.read.mockResolvedValue({ enabled: true, channel: null })
    let stored: unknown = null
    mocks.update.mockImplementation(async (change) => {
      stored = change({ enabled: true, channel: null })
      return stored
    })
    const updater = create()
    await tick()
    await updater.setEnabled(false)
    expect(stored).toEqual({ enabled: false, channel: null })
    updater.dispose()
  })
})
