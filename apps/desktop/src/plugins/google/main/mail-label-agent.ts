import { setTimeout as delay } from 'node:timers/promises'
import type { AgentProviderId } from '@holi/shared'
import type { PluginCtx } from '../../../main/plugin-api'

type RunState = 'running' | 'cleanup-unconfirmed'
const runs = new WeakMap<PluginCtx, RunState>()

export class MailLabelAgentCleanupError extends Error {
  readonly cleanupUnconfirmed = true
}

async function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([work, stopped])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The agent returned an invalid response.')
  }
  return value as Record<string, unknown>
}

export async function runMailLabelAgent({
  ctx,
  provider,
  prompt,
  signal,
}: {
  ctx: PluginCtx
  provider: AgentProviderId
  prompt: string
  signal: AbortSignal
}): Promise<string> {
  signal.throwIfAborted()
  if (!['claude', 'pi', 'codex'].includes(provider)) {
    throw new Error('This provider cannot classify mail.')
  }
  if (runs.get(ctx) === 'cleanup-unconfirmed') {
    throw new MailLabelAgentCleanupError('The previous mail agent could not be stopped safely.')
  }
  if (runs.has(ctx)) throw new Error('A mail agent is already running.')
  runs.set(ctx, 'running')
  const deadline = Date.now() + 120_000
  const timeout = new AbortController()
  const timer = setTimeout(
    () => timeout.abort(new Error('Mail classification timed out.')),
    115_000,
  )
  timer.unref?.()
  const workSignal = AbortSignal.any([signal, timeout.signal])
  let session: string | undefined
  let uncertain = false
  let launching = false
  const stop = async (id: string): Promise<void> => {
    const pending = ctx.call('agent.stop', { id })
    void pending.catch(() => {})
    const budget = Math.min(5_000, deadline - Date.now())
    if (budget <= 0) throw new Error('Mail agent cleanup timed out.')
    const result = record(await until(pending, AbortSignal.timeout(budget)))
    if (result.ok !== true) throw new Error('The mail agent did not confirm it stopped.')
  }
  async function execute(): Promise<string> {
    workSignal.throwIfAborted()
    launching = true
    const pending = ctx.call(provider === 'pi' ? 'agent.launch' : 'agent.job', {
      provider,
      name: 'Mail labels',
      prompt,
      ...(provider === 'pi'
        ? { tools: 'none' }
        : { scope: { read: [], write: [] }, ...(provider === 'claude' ? { tools: 'none' } : {}) }),
    })
    let started: Record<string, unknown>
    try {
      started = record(await until(pending, workSignal))
    } catch (error) {
      uncertain = true
      void pending
        .then(async (value) => {
          const late = record(value)
          if (late.ok === true && typeof late.sessionId === 'string') await stop(late.sessionId)
        })
        .catch(() => {})
      throw error
    }
    launching = false
    if (started.ok !== true || typeof started.sessionId !== 'string') {
      uncertain = started.cleanupUnconfirmed === true
      throw new Error('The mail agent did not start.')
    }
    session = started.sessionId
    while (true) {
      workSignal.throwIfAborted()
      const status = record(await until(ctx.call('agent.runStatus', { id: session }), workSignal))
      if (status.kind === 'gone') throw new Error('The mail agent disappeared before completing.')
      if (status.kind === 'unknown') {
        await delay(100, undefined, { signal: workSignal })
        continue
      }
      if (status.kind !== 'live') {
        await delay(100, undefined, { signal: workSignal })
        continue
      }
      const row = record(status.session)
      if (row.id !== session || row.provider !== provider) {
        await delay(100, undefined, { signal: workSignal })
        continue
      }
      if (row.outcome === 'failed' || row.outcome === 'aborted' || row.state === 'needs-you') {
        throw new Error('The mail agent did not complete successfully.')
      }
      if (row.state === 'idle' && row.outcome === 'completed') {
        const reply = record(await until(ctx.call('agent.reply', { session }), workSignal))
        if (typeof reply.output === 'string') {
          if (reply.output.trim() === '' || Buffer.byteLength(reply.output, 'utf8') > 64 * 1024) {
            throw new Error('The mail agent response is empty or too large.')
          }
          return reply.output
        }
      }
      await delay(100, undefined, { signal: workSignal })
    }
  }
  const result = await execute().then(
    (output) => ({ output }),
    (error: unknown) => ({ error }),
  )
  clearTimeout(timer)
  if (session !== undefined) {
    try {
      await stop(session)
    } catch {
      uncertain = true
    }
  }
  if (uncertain || launching) {
    runs.set(ctx, 'cleanup-unconfirmed')
    throw new MailLabelAgentCleanupError(
      'Mail agent cleanup is unconfirmed; automatic runs are paused.',
    )
  }
  runs.delete(ctx)
  if ('error' in result) throw result.error
  return result.output
}
