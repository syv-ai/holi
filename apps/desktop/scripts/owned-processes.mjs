import { spawn as nodeSpawn, spawnSync } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

const pollIntervalMs = 20

export function createOwnedProcesses({ spawn = nodeSpawn, signal, onChange = () => {} } = {}) {
  const children = new Set()

  function start(
    command,
    args,
    {
      env = process.env,
      cwd = process.cwd(),
      input,
      outputLimit = 2_000_000,
      failOnOutputLimit = false,
    } = {},
  ) {
    if (signal?.aborted) throw new Error(`${command} aborted before spawn`)
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let output = ''
    let truncated = false
    const streams = { stdout: '', stderr: '' }
    for (const name of Object.keys(streams)) {
      const decoder = new StringDecoder()
      const capture = (text) => {
        streams[name] += text
        if (streams[name].length > outputLimit)
          streams[name] = streams[name].slice(streams[name].length - outputLimit)
        output += text
        if (output.length > outputLimit) {
          output = output.slice(output.length - outputLimit)
          truncated = true
        }
      }
      child[name].on('data', (chunk) =>
        capture(typeof chunk === 'string' ? chunk : decoder.write(chunk)),
      )
      child[name].on('end', () => capture(decoder.end()))
    }
    const exited = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.stdin.on('error', (error) => {
        output = (output + `\nstdin error: ${error.message}`).slice(-2_000_000)
        reject(error)
      })
      child.once('close', (code, exitSignal) => resolve({ code, signal: exitSignal }))
    })
    exited.catch(() => {})
    child.stdin.end(input)
    const record = {
      child,
      exited,
      get output() {
        return output
      },
      get truncated() {
        return truncated
      },
      get stdout() {
        return streams.stdout
      },
      get stderr() {
        return streams.stderr
      },
      failOnOutputLimit,
    }
    children.add(record)
    onChange([...children].map((owned) => owned.child.pid).filter(Boolean))
    return record
  }

  function groupExists(record) {
    const pid = record.child.pid
    if (!pid) return false
    try {
      process.kill(process.platform === 'win32' ? pid : -pid, 0)
      return true
    } catch (error) {
      if (error?.code === 'EPERM') return true
      if (error?.code === 'ESRCH') return false
      throw error
    }
  }

  function signalGroup(record, name) {
    const pid = record.child.pid
    if (!pid) return
    try {
      if (process.platform === 'win32') {
        // Stop the tree while its leader still exists: killing the PID first
        // loses taskkill's ability to find descendants (and can strand pipes).
        if (record.child.exitCode !== null || record.child.signalCode !== null) return
        const result = spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], {
          stdio: 'pipe',
          windowsHide: true,
          timeout: 10_000,
        })
        if (result.error) throw result.error
        if (result.status !== 0)
          throw new Error(`taskkill failed for owned tree ${pid}: ${result.stderr}`)
      } else process.kill(-pid, name)
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error
    }
  }

  async function waitForPipesClosed(record, timeoutMs) {
    const streams = [record.child.stdout, record.child.stderr, record.child.stdin].filter(
      (stream) => stream && ('closed' in stream || 'destroyed' in stream),
    )
    const deadline = Date.now() + timeoutMs
    while (streams.some((stream) => !stream.destroyed && !stream.closed)) {
      if (Date.now() >= deadline) return false
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    }
    return true
  }

  async function waitForGroupGone(record, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (groupExists(record)) {
      if (Date.now() >= deadline) return false
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    }
    return true
  }

  async function stop(record, grace = 1000, killGrace = 2000, drainGrace = 2000) {
    if (!record || !children.has(record)) return
    signalGroup(record, 'SIGTERM')
    if (!(await waitForGroupGone(record, grace))) {
      signalGroup(record, 'SIGKILL')
      if (!(await waitForGroupGone(record, killGrace)))
        throw new Error(`process group ${record.child.pid} did not exit after SIGKILL`)
    }
    let timer
    const exited = await Promise.race([
      record.exited.catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), drainGrace)
      }),
    ]).finally(() => clearTimeout(timer))
    if (exited === null) throw new Error(`process ${record.child.pid} did not exit`)
    const drained = await waitForPipesClosed(record, drainGrace)
    if (!drained) throw new Error(`process pipes for ${record.child.pid} did not close`)
    children.delete(record)
    onChange([...children].map((owned) => owned.child.pid).filter(Boolean))
  }

  async function stopAll(grace = 1000, killGrace = 2000) {
    const results = await Promise.allSettled(
      [...children].map((record) => stop(record, grace, killGrace)),
    )
    const errors = results
      .filter((result) => result.status === 'rejected')
      .map((result) =>
        result.reason instanceof Error ? result.reason.message : String(result.reason),
      )
    if (errors.length) throw new Error(`process cleanup failed: ${errors.join('; ')}`)
  }

  async function run(
    command,
    args,
    {
      env,
      cwd,
      input,
      signal: runSignal,
      timeoutMs = 20000,
      label = command,
      outputLimit,
      failOnOutputLimit,
      stopGraceMs = 1000,
      killGraceMs = 2000,
    } = {},
  ) {
    if (runSignal?.aborted) throw new Error(`${label} aborted before spawn`)
    const record = start(command, args, { env, cwd, input, outputLimit, failOnOutputLimit })
    let timer
    const listeners = []
    try {
      const races = [record.exited]
      for (const abortSignal of [signal, runSignal].filter(Boolean)) {
        races.push(
          new Promise((_, reject) => {
            const abort = () => reject(new Error(`${label} aborted`))
            if (abortSignal.aborted) abort()
            else {
              listeners.push([abortSignal, abort])
              abortSignal.addEventListener('abort', abort, { once: true })
            }
          }),
        )
      }
      races.push(
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
            timeoutMs,
          )
        }),
      )
      const exit = await Promise.race(races)
      if (exit.code !== 0)
        throw Object.assign(
          new Error(`${label} exited ${exit.code ?? exit.signal}: ${record.output}`),
          { exitCode: exit.code },
        )
      await stop(record, stopGraceMs, killGraceMs)
      if (record.failOnOutputLimit && record.truncated)
        throw new Error(`${label} output exceeded ${record.output.length} characters`)
      return {
        ...exit,
        stdout: record.stdout,
        stderr: record.stderr,
        output: record.output,
        truncated: record.truncated,
      }
    } catch (error) {
      await stop(record, stopGraceMs, killGraceMs)
      if (error instanceof Error && record.output && !error.message.includes(record.output))
        error.message += `\n${record.output}`
      throw error
    } finally {
      clearTimeout(timer)
      for (const [abortSignal, listener] of listeners)
        abortSignal.removeEventListener('abort', listener)
    }
  }

  return {
    start,
    stop,
    stopAll,
    run,
    get size() {
      return children.size
    },
    get remainingPids() {
      return [...children].map((record) => record.child.pid).filter(Boolean)
    },
  }
}
