import { shownIdentifier, type PluginCheck } from '@holi/shared'
import { UnconfirmedOwnedProgramError } from '../../../main/plugin-api'
import { expandCommand, runCheck } from './setup'

export type CheckResult = { ok: true } | { ok: false; hint: string }

type CheckCompletion =
  | { kind: 'stopped' }
  | {
      kind: 'joined'
      answerSince(fingerprint: string): CheckResult | null
    }

export interface Checks {
  get(root: string, id: string): CheckResult | null
  run(
    root: string,
    id: string,
    check: PluginCheck,
    cwd: string,
    fingerprint?: string,
  ): Promise<CheckCompletion>
  forget(root: string, id: string): Promise<void>
  invalidate(root: string, id: string): Promise<CheckCompletion> | undefined
  stop(): Promise<void>
}

const keyOf = (root: string, id: string) => `${root}\0${id}`

export function createChecks(runner: typeof runCheck = runCheck): Checks {
  const results = new Map<
    string,
    { result: CheckResult; fingerprint: string; generation: number; launch: number }
  >()
  let launches = 0
  const generations = new Map<string, number>()
  const running = new Map<
    string,
    { generation: number; ask: Promise<CheckCompletion>; abort: AbortController }
  >()
  const failures = new Map<string, UnconfirmedOwnedProgramError>()
  const stopping = new AbortController()
  const windows = process.platform === 'win32'
  let stopped: Promise<void> | undefined
  const generationOf = (key: string) => generations.get(key) ?? 0
  const invalidate = (root: string, id: string) => {
    const key = keyOf(root, id)
    results.delete(key)
    generations.set(key, generationOf(key) + 1)
    const failure = failures.get(key)
    if (failure) throw failure
    const pending = running.get(key)
    pending?.abort.abort()
    return pending?.ask
  }
  return {
    get: (root, id) => results.get(keyOf(root, id))?.result ?? null,
    run(root, id, check, cwd, fingerprint = '') {
      const key = keyOf(root, id)
      const failure = failures.get(key)
      if (failure) return Promise.reject(failure)
      if (stopping.signal.aborted) return Promise.resolve({ kind: 'stopped' })
      const generation = generationOf(key)
      const pending = running.get(key)
      if (pending !== undefined && (windows || pending.generation === generation))
        return pending.ask
      const launch = ++launches
      const abort = new AbortController()
      const stop = () => abort.abort()
      stopping.signal.addEventListener('abort', stop, { once: true })
      const ask = (async (): Promise<CheckCompletion> => {
        let ok = false
        try {
          ok = await runner({
            argv: expandCommand(check.run, { vault: root }),
            cwd,
            signal: abort.signal,
          })
        } catch (error) {
          if (error instanceof UnconfirmedOwnedProgramError) {
            const failure = failures.get(key) ?? error
            failures.set(key, failure)
            results.delete(key)
            throw failure
          }
        }
        const result: CheckResult = ok
          ? { ok: true }
          : { ok: false, hint: shownIdentifier(check.hint) }
        if (generationOf(key) === generation)
          results.set(key, { result, fingerprint, generation, launch })
        return {
          kind: 'joined',
          answerSince(currentFingerprint) {
            const answer = results.get(key)
            return !stopping.signal.aborted &&
              answer !== undefined &&
              answer.launch >= launch &&
              answer.generation === generationOf(key) &&
              answer.fingerprint === currentFingerprint
              ? answer.result
              : null
          },
        }
      })().finally(() => {
        stopping.signal.removeEventListener('abort', stop)
        if (running.get(key)?.ask === ask) running.delete(key)
      })
      running.set(key, { generation, ask, abort })
      return ask
    },
    async forget(root, id) {
      const pending = invalidate(root, id)
      if (pending !== undefined) await pending
    },
    invalidate,
    stop() {
      if (stopped) return stopped
      stopping.abort()
      for (const key of running.keys()) generations.set(key, generationOf(key) + 1)
      stopped = Promise.allSettled([...running.values()].map(({ ask }) => ask)).then(() => {
        const failure = failures.values().next().value
        if (failure) throw failure
      })
      void stopped.catch(() => {})
      return stopped
    },
  }
}
