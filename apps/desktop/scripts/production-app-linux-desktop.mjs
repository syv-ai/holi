import assert from 'node:assert/strict'
import { lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { startOwnedLinuxDisplay } from './owned-linux-display.mjs'

export async function startOwnedLinuxDesktop({
  owned,
  signal,
  runtime,
  evidence,
  environment = process.env,
  xresHelper,
}) {
  if (process.platform !== 'linux') throw new Error('Owned desktop requires Linux')
  if (!owned || !runtime || !evidence || !xresHelper)
    throw new TypeError('Owned desktop inputs are required')
  const env = { ...environment, XDG_RUNTIME_DIR: runtime }
  const display = await startOwnedLinuxDisplay({ runtime, owned, signal, environment: env })
  env.DISPLAY = display.name
  env.XAUTHORITY = display.auth
  const execute = async (command, args, localSignal = signal) =>
    owned.run(command, args, {
      env,
      signal: localSignal,
      timeoutMs: 10000,
      failOnOutputLimit: true,
      outputLimit: 65536,
      label: `Linux desktop ${command}${['xdotool', 'xprop'].includes(command) ? ' ' + args[0] : ''}`,
    })
  const pause = async (ms, localSignal) => {
    try {
      await sleep(ms, undefined, { signal: localSignal })
    } catch (error) {
      localSignal.throwIfAborted()
      throw error
    }
  }
  const poll = async (observe, localSignal) => {
    for (;;) {
      localSignal.throwIfAborted()
      const value = await observe()
      if (value) return value
      await pause(50, localSignal)
    }
  }
  const bus = owned.start('dbus-daemon', ['--session', '--nofork', '--print-address=1'], {
    env,
    outputLimit: 4096,
  })
  const address = await poll(
    async () => {
      if (bus.child.exitCode !== null || bus.child.signalCode !== null)
        throw new Error('Private D-Bus exited: ' + bus.stderr.slice(-4096))
      return bus.stdout.split(/\r?\n/u).find((line) => line.startsWith('unix:'))
    },
    AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  )
  env.DBUS_SESSION_BUS_ADDRESS = address
  env.DBUS_SYSTEM_BUS_ADDRESS = address
  const busPid = async (name, localSignal) => {
    const reply = await execute(
      'dbus-send',
      [
        '--session',
        '--print-reply',
        '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.GetConnectionUnixProcessID',
        'string:' + name,
      ],
      localSignal,
    )
    const match = reply.stdout.match(/^\s*uint32 (\d+)\s*$/mu)
    assert(match, 'D-Bus did not return a process identity')
    return Number(match[1])
  }
  const config = join(runtime, 'dunstrc')
  await writeFile(
    config,
    '[global]\nfollow = none\nwidth = 500\nheight = 200\nmonitor = 0\nmouse_left_click = do_action, close_current\nnotification_limit = 1\ntimeout = 0\n',
    { mode: 0o600, flag: 'wx' },
  )
  const windowManager = owned.start('openbox', ['--sm-disable'], { env, outputLimit: 8192 })
  const daemon = owned.start('dunst', ['-config', config], { env, outputLimit: 16384 })
  await poll(
    async () => {
      for (const [name, service] of [
        ['openbox', windowManager],
        ['dunst', daemon],
      ]) {
        if (service.child.exitCode !== null || service.child.signalCode !== null)
          throw new Error(
            `${name} exited (code=${service.child.exitCode ?? 'none'}, signal=${service.child.signalCode ?? 'none'}): stdout=${service.stdout.slice(-4096) || '<empty>'}; stderr=${service.stderr.slice(-4096) || '<empty>'}`,
          )
      }
      const wm = await execute('xprop', ['-root', '_NET_SUPPORTING_WM_CHECK'])
      if (!wm.stdout.includes('window id')) return false
      try {
        return (await busPid('org.freedesktop.Notifications')) === daemon.child.pid
      } catch (error) {
        signal.throwIfAborted()
        return false
      }
    },
    AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  )
  const daemonPidNamespace = (
    await execute('readlink', [`/proc/${daemon.child.pid}/ns/pid`])
  ).stdout.trim()
  assert.equal(daemonPidNamespace, display.pidNamespace, 'Daemon and display PID namespaces differ')
  let monitor
  let monitorReady
  let expectedNotifications = 0
  let recorder
  const recorderAlive = () => {
    assert(
      recorder && recorder.child.exitCode === null && recorder.child.signalCode === null,
      'Desktop recorder exited during native interaction',
    )
    assert(!recorder.truncated, 'Desktop recorder output overflowed')
  }
  const capture = async (filename, localSignal = signal) => {
    assert.match(filename, /^[a-z-]+\.png$/u)
    await execute(
      'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-f',
        'x11grab',
        '-video_size',
        '1280x900',
        '-i',
        display.name,
        '-frames:v',
        '1',
        join(evidence, filename),
      ],
      localSignal,
    )
  }
  const notifications = () => {
    assert(monitor, 'Notification monitor is not running')
    assert.equal(monitor.child.exitCode, null, 'Notification monitor exited')
    assert.equal(monitor.child.signalCode, null, 'Notification monitor was signalled')
    assert(!monitor.truncated, 'Notification monitor overflowed')
    return monitor.stdout
      .split(/(?=method call time=)/u)
      .slice(1)
      .filter((part) => part.includes('member=Notify'))
  }
  const startMonitor = async (localSignal = signal) => {
    if (monitorReady) return monitorReady
    monitorReady = (async () => {
      monitor = owned.start(
        'dbus-monitor',
        [
          "type='method_call',interface='org.freedesktop.Notifications',member='Notify'",
          "type='signal',interface='org.freedesktop.Notifications'",
        ],
        { env, outputLimit: 65536 },
      )
      await poll(
        async () => {
          if (monitor.child.exitCode !== null || monitor.child.signalCode !== null)
            throw new Error('D-Bus monitor exited')
          assert(!monitor.truncated, 'Notification monitor overflowed')
          return monitor.stdout.includes('member=NameAcquired')
        },
        AbortSignal.any([signal, localSignal, AbortSignal.timeout(10000)]),
      )
    })()
    await monitorReady
    notifications()
  }
  const verifyNoNotification = async (publish, localSignal = signal) => {
    assert.equal(typeof publish, 'function')
    const bounded = AbortSignal.any([signal, localSignal])
    bounded.throwIfAborted()
    await startMonitor(bounded)
    const before = notifications().length
    assert.equal(before, expectedNotifications, 'Unexpected native notification before publication')
    const result = await publish()
    bounded.throwIfAborted()
    await pause(300, bounded)
    bounded.throwIfAborted()
    assert.equal(notifications().length, before, 'Suppressed notice raised a native notification')
    return result
  }
  const target = async (localSignal, waitForVisible = false) => {
    assert.equal(daemon.child.exitCode, null, 'Notification daemon exited before targeting')
    assert.equal(
      daemon.child.signalCode,
      null,
      'Notification daemon was signalled before targeting',
    )
    const reply = await execute(
      'xdotool',
      ['search', ...(waitForVisible ? ['--sync'] : []), '--onlyvisible', '--class', '[Dd]unst'],
      localSignal,
    )
    const candidates = reply.stdout.trim().split(/\s+/u).filter(Boolean)
    const windows = []
    for (const candidate of candidates) {
      const properties = await execute('xprop', ['-id', candidate, 'WM_CLASS'], localSignal)
      if (/"[Dd]unst"/u.test(properties.stdout)) windows.push(candidate)
    }
    assert.equal(windows.length, 1, 'Expected one visible Dunst notification window')
    assert.match(windows[0], /^\d+$/u)
    const window = windows[0]
    const properties = await execute(
      'xprop',
      ['-id', window, 'WM_CLASS', '_NET_WM_PID'],
      localSignal,
    )
    assert(/"[Dd]unst"/u.test(properties.stdout), 'Visible notification is not Dunst')
    const identity = await execute(xresHelper, [window], localSignal)
    assert.equal(Number(identity.stdout.trim()), daemon.child.pid, 'XRes owner is not Dunst')
    const pid = properties.stdout.match(/_NET_WM_PID\(CARDINAL\) = (\d+)/u)
    if (pid)
      assert.equal(Number(pid[1]), daemon.child.pid, 'Window PID property disagrees with XRes')
    const dimensions = await execute(
      'xdotool',
      ['getwindowgeometry', '--shell', window],
      localSignal,
    )
    const fields = Object.fromEntries(
      dimensions.stdout
        .trim()
        .split(/\r?\n/u)
        .map((line) => line.split('=')),
    )
    const geometry = Object.fromEntries(
      ['X', 'Y', 'WIDTH', 'HEIGHT'].map((key) => [key, Number(fields[key])]),
    )
    assert(Object.values(geometry).every(Number.isFinite), 'Invalid banner geometry')
    assert(
      geometry.X >= 0 &&
        geometry.Y >= 0 &&
        geometry.WIDTH > 0 &&
        geometry.HEIGHT > 0 &&
        geometry.X + geometry.WIDTH <= 1280 &&
        geometry.Y + geometry.HEIGHT <= 900,
      'Banner outside owned display',
    )
    return { window, geometry }
  }
  return {
    env,
    pidNamespace: display.pidNamespace,
    daemonPidNamespace,
    processes: {
      display: display.pid,
      bus: bus.child.pid,
      windowManager: windowManager.child.pid,
      daemon: daemon.child.pid,
    },
    ready: true,
    capture,
    async close() {
      if (recorder) {
        if (recorder.child.exitCode === null && recorder.child.signalCode === null)
          recorder.child.kill('SIGINT')
        let timer
        try {
          const exit = await Promise.race([
            recorder.exited,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('Desktop recorder did not finalize')), 5000)
            }),
          ])
          assert(
            exit && exit.signal === null && [0, 255].includes(exit.code),
            'Desktop recorder failed',
          )
          const video = join(evidence, 'native-banner.webm')
          const info = await lstat(video)
          assert(
            info.isFile() && info.size > 0 && info.size <= 8000000,
            'Invalid desktop video artifact',
          )
          const probe = JSON.parse(
            (
              await execute('ffprobe', [
                '-v',
                'error',
                '-select_streams',
                'v:0',
                '-show_entries',
                'stream=codec_name,width,height',
                '-of',
                'json',
                video,
              ])
            ).stdout,
          )
          assert.equal(probe.streams?.length, 1, 'Desktop recording has no unique video stream')
          assert.deepEqual(probe.streams[0], { codec_name: 'vp9', width: 1280, height: 900 })
          await execute('ffmpeg', [
            '-nostdin',
            '-v',
            'error',
            '-xerror',
            '-i',
            video,
            '-f',
            'null',
            '-',
          ])
        } finally {
          clearTimeout(timer)
          await owned.stop(recorder, 3000, 2000)
          recorder = undefined
        }
      }
    },
    verifyNoNotification,
    async focusApp(appPid, localSignal = signal) {
      assert(Number.isInteger(appPid) && appPid > 0)
      const bounded = AbortSignal.any([signal, localSignal, AbortSignal.timeout(10000)])
      const found = await execute(
        'xdotool',
        ['search', '--onlyvisible', '--pid', String(appPid)],
        bounded,
      )
      const windows = found.stdout.trim().split(/\s+/u).filter(Boolean)
      assert.equal(windows.length, 1, 'Expected one visible production app window')
      const window = windows[0]
      assert.match(window, /^\d+$/u)
      const verifyOwner = async () =>
        assert.equal(
          Number((await execute(xresHelper, [window], bounded)).stdout.trim()),
          appPid,
          'XRes owner is not production main',
        )
      await verifyOwner()
      await execute('xdotool', ['windowactivate', '--sync', window], bounded)
      assert.equal(
        (await execute('xdotool', ['getactivewindow'], bounded)).stdout.trim(),
        window,
        'Production app did not take native focus',
      )
      await verifyOwner()
      return { window, appPid, nativeForeground: true, ownerMethod: 'XRes 1.2 kernel client PID' }
    },
    async interaction({
      title,
      body,
      publish,
      publishBurst = [],
      appPid,
      onVisible,
      verifyOpened,
      signal: local = signal,
    }) {
      assert.match(title, /^Banner [a-f0-9-]+$/u)
      assert.equal(body, 'Synthetic owned native notification')
      assert(Number.isInteger(appPid) && appPid > 0)
      const bounded = AbortSignal.any([signal, local, AbortSignal.timeout(30000)])
      await startMonitor(bounded)
      recorder = owned.start(
        'ffmpeg',
        [
          '-nostdin',
          '-loglevel',
          'error',
          '-f',
          'x11grab',
          '-framerate',
          '10',
          '-video_size',
          '1280x900',
          '-i',
          display.name,
          '-progress',
          'pipe:1',
          '-stats_period',
          '0.1',
          '-t',
          '45',
          '-c:v',
          'libvpx-vp9',
          '-b:v',
          '800k',
          '-fs',
          '8000000',
          join(evidence, 'native-banner.webm'),
        ],
        { env, outputLimit: 65536 },
      )
      await poll(async () => {
        recorderAlive()
        return [...recorder.stdout.matchAll(/^frame=(\d+)$/gmu)].some(
          (match) => Number(match[1]) > 0,
        )
      }, bounded)
      const neutral = owned.start(
        'xterm',
        ['-T', 'Holi owned neutral desktop', '-e', '/bin/sleep', '60'],
        { env, outputLimit: 4096 },
      )
      try {
        const neutralWindow = await poll(async () => {
          try {
            const found = await execute(
              'xdotool',
              ['search', '--onlyvisible', '--pid', String(neutral.child.pid)],
              bounded,
            )
            const ids = found.stdout.trim().split(/\s+/u).filter(Boolean)
            assert.equal(ids.length, 1)
            return ids[0]
          } catch (error) {
            bounded.throwIfAborted()
            return false
          }
        }, bounded)
        await execute('xdotool', ['windowactivate', '--sync', neutralWindow], bounded)
        const active = await execute('xdotool', ['getactivewindow'], bounded)
        assert.equal(active.stdout.trim(), neutralWindow, 'Owned neutral window did not take focus')
        const notificationBaseline = notifications().length
        assert.equal(
          notificationBaseline,
          expectedNotifications,
          'Unexpected native notification before publication',
        )
        const published = await publish()
        const message = await poll(async () => {
          const matches = notifications().filter(
            (part) =>
              part.includes('string "' + title + '"') && part.includes('string "' + body + '"'),
          )
          assert(matches.length <= 1, 'Ambiguous notification on private bus')
          return matches[0]
        }, bounded)
        const sender = message.match(/sender=(:[\d.]+)/u)?.[1]
        assert(sender, 'Notification sender was not captured')
        assert.equal(
          await busPid(sender, bounded),
          appPid,
          'Notification sender is not production main',
        )
        assert.equal(await busPid('org.freedesktop.Notifications', bounded), daemon.child.pid)
        assert(message.includes('string "default"'), 'Notification has no default click action')
        const verifyCount = () =>
          assert.equal(
            notifications().length,
            notificationBaseline + 1,
            'Unexpected native notification during banner interaction',
          )
        verifyCount()
        expectedNotifications += 1
        const burstResults = []
        for (const publishNotice of publishBurst) {
          bounded.throwIfAborted()
          burstResults.push(await verifyNoNotification(publishNotice, bounded))
          verifyCount()
        }
        recorderAlive()
        const current = await target(bounded, true)
        await capture('banner-visible.png', bounded)
        const receipt = {
          ...current,
          title,
          body,
          published,
          burstResults,
          senderPid: appPid,
          daemonPid: daemon.child.pid,
          windowOwner: { method: 'XRes 1.2 kernel client PID', pid: daemon.child.pid },
          displayPid: display.pid,
          displayPidNamespace: display.pidNamespace,
          daemonPidNamespace,
          screenshot: 'banner-visible.png',
          video: 'native-banner.webm',
          nativePointer: true,
        }
        await writeFile(join(evidence, 'banner-visible.json'), JSON.stringify(receipt, null, 2), {
          flag: 'wx',
        })
        await onVisible?.(receipt)
        bounded.throwIfAborted()
        recorderAlive()
        assert.equal(
          await busPid('org.freedesktop.Notifications', bounded),
          daemon.child.pid,
          'Notification owner changed before click',
        )
        assert.equal(
          await busPid(sender, bounded),
          appPid,
          'Notification sender changed before click',
        )
        assert.equal(daemon.child.exitCode, null, 'Notification daemon exited before click')
        assert.equal(
          daemon.child.signalCode,
          null,
          'Notification daemon was signalled before click',
        )
        assert.deepEqual(
          await target(bounded),
          current,
          'Native banner ownership changed before click',
        )
        bounded.throwIfAborted()
        verifyCount()
        recorderAlive()
        const { X, Y, WIDTH, HEIGHT } = current.geometry
        await execute(
          'xdotool',
          [
            'mousemove',
            '--sync',
            String(X + Math.floor(WIDTH / 2)),
            String(Y + Math.floor(HEIGHT / 2)),
            'click',
            '1',
          ],
          bounded,
        )
        assert.equal(typeof verifyOpened, 'function', 'Foreground verification is required')
        await verifyOpened()
        verifyCount()
        const foregroundWindow = await execute('xdotool', ['getactivewindow'], bounded)
        const activePid = await execute(
          'xdotool',
          ['getwindowpid', foregroundWindow.stdout.trim()],
          bounded,
        )
        assert.equal(
          Number(activePid.stdout.trim()),
          appPid,
          'Production app did not become the native active window',
        )
        assert.equal(neutral.child.exitCode, null, 'Neutral window exited before foreground proof')
        recorderAlive()
        verifyCount()
        return { ...receipt, clicked: true, nativeForeground: true }
      } finally {
        try {
          await writeFile(join(evidence, 'native-notification-bus.log'), monitor.stdout, {
            flag: 'wx',
          })
        } finally {
          await owned.stop(neutral)
        }
      }
    },
  }
}
