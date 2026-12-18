import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOwnedPty } from './pi-native-tui-process.mjs'

const posix = { skip: process.platform === 'win32' }
async function fixture(context, command, args, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'holi-660-owned-pty-test-'))
  const handle = await startOwnedPty({
    command,
    args,
    cwd: root,
    env: { PATH: process.env.PATH ?? '', HOME: root, TERM: 'xterm-256color', ...options.env },
    stateDirectory: root,
    timeoutMs: options.timeoutMs ?? 5000,
    terminalSize: options.terminalSize,
    maxOutputBytes: options.maxOutputBytes ?? 262144,
  })
  context.after(async () => {
    try {
      const receipt = await handle.close()
      assert.equal(receipt.drained, true)
      await rm(root, { recursive: true })
    } catch (error) {
      context.diagnostic(`Retained owned PTY state: ${root}`)
      throw error
    }
  })
  return { handle, stateDirectory: root }
}
async function withGroupProbePolicy(root, policy) {
  const pythonPath = join(root, 'python-path')
  await mkdir(pythonPath)
  await writeFile(
    join(pythonPath, 'sitecustomize.py'),
    `import errno, os\n_original = os.killpg\ndef _probe(group, sig):\n    if sig == 0:\n        count = int(os.environ.get('HOLI_PROBE_COUNT', '0'))\n        os.environ['HOLI_PROBE_COUNT'] = str(count + 1)\n        if ${policy === 'persistent' ? 'True' : 'count == 0'}:\n            raise PermissionError(errno.EPERM, 'injected probe denial')\n    return _original(group, sig)\nos.killpg = _probe\n`,
  )
  return { PYTHONPATH: pythonPath }
}
function assertGone(receipt) {
  for (const pid of [receipt.supervisorPid, receipt.anchorPid, receipt.nativePid].filter(Boolean))
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
}

test('native applications observe the requested PTY dimensions', posix, async (t) => {
  const { handle } = await fixture(t, '/bin/sh', ['-c', 'stty size'], {
    terminalSize: { rows: 40, columns: 120 },
  })
  assert.equal((await handle.waitForExit()).code, 0)
  assert.equal(handle.output.toString().trim(), '40 120')
  assertGone(await handle.close())
})

test('resizes the owned PTY and notifies the same native process', posix, async (t) => {
  const { handle } = await fixture(
    t,
    'python3',
    [
      '-c',
      'import fcntl, os, signal, struct, termios; signal.signal(signal.SIGWINCH, lambda *_: os.write(1, ("SIZE:%s:%s\\n" % struct.unpack("HHHH", fcntl.ioctl(0, termios.TIOCGWINSZ, bytes(8)))[:2]) .encode())); os.write(1, ("PID:%s\\n" % os.getpid()).encode()); exec("while True: signal.pause()")',
    ],
    { terminalSize: { rows: 24, columns: 80 } },
  )
  const until = Date.now() + 2000
  while (!handle.output.toString().includes('PID:')) {
    assert.ok(Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const pid = /PID:(\d+)/.exec(handle.output.toString())?.[1]
  assert.ok(Number(pid) > 1)
  assert.deepEqual(await handle.resize(100, 40), { columns: 100, rows: 40 })
  const resizedUntil = Date.now() + 2000
  while (!handle.output.toString().includes('SIZE:40:100')) {
    assert.ok(Date.now() < resizedUntil, handle.output.toString())
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(/PID:(\d+)/.exec(handle.output.toString())?.[1], pid)
  await assert.rejects(handle.resize(0, 40), /size|dimension/i)
  assert.deepEqual(await handle.resize(120, 50), { columns: 120, rows: 50 })
  const secondResizeUntil = Date.now() + 2000
  while (!handle.output.toString().includes('SIZE:50:120')) {
    assert.ok(Date.now() < secondResizeUntil)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(/PID:(\d+)/.exec(handle.output.toString())?.[1], pid)
  assert.equal(handle.output.toString().includes('100;40'), false)
  await handle.close()
})

test(
  'forwards real raw PTY input through a separate acknowledged control channel',
  posix,
  async (t) => {
    const { handle } = await fixture(t, '/bin/sh', [
      '-c',
      'IFS= read -r line; printf "reply:%s\\n" "$line"',
    ])
    assert.deepEqual(await handle.resize(90, 30), { columns: 90, rows: 30 })
    await handle.write('typed\n')
    assert.equal((await handle.waitForExit()).code, 0)
    const receipt = await handle.close()
    assert.match(handle.output.toString(), /reply:typed/)
    assertGone(receipt)
  },
)

test('revoked resize admission preserves the initial native geometry', posix, async (t) => {
  const { handle } = await fixture(t, '/bin/sh', ['-c', 'IFS= read -r line; stty size'], {
    terminalSize: { rows: 24, columns: 80 },
  })
  let admitted = true
  const resizing = handle.resize(100, 40, () => admitted)
  admitted = false
  assert.equal(await resizing, null)
  await handle.write('report\n')
  assert.equal((await handle.waitForExit()).code, 0)
  assert.equal(handle.output.toString().trim(), '24 80')
  assertGone(await handle.close())
})

test('closing while resize waits for readiness settles and drains ownership', posix, async (t) => {
  const { handle } = await fixture(t, '/bin/sh', ['-c', 'IFS= read -r line'])
  const resizing = handle.resize(100, 40)
  const closing = handle.close()
  await assert.rejects(resizing, /closed/)
  assertGone(await closing)
})

test('transient permission denial still verifies group drainage', posix, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'holi-pty-eperm-'))
  const env = await withGroupProbePolicy(root, 'transient')
  const { handle } = await fixture(t, '/bin/sh', ['-c', 'exit 0'], { env })
  t.after(() => rm(root, { recursive: true }))
  await handle.waitForExit()
  const receipt = await handle.close()
  assert.equal(receipt.drained, true)
  assertGone(receipt)
  assert.throws(() => process.kill(-receipt.anchorPid, 0), { code: 'ESRCH' })
})

test('persistent permission denial rejects unverified cleanup', posix, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'holi-pty-eperm-'))
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    TERM: 'xterm-256color',
    ...(await withGroupProbePolicy(root, 'persistent')),
  }
  const handle = await startOwnedPty({
    command: '/bin/sh',
    args: ['-c', 'exit 0'],
    cwd: root,
    env,
    stateDirectory: root,
    timeoutMs: 5000,
  })
  try {
    await handle.waitForExit()
    await assert.rejects(handle.close(), /drain|group|cleanup/i)
    const receipt = JSON.parse(await readFile(join(root, 'owned-pty.json'), 'utf8'))
    assert.equal(receipt.drained, false)
    assert.ok(Number.isSafeInteger(receipt.anchorPid) && receipt.anchorPid > 1)
    assertGone(receipt)
    assert.throws(() => process.kill(-receipt.anchorPid, 0), { code: 'ESRCH' })
    await rm(root, { recursive: true })
  } catch (error) {
    t.diagnostic(`Retained owned PTY state: ${root}`)
    throw error
  }
})

