import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PassThrough } from 'node:stream'
import { startOwnedLinuxDesktop } from './production-app-linux-desktop.mjs'

test('requires explicit owned Linux desktop resources', async () => {
  await assert.rejects(startOwnedLinuxDesktop({}), /requires Linux|inputs are required/)
})

test(
  'reports bounded window manager exit details',
  { skip: process.platform !== 'linux' },
  async () => {
    const owned = {
      async run(command) {
        return { stdout: command === 'readlink' ? 'pid:[123]\n' : '' }
      },
      start(command) {
        if (command === 'Xvfb') {
          const stdout = new PassThrough()
          setImmediate(() => stdout.write('99\n'))
          return { child: { pid: 90, stdout, exitCode: null, signalCode: null }, output: '' }
        }
        return command === 'dbus-daemon'
          ? {
              child: { exitCode: null, signalCode: null },
              stdout: 'unix:path=/owned\n',
              stderr: '',
            }
          : {
              child: { exitCode: 7, signalCode: null },
              stdout: 'startup output',
              stderr: 'openbox diagnostic',
            }
      },
    }
    const root = await mkdtemp(join(tmpdir(), 'holi-linux-desktop-test-'))
    const runtime = join(root, 'runtime')
    const evidence = join(root, 'evidence')
    await mkdir(runtime)
    await mkdir(evidence)
    try {
      await assert.rejects(
        startOwnedLinuxDesktop({
          owned,
          signal: new AbortController().signal,
          runtime,
          evidence,
          xresHelper: '/helper',
        }),
        /openbox exited \(code=7, signal=none\): stdout=startup output; stderr=openbox diagnostic/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test('reports the owned bus startup failure', { skip: process.platform !== 'linux' }, async () => {
  const owned = {
    async run(command) {
      return { stdout: command === 'readlink' ? 'pid:[123]\n' : '' }
    },
    start(command) {
      if (command === 'Xvfb') {
        const stdout = new PassThrough()
        setImmediate(() => stdout.write('99\n'))
        return { child: { pid: 90, stdout, exitCode: null, signalCode: null }, output: '' }
      }
      return {
        child: { exitCode: 1, signalCode: null },
        stderr: 'native bus startup diagnostic',
      }
    },
  }
  const root = await mkdtemp(join(tmpdir(), 'holi-linux-desktop-test-'))
  const runtime = join(root, 'runtime')
  await mkdir(runtime)
  try {
    await assert.rejects(
      startOwnedLinuxDesktop({
        owned,
        signal: new AbortController().signal,
        runtime,
        evidence: root,
        xresHelper: '/helper',
      }),
      /Private D-Bus exited: native bus startup diagnostic/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

for (const outcome of [
  'wrong-sender',
  'ambiguous-window',
  'foreign-owner',
  'missing-owner',
  'spoofed-property',
  'changed-after-visible',
  'preparation-failure',
  'cancel-visible',
  'recorder-failure',
  'delayed-window',
  'silent-burst',
  'delayed-first-notification',
  'unexpected-burst',
  'monitor-exit-visible',
  'monitor-signal-visible',
  'monitor-overflow-visible',
  'unexpected-visible',
  'suppression-ready',
  'suppression-unexpected',
  'suppression-exit',
  'suppression-signal',
  'suppression-overflow',
  'suppression-root-cancel',
  'suppression-cancel-ready',
  'suppression-cancel-settling',
  'late-foreground-notification',
  'unexpected-after-interaction',
  'focus-app',
  'focus-foreign-owner',
  'focus-ambiguous-app',
  'success',
]) {
  const succeeds = [
    'success',
    'delayed-window',
    'silent-burst',
    'delayed-first-notification',
    'unexpected-after-interaction',
  ].includes(outcome)
  test(
    outcome.startsWith('focus-')
      ? 'native foreground ownership: ' + outcome
      : outcome === 'late-foreground-notification'
        ? 'native banner rejects a late notification during foreground verification'
        : outcome === 'unexpected-after-interaction'
          ? 'post-click repeat refuses a late unrelated native publication'
          : outcome.startsWith('suppression-')
            ? 'notification suppression verifies ' + outcome.slice('suppression-'.length)
            : outcome === 'silent-burst'
              ? 'native banner keeps one publication for a distinct-notice burst'
              : outcome === 'delayed-first-notification'
                ? 'native banner waits for its first publication before checking burst suppression'
                : outcome === 'delayed-window'
                  ? 'native banner interaction waits for the visible notification window before clicking'
                  : outcome === 'success'
                    ? 'native banner interaction clicks the owned visible notification and finalizes evidence'
                    : 'native banner refuses ' + outcome + ' without a pointer click',
    {
      skip: process.platform !== 'linux',
      timeout: 5000,
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'holi-linux-desktop-test-'))
      const runtime = join(root, 'runtime')
      const evidence = join(root, 'evidence')
      await mkdir(runtime)
      await mkdir(evidence)
      const controller = new AbortController()
      const lifetime = new AbortController()
      const records = new Map()
      const stopped = new Set()
      let nextPid = 100
      let clicks = 0
      let activations = 0
      let activeWindow = '77'
      let ownerChanged = false
      let bannerWindowVisible = outcome !== 'delayed-window'
      let bannerMapping
      const title = 'Banner 12345678-1234-1234-1234-123456789abc'
      const body = 'Synthetic owned native notification'
      const reason = new Error('cancel while the banner is visible')
      const owned = {
        start(command) {
          if (command === 'Xvfb') {
            const stdout = new PassThrough()
            setImmediate(() => stdout.write('99\n'))
            const record = {
              child: { pid: 90, stdout, exitCode: null, signalCode: null },
              output: '',
            }
            records.set(command, record)
            return record
          }
          if (command === 'ffmpeg')
            writeFileSync(join(evidence, 'native-banner.webm'), 'video fixture')
          const failed = command === 'ffmpeg' && outcome === 'recorder-failure'
          const record = {
            child: { pid: ++nextPid, exitCode: failed ? 1 : null, signalCode: null, kill() {} },
            exited: Promise.resolve({ code: failed ? 1 : 0, signal: null }),
            stdout:
              command === 'dbus-daemon'
                ? 'unix:path=/owned\n'
                : command === 'dbus-monitor'
                  ? 'signal time=1 member=NameAcquired\n'
                  : command === 'ffmpeg'
                    ? 'frame=1\n'
                    : '',
            truncated: false,
          }
          if (command === 'dbus-monitor' && outcome === 'suppression-cancel-ready') {
            record.stdout = ''
            setImmediate(() => lifetime.abort(reason))
          }
          if (command === 'dbus-monitor' && outcome === 'suppression-ready') {
            record.stdout = ''
            setImmediate(() => {
              record.stdout = 'signal time=1 member=NameAcquired\n'
            })
          }
          records.set(command, record)
          return record
        },
        async run(command, args) {
          if (command === 'xauth') return { stdout: '' }
          if (command === 'readlink') return { stdout: 'pid:[123]\n' }
          if (command === '/helper') {
            if (args[0] === '88')
              return { stdout: (outcome === 'focus-foreign-owner' ? 999 : 200) + '\n' }
            if (outcome === 'missing-owner') throw new Error('XRes client PID unavailable')
            const pid =
              outcome === 'foreign-owner' || (outcome === 'changed-after-visible' && ownerChanged)
                ? 999
                : 103
            return { stdout: pid + '\n' }
          }
          if (command === 'dbus-send')
            return {
              stdout:
                'uint32 ' +
                (args.at(-1) === 'string:org.freedesktop.Notifications'
                  ? 103
                  : outcome === 'wrong-sender'
                    ? 999
                    : 200) +
                '\n',
            }
          if (command === 'xprop' && args[0] === '-root') return { stdout: 'window id # 0x20' }
          if (command === 'xprop' && args.includes('WM_CLASS'))
            return {
              stdout:
                'WM_CLASS(STRING) = "dunst", "Dunst"\n' +
                (outcome === 'spoofed-property'
                  ? '_NET_WM_PID(CARDINAL) = 999\n'
                  : outcome === 'foreign-owner'
                    ? '_NET_WM_PID(CARDINAL) = 103\n'
                    : ''),
            }
          if (command === 'xprop') return { stdout: 'WM_CLASS(STRING) = "dunst", "Dunst"\n' }
          if (command === 'xdotool') {
            if (args[0] === 'search' && args.includes('--class')) {
              if (args.includes('--sync')) await bannerMapping
              if (!bannerWindowVisible) throw new Error('Linux desktop xdotool search exited 1: ')
            }
            if (args[0] === 'search' && args.includes('200'))
              return { stdout: outcome === 'focus-ambiguous-app' ? '88\n89\n' : '88\n' }
            if (args[0] === 'search')
              return {
                stdout: args.includes('106')
                  ? '77\n'
                  : outcome === 'ambiguous-window'
                    ? '44\n45\n'
                    : '44\n',
              }
            if (args[0] === 'getactivewindow') return { stdout: activeWindow + '\n' }
            if (args[0] === 'getwindowpid') {
              if (outcome === 'late-foreground-notification')
                records.get('dbus-monitor').stdout += 'method call time=3 member=Notify\n'
              return { stdout: '200\n' }
            }
            if (args[0] === 'getwindowgeometry')
              return { stdout: 'X=0\nY=0\nWIDTH=500\nHEIGHT=200\n' }
            if (args[0] === 'windowactivate') {
              activations += 1
              activeWindow = args.at(-1)
              return { stdout: '' }
            }
            if (args[0] === 'mousemove') {
              clicks += 1
              return { stdout: '' }
            }
          }
          if (command === 'ffmpeg') return { stdout: '' }
          if (command === 'ffprobe')
            return {
              stdout: JSON.stringify({
                streams: [{ codec_name: 'vp9', width: 1280, height: 900 }],
              }),
            }
          throw new Error('unexpected command ' + command + ' ' + args.join(' '))
        },
        async stop(record) {
          stopped.add(record.child.pid)
          record.child.exitCode = 0
        },
      }
      let desktop
      try {
        desktop = await startOwnedLinuxDesktop({
          owned,
          signal: lifetime.signal,
          runtime,
          evidence,
          xresHelper: '/helper',
        })
        if (outcome.startsWith('focus-')) {
          const operation = desktop.focusApp(200, controller.signal)
          if (outcome === 'focus-app') {
            const focused = await operation
            assert.equal(focused.window, '88')
            assert.equal(focused.appPid, 200)
            assert.equal(focused.nativeForeground, true)
            assert.equal(activeWindow, '88')
          } else {
            await assert.rejects(
              operation,
              /XRes owner is not production main|Expected one visible production app window/,
            )
            assert.equal(activations, 0)
          }
          return
        }
        if (outcome.startsWith('suppression-')) {
          const operation = desktop.verifyNoNotification(async () => {
            const monitor = records.get('dbus-monitor')
            assert(
              monitor.stdout.includes('member=NameAcquired'),
              'Published before monitor readiness',
            )
            if (outcome === 'suppression-unexpected')
              monitor.stdout += 'method call time=2 member=Notify\n'
            if (outcome === 'suppression-exit') monitor.child.exitCode = 1
            if (outcome === 'suppression-signal') monitor.child.signalCode = 'SIGTERM'
            if (outcome === 'suppression-overflow') monitor.truncated = true
            if (outcome === 'suppression-root-cancel') lifetime.abort(reason)
            if (outcome === 'suppression-cancel-settling')
              setImmediate(() => lifetime.abort(reason))
            return 'added to the inbox'
          }, controller.signal)
          if (outcome === 'suppression-ready') assert.equal(await operation, 'added to the inbox')
          else
            await assert.rejects(
              operation,
              [
                'suppression-root-cancel',
                'suppression-cancel-ready',
                'suppression-cancel-settling',
              ].includes(outcome)
                ? (error) => error === reason
                : /Suppressed notice raised|monitor exited|monitor was signalled|monitor overflowed/,
            )
          assert.equal(clicks, 0)
          return
        }
        const operation = desktop.interaction({
          signal: controller.signal,
          title,
          body,
          appPid: 200,
          publish: async () => {
            if (outcome === 'delayed-window')
              bannerMapping = new Promise((resolve) => {
                setImmediate(() => {
                  bannerWindowVisible = true
                  resolve()
                })
              })
            const deliver = () => {
              records.get('dbus-monitor').stdout +=
                'method call time=2 sender=:1.4 interface=org.freedesktop.Notifications; member=Notify\n' +
                ' string "' +
                title +
                '"\n string "' +
                body +
                '"\n string "default"\n'
            }
            if (outcome === 'delayed-first-notification') setImmediate(deliver)
            else deliver()
            return 'notified'
          },
          publishBurst: ['silent-burst', 'delayed-first-notification', 'unexpected-burst'].includes(
            outcome,
          )
            ? [
                async () => {
                  if (outcome === 'unexpected-burst')
                    records.get('dbus-monitor').stdout += 'method call time=3 member=Notify\n'
                  return 'added to the inbox'
                },
              ]
            : [],
          onVisible: () => {
            if (outcome === 'preparation-failure') throw new Error('owned preparation failed')
            if (outcome === 'unexpected-visible')
              records.get('dbus-monitor').stdout += 'method call time=3 member=Notify\n'
            if (outcome === 'monitor-exit-visible') records.get('dbus-monitor').child.exitCode = 1
            if (outcome === 'monitor-signal-visible')
              records.get('dbus-monitor').child.signalCode = 'SIGTERM'
            if (outcome === 'monitor-overflow-visible') records.get('dbus-monitor').truncated = true
            if (outcome === 'changed-after-visible') ownerChanged = true
            if (outcome === 'cancel-visible') controller.abort(reason)
          },
          verifyOpened: async () => {},
        })
        if (succeeds) {
          const interaction = await operation
          assert.equal(interaction.clicked, true)
          assert.equal(interaction.nativeForeground, true)
          assert.equal(interaction.windowOwner.method, 'XRes 1.2 kernel client PID')
          assert.equal(clicks, 1)
          if (outcome === 'unexpected-after-interaction') {
            records.get('dbus-monitor').stdout += 'method call time=3 member=Notify\n'
            await assert.rejects(
              desktop.verifyNoNotification(async () => 'already in the inbox, not repeated'),
              /Unexpected native notification/,
            )
          }
        } else
          await assert.rejects(
            operation,
            outcome === 'wrong-sender'
              ? /Notification sender is not production main/
              : outcome === 'preparation-failure'
                ? /owned preparation failed/
                : outcome === 'ambiguous-window'
                  ? /Expected one visible Dunst notification window/
                  : outcome === 'foreign-owner'
                    ? /XRes owner is not Dunst/
                    : outcome === 'missing-owner'
                      ? /XRes client PID unavailable/
                      : outcome === 'spoofed-property'
                        ? /Window PID property disagrees with XRes/
                        : outcome === 'changed-after-visible'
                          ? /XRes owner is not Dunst/
                          : outcome === 'recorder-failure'
                            ? /Desktop recorder exited during native interaction/
                            : outcome === 'late-foreground-notification'
                              ? /Unexpected native notification/
                              : outcome === 'unexpected-visible'
                                ? /Unexpected native notification/
                                : outcome === 'unexpected-burst'
                                  ? /Suppressed notice raised|Distinct burst notice raised/
                                  : outcome.startsWith('monitor-')
                                    ? /monitor exited|monitor was signalled|monitor overflowed/
                                    : (error) => error === reason,
          )
        if (!succeeds) assert.equal(clicks, outcome === 'late-foreground-notification' ? 1 : 0)
        if (outcome === 'preparation-failure') {
          const visible = JSON.parse(await readFile(join(evidence, 'banner-visible.json'), 'utf8'))
          assert.equal(visible.title, title)
          assert.equal(visible.nativePointer, true)
        }
        if (records.has('xterm'))
          assert(
            stopped.has(records.get('xterm').child.pid),
            'Owned neutral window was not drained',
          )
        if (succeeds)
          assert(
            stopped.has(records.get('xterm').child.pid),
            'Owned neutral window was not drained',
          )
        if (outcome === 'cancel-visible') {
          const visible = JSON.parse(await readFile(join(evidence, 'banner-visible.json'), 'utf8'))
          assert.equal(visible.title, title)
          assert.equal(visible.senderPid, 200)
          assert.equal(visible.daemonPid, 103)
        }
      } finally {
        if (outcome === 'recorder-failure')
          await assert.rejects(desktop.close(), /Desktop recorder failed/)
        else await desktop?.close()
        await rm(root, { recursive: true, force: true })
      }
    },
  )
}
