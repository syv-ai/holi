import { spawn } from 'node:child_process'
import { access, chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptsDir = dirname(fileURLToPath(import.meta.url))

export async function runLinuxProductionWorker({ evidence, signal, timeoutMs }) {
  const runtime = await mkdtemp(join(tmpdir(), 'holi-linux-acceptance-'))
  let primary
  let child
  let display
  try {
    signal?.throwIfAborted()
    const policy = join(runtime, 'linux-policy')
    const compile = spawn(
      'cc',
      [
        '-O2',
        '-Wall',
        '-Wextra',
        '-Werror',
        join(scriptsDir, 'production-app-linux-policy.c'),
        '-o',
        policy,
      ],
      { stdio: 'inherit' },
    )
    await waitProcess(compile, signal)
    await chmod(policy, 0o700)
    display = await startDisplay(runtime, signal)
    child = spawn(
      'unshare',
      [
        '--user',
        '--map-current-user',
        '--net',
        '--pid',
        '--fork',
        '--kill-child=KILL',
        '--keep-caps',
        'sh',
        '-c',
        'ip link set lo up && exec "$@"',
        'holi-worker',
        process.execPath,
        join(scriptsDir, 'run-production-app-acceptance.mjs'),
        '--evidence',
        resolve(evidence),
      ],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          HOLI_LINUX_WORKER: '1',
          HOLI_LINUX_POLICY: policy,
          DISPLAY: display.name,
          XAUTHORITY: display.auth,
        },
      },
    )
    await waitProcess(child, signal, timeoutMs)
  } catch (error) {
    primary = error
  } finally {
    if (child && child.exitCode === null) child.kill('SIGKILL')
    if (display?.server && display.server.exitCode === null) display.server.kill('SIGKILL')
    try {
      await rm(runtime, { recursive: true, force: false })
    } catch (error) {
      primary ??= error
    }
  }
  if (primary) throw primary
}

function waitProcess(child, signal, timeoutMs) {
  return new Promise((resolvePromise, reject) => {
    const timer = timeoutMs ? setTimeout(() => child.kill('SIGKILL'), timeoutMs) : null
    const aborted = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', aborted, { once: true })
    child.once('error', reject)
    child.once('exit', (code, sig) => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', aborted)
      if (signal?.aborted) reject(signal.reason)
      else if (code !== 0) reject(new Error(`Linux worker failed (${sig ?? code})`))
      else resolvePromise()
    })
  })
}

async function startDisplay(runtime, signal) {
  const auth = join(runtime, 'Xauthority')
  const cookie = (await import('node:crypto')).randomBytes(16).toString('hex')
  const displayNumber = 90 + Math.floor(Math.random() * 100)
  const name = `:${displayNumber}`
  await writeFile(auth, '')
  const xauth = spawn('xauth', ['-f', auth, 'add', name, 'MIT-MAGIC-COOKIE-1', cookie], {
    stdio: 'ignore',
  })
  await waitProcess(xauth, signal)
  const server = spawn(
    'Xvfb',
    [name, '-screen', '0', '1280x900x24', '-nolisten', 'tcp', '-auth', auth],
    { stdio: 'ignore' },
  )
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      await access(`/tmp/.X${displayNumber}-lock`)
      return { name, auth, server }
    } catch {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
    }
  }
  server.kill('SIGKILL')
  throw new Error('Xvfb did not start')
}
