import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { parseQrTranscript } from './qr'
import { clearCompletionCache, inspectProfile, protonEnvironment, verifyCliVersion } from './cli'

const cancelled = 'Proton sign-in was cancelled.'
const expired = 'Proton sign-in expired. Start again.'
const incomplete = 'Proton sign-in did not complete. Start again.'
const expiry = 9 * 60_000

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((fulfill, fail) => {
    resolve = fulfill
    reject = fail
  })
  return { promise, resolve, reject }
}

function launch(file: string, profile: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const env = protonEnvironment()
  const child = spawn(
    file,
    ['--no-log', '--no-color', '--profile', profile, 'account', 'login', '--qr'],
    { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  )
  const qr = deferred<string>()
  const approval = deferred<void>()
  void approval.promise.catch(() => undefined)
  const decoder = new StringDecoder('utf8')
  let stderr = ''
  let size = 0
  let ready = false
  let done = false
  const startup = setTimeout(() => fail('Proton did not show a sign-in code. Try again.'), 20_000)
  const abort = () => fail(cancelled)
  function settle() {
    if (done) return false
    done = true
    clearTimeout(startup)
    signal.removeEventListener('abort', abort)
    return true
  }
  function fail(message: string) {
    if (!settle()) return
    child.kill('SIGTERM')
    const killer = setTimeout(() => child.kill('SIGKILL'), 250)
    killer.unref()
    child.once('close', () => clearTimeout(killer))
    const error = new Error(message)
    qr.reject(error)
    approval.reject(error)
  }
  signal.addEventListener('abort', abort, { once: true })
  child.stderr.on('data', (chunk: Buffer) => {
    if (ready || done) return
    size += chunk.length
    if (size > 65_536) return fail('Proton returned an invalid sign-in screen.')
    stderr += decoder.write(chunk)
    const parsed = parseQrTranscript(stderr)
    if (!parsed) return
    ready = true
    clearTimeout(startup)
    stderr = ''
    qr.resolve(parsed[0]!)
  })
  child.once('error', () => fail('Could not start proton-cli. Try again.'))
  child.once('close', async (code) => {
    await clearCompletionCache(profile, env)
    if (code !== 0 || !ready) return fail(incomplete)
    if (settle()) approval.resolve()
  })
  return { qr: qr.promise, approval: approval.promise }
}

type Attempt = {
  id: string
  profile: string
  controller: AbortController
  approval?: Promise<void>
  finishing: boolean
  dispose: () => void
}

export function createQrLogin(activation: AbortSignal) {
  let current: Attempt | null = null

  const cancel = (id: string) => {
    if (current?.id !== id) return
    current.dispose()
  }

  return {
    async begin(id: string) {
      if (activation.aborted) throw new Error(cancelled)
      if (current) throw new Error('Proton sign-in is already in progress.')
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, activation])
      const profile = 'holi-' + randomUUID().replaceAll('-', '').slice(0, 24)
      const dispose = () => {
        if (current?.controller === controller) current = null
        clearTimeout(timer)
        activation.removeEventListener('abort', dispose)
        controller.abort()
      }
      const timer = setTimeout(dispose, expiry)
      timer.unref()
      const attempt: Attempt = { id, profile, controller, finishing: false, dispose }
      current = attempt
      activation.addEventListener('abort', dispose, { once: true })
      try {
        const file = await verifyCliVersion(signal)
        const login = launch(file, profile, signal)
        attempt.approval = login.approval
        const qr = await login.qr
        if (signal.aborted) throw new Error(cancelled)
        return { attempt: id, qr }
      } catch (error) {
        dispose()
        if (error instanceof Error && error.name === 'AbortError') throw new Error(cancelled)
        throw error
      }
    },
    cancel,
    async finish<T>(
      id: string,
      commit: (
        account: Awaited<ReturnType<typeof inspectProfile>>,
        signal: AbortSignal,
      ) => Promise<T>,
    ) {
      const attempt = current
      if (!attempt || attempt.id !== id || !attempt.approval || attempt.finishing)
        throw new Error(expired)
      attempt.finishing = true
      const signal = attempt.controller.signal
      try {
        await attempt.approval
        if (signal.aborted) throw new Error(cancelled)
        const account = await inspectProfile(attempt.profile, signal)
        if (signal.aborted) throw new Error(cancelled)
        return await commit(account, signal)
      } catch (error) {
        if (signal.aborted) throw new Error(cancelled)
        throw error
      } finally {
        attempt.dispose()
      }
    },
  }
}