test(
  'deadline is sticky and TERM-resistant native child and descendant are drained',
  posix,
  async (t) => {
    const { handle } = await fixture(
      t,
      '/bin/sh',
      [
        '-c',
        'trap "" TERM; (trap "" TERM; while :; do sleep 1; done) & echo DESCENDANT:$!; while :; do sleep 1; done',
      ],
      { timeoutMs: 1000 },
    )
    await assert.rejects(handle.waitForExit(), /deadline/)
    const descendant = Number(/DESCENDANT:(\d+)/.exec(handle.output.toString())?.[1])
    assert.ok(descendant > 1)
    const receipt = await handle.close()
    assertGone(receipt)
    assert.throws(() => process.kill(descendant, 0), { code: 'ESRCH' })
    await assert.rejects(handle.waitForExit(), /deadline/)
  },
)

test('output overflow remains failure after verified cleanup', posix, async (t) => {
  const { handle } = await fixture(t, '/bin/sh', ['-c', 'while :; do printf 1234567890; done'], {
    maxOutputBytes: 64,
  })
  await assert.rejects(handle.waitForExit(), /exceeded/)
  assertGone(await handle.close())
  await assert.rejects(handle.waitForExit(), /exceeded/)
})

test('native exec failure still reaps the producer and session anchor', posix, async (t) => {
  const { handle } = await fixture(t, '/definitely/not/here', [])
  assert.notEqual((await handle.waitForExit()).code, 0)
  assertGone(await handle.close())
})

test(
  'late input after native exit or close fails without losing ownership cleanup',
  posix,
  async (t) => {
    const { handle } = await fixture(t, '/bin/sh', ['-c', 'exit 0'])
    await handle.waitForExit()
    await assert.rejects(handle.write('late-before-release'), /closed/)
    await assert.rejects(handle.resize(80, 24), /closed/)
    assertGone(await handle.close())
    await assert.rejects(handle.write('late'), /closed/)
    await assert.rejects(handle.resize(80, 24), /closed/)
  },
)

test(
  'supervisor interruption is sticky even during close with a zero-exiting native child',
  posix,
  async (t) => {
    const { handle, stateDirectory } = await fixture(t, '/bin/sh', [
      '-c',
      'trap "exit 0" TERM; echo READY; while :; do sleep 1; done',
    ])
    const until = Date.now() + 2000
    while (!handle.output.toString().includes('READY')) {
      assert.ok(Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const { supervisorPid } = JSON.parse(
      await readFile(join(stateDirectory, 'owned-pty.json'), 'utf8'),
    )
    const closing = handle.close()
    process.kill(supervisorPid, 'SIGTERM')
    const receipt = await closing
    assertGone(receipt)
    assert.match(handle.failure?.message ?? '', /supervisor interrupted/)
    await assert.rejects(handle.waitForExit(), /supervisor interrupted/)
  },
)

test(
  'supervisor spawn failure is a positively absent lifecycle, not an unknown native group',
  posix,
  async (t) => {
    const { handle } = await fixture(t, '/bin/sh', [], { env: { PATH: '/definitely/missing' } })
    await assert.rejects(handle.waitForExit(), /spawn failed/)
    const receipt = await handle.close()
    assert.equal(receipt.started, false)
    assert.equal(receipt.drained, true)
  },
)
