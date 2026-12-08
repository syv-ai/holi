import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startOwnedLinuxDesktop } from './production-app-linux-desktop.mjs'

test('requires explicit owned Linux desktop resources', async () => {
  await assert.rejects(startOwnedLinuxDesktop({}), /requires Linux|inputs are required/)
})

test(
  'reports bounded window manager exit details',
  { skip: process.platform !== 'linux' },
  async () => {
    const owned = {
      start(command) {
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
          display: ':owned',
          auth: join(root, 'auth'),
          runtime,
          evidence,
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
    start() {
      return {
        child: { exitCode: 1, signalCode: null },
        stderr: 'native bus startup diagnostic',
      }
    },
  }
  await assert.rejects(
    startOwnedLinuxDesktop({
      owned,
      signal: new AbortController().signal,
      display: ':owned',
      auth: '/owned/auth',
      runtime: '/owned/runtime',
      evidence: '/owned/evidence',
    }),
    /Private D-Bus exited: native bus startup diagnostic/,
  )
})

for (const outcome of ['wrong-sender', 'ambiguous-window', 'cancel-visible', 'recorder-failure']) {
  test(
    'native banner refuses ' + outcome + ' without a pointer click',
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
      const records = new Map()
      const stopped = new Set()
      let nextPid = 100
      let clicks = 0
      const title = 'Banner 12345678-1234-1234-1234-123456789abc'
      const body = 'Synthetic owned Codex notification'
      const reason = new Error('cancel while the banner is visible')
      const owned = {
        start(command) {
          if (command === 'ffmpeg')
            writeFileSync(join(evidence, 'codex-banner.webm'), 'video fixture')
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
          records.set(command, record)
          return record
        },
        async run(command, args) {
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
          if (command === 'xprop')
            return { stdout: 'WM_CLASS(STRING) = "dunst", "Dunst"\n_NET_WM_PID(CARDINAL) = 103\n' }
          if (command === 'xdotool') {
            if (args[0] === 'search')
              return {
                stdout:
                  args.at(-1) === '106'
                    ? '77\n'
                    : outcome === 'ambiguous-window'
                      ? '44\n45\n'
                      : '44\n',
              }
            if (args[0] === 'getactivewindow') return { stdout: '77\n' }
            if (args[0] === 'getwindowgeometry')
              return { stdout: 'X=0\nY=0\nWIDTH=500\nHEIGHT=200\n' }
            if (args[0] === 'windowactivate') return { stdout: '' }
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
          signal: new AbortController().signal,
          display: ':99',
          auth: join(root, 'auth'),
          runtime,
          evidence,
        })
        const operation = desktop.interaction({
          signal: controller.signal,
          title,
          body,
          appPid: 200,
          publish: async () => {
            records.get('dbus-monitor').stdout +=
              'method call time=2 sender=:1.4 interface=org.freedesktop.Notifications; member=Notify\n' +
              ' string "' +
              title +
              '"\n string "' +
              body +
              '"\n string "default"\n'
            return 'notified'
          },
          onVisible: () => {
            controller.abort(reason)
          },
        })
        await assert.rejects(
          operation,
          outcome === 'wrong-sender'
            ? /Notification sender is not production main/
            : outcome === 'ambiguous-window'
              ? /Expected one visible owned notification window/
              : outcome === 'recorder-failure'
                ? /Desktop recorder exited during native interaction/
                : (error) => error === reason,
        )
        assert.equal(clicks, 0)
        if (records.has('xterm'))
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
