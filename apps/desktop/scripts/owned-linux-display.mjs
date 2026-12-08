import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function startOwnedLinuxDisplay({ runtime, owned, signal, environment }) {
  const auth = join(runtime, 'Xauthority')
  const cookie = randomBytes(16).toString('hex')
  await writeFile(auth, '', { mode: 0o600, flag: 'wx' })
  await owned.run('xauth', ['-f', auth, 'add', ':0', 'MIT-MAGIC-COOKIE-1', cookie], {
    env: environment,
    signal,
    label: 'prepare display authentication',
  })
  const server = owned.start(
    'Xvfb',
    ['-displayfd', '1', '-screen', '0', '1280x900x24', '-nolisten', 'tcp', '-auth', auth],
    { env: environment, outputLimit: 4096 },
  )
  let display = ''
  server.child.stdout.on('data', (chunk) => {
    display = (display + chunk.toString()).slice(-128)
  })
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10000)])
  for (;;) {
    bounded.throwIfAborted()
    if (server.child.exitCode !== null || server.child.signalCode !== null)
      throw new Error('owned Xvfb exited before readiness: ' + server.output)
    if (/^\d+\n$/.test(display)) break
    await sleep(25, undefined, { signal: bounded })
  }
  const name = ':' + Number(display.trim())
  await owned.run('xauth', ['-f', auth, 'add', name, 'MIT-MAGIC-COOKIE-1', cookie], {
    env: environment,
    signal,
    label: 'bind display authentication',
  })
  const namespaces = []
  for (const pid of ['self', server.child.pid]) {
    const reply = await owned.run('readlink', [`/proc/${pid}/ns/pid`], {
      env: environment,
      signal,
      timeoutMs: 10000,
      label: 'verify owned display PID namespace',
    })
    const namespace = reply.stdout.trim()
    assert.match(namespace, /^pid:\[\d+\]$/u, 'Display PID namespace was not established')
    namespaces.push(namespace)
  }
  assert.equal(namespaces[0], namespaces[1], 'Display and caller PID namespaces differ')
  return { name, auth, pid: server.child.pid, pidNamespace: namespaces[1] }
}
