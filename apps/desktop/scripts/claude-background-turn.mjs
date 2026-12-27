import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { createBridgeServer } from '../src/main/bridge/server'
import { createClaudeTuiContext } from '../src/plugins/agent/test/fixtures/claude-tui-context'
import { agentCapabilities } from '../src/plugins/agent/main/host/capabilities'
import {
  hasWorkspaceAndKeyConsent,
  hasClaudeSetupInputs,
} from './production-claude-setup-receipt.mjs'

async function launch(ctx, remote, prompt) {
  const capabilities = agentCapabilities({
    sessions: ctx.sessions,
    own: ctx.ptySessions,
    terminals: ctx.terminals,
    liveRemote: () => remote,
    providers: () => [ctx.provider],
    defaultProvider: async () => 'claude',
  })
  const capability = capabilities['agent.launch']
  const result = await capability.run(
    { remote, root: ctx.vault },
    capability.params({
      provider: 'claude',
      permissions: 'asking',
      name: 'Local background turn',
      prompt,
    }),
  )
  assert(result.ok, result.message)
  assert.match(result.sessionId, /^[0-9a-f]{8}$/)
  return result.sessionId
}

async function completed(ctx, conversation, prompt) {
  const slug = ctx.vault.replace(/[^a-zA-Z0-9]/g, '-')
  const path = join(ctx.target.configDir, 'projects', slug, conversation + '.jsonl')
  const raw = await readFile(path, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return ''
  })
  const messages = raw
    .split('\n')
    .slice(0, -1)
    .map((line) => JSON.parse(line))
    .filter((m) => m.sessionId === conversation && m.cwd === ctx.vault)
  const chain = new Set()
  for (const entry of messages) {
    if (!entry.uuid) continue
    if (entry.type === 'user' && entry.message.content === prompt) chain.add(entry.uuid)
    if (!chain.has(entry.parentUuid)) continue
    if (entry.type === 'attachment') chain.add(entry.uuid)
    if (
      entry.type === 'assistant' &&
      entry.message.content.some((b) => b.type === 'text' && b.text === 'Fixture response.')
    )
      return true
  }
  return false
}

async function measureLifecycle(ctx, job, conversation, report, terminalEvents, terminalData) {
  const observed = (action, details = {}) =>
    report.lifecycle.push({ action, job, ...details, processes: ctx.snapshot() })
  const initial = (await ctx.listing()).find((row) => row.id === job)
  assert(initial?.sessionId === conversation)
  const initialSnapshot = ctx.snapshot()
  const initialWorker = initialSnapshot.workers.find(
    (worker) => worker.pid === initial.pid && worker.present,
  )
  const supervisor = initialSnapshot.supervisors.find((worker) => worker.present)
  const spare = initialSnapshot.spares.find((worker) => worker.present)
  assert(initialWorker && supervisor && spare)
  observed('list', { status: initial.status, pid: initial.pid })

  const stopped = await ctx.sessions.stop(job)
  assert(stopped.ok, stopped.message)
  const stoppedRow = (await ctx.listing()).find((row) => row.id === job)
  assert(stoppedRow, 'Stopped native Claude job disappeared before reopening')
  observed('stop', { status: stoppedRow.status })

  const reopened = await ctx.sessions.respawn(job, () => true)
  assert(reopened.ok, reopened.message)
  const reopenedRow = (await ctx.listing()).find((row) => row.id === job)
  assert(reopenedRow?.sessionId === conversation)
  const reopenedSnapshot = ctx.snapshot()
  const reopenedWorker = reopenedSnapshot.workers.find(
    (worker) => worker.pid === reopenedRow.pid && worker.present,
  )
  assert(reopenedWorker)
  assert(
    reopenedWorker.pid !== initialWorker.pid || reopenedWorker.started !== initialWorker.started,
  )
  assert(
    reopenedSnapshot.supervisors.some(
      (worker) =>
        worker.pid === supervisor.pid && worker.started === supervisor.started && worker.present,
    ),
  )
  assert(reopenedSnapshot.spares.some((worker) => worker.present))
  observed('respawn', { status: reopenedRow.status, pid: reopenedRow.pid })

  const attached = await ctx.sessions.open({ attach: job, cols: 80, rows: 24 }, () => true)
  assert(attached.ok, attached.message)
  assert(ctx.terminals.list().some((terminal) => terminal.id === attached.terminalId))
  await delay(250)
  const attachExit = terminalEvents.find((event) => event.id === attached.terminalId)
  const attachOutput = stripVTControlCharacters(
    terminalData
      .filter((event) => event.id === attached.terminalId)
      .map((event) => event.data)
      .join(''),
  )
  observed('attach', {
    terminalId: attached.terminalId,
    priorSparePid: spare.pid,
    exitCode: attachExit?.code,
    output: attachOutput.slice(-1000),
  })

  const stoppedAgain = await ctx.sessions.stop(job)
  assert(stoppedAgain.ok, stoppedAgain.message)
  const removed = await ctx.cli.rm(ctx.target, job)
  assert(removed.ok, removed.message)
  assert.equal(
    (await ctx.listing()).some((row) => row.id === job),
    false,
  )
  assert(await ctx.sessions.refresh())
  observed('remove', { absent: true })
}

async function exercise({ root, bin, setupConsent, signal, report }, mode, interruption) {
  const prompt = 'Acknowledge this local turn: ' + randomUUID()
  const controller = new AbortController()
  const lifetime = AbortSignal.any([signal, controller.signal])
  const bridge = createBridgeServer()
  const contexts = []
  const terminalEvents = []
  const terminalData = []
  try {
    await bridge.start()
    for (const name of mode === 'success' ? ['alpha', 'beta'] : ['alpha']) {
      signal.throwIfAborted()
      const remote = 'fixture/' + name
      const ctx = await createClaudeTuiContext({
        root,
        bin,
        setupConsent,
        signal: lifetime,
        scopedPrompt: prompt,
        holdFirstResponse: mode !== 'success',
        remote,
        bridge,
        emit: (eventRemote, name, payload) => {
          if (name === 'pty-exit') terminalEvents.push({ remote: eventRemote, ...payload })
          if (name === 'pty-data') terminalData.push({ remote: eventRemote, ...payload })
        },
        onOwned: (owner) => report.owners.push(owner),
      })
      contexts.push(ctx)
      const snapshot = ctx.snapshot()
      assert.equal(snapshot.executableVersion, '2.1.319 (Claude Code)')
      assert.equal(snapshot.supervisors.length, 1)
      assert(snapshot.supervisors[0].present)
      assert(hasWorkspaceAndKeyConsent(snapshot.setupConsent))
      assert(
        hasClaudeSetupInputs(
          snapshot.setupInputs,
          Buffer.from(snapshot.native.find((n) => n.kind === 'setup-consent').rawOutput, 'base64')
            .length,
        ),
      )
      console.log(
        remote,
        'workspace and synthetic key confirmed; direct and descendant network denial verified',
      )
    }
    const [ctx, other] = contexts
    const job = await launch(ctx, 'fixture/alpha', prompt)
    const deadline = Date.now() + 30000
    for (;;) {
      signal.throwIfAborted()
      const row = (await ctx.listing()).find((row) => row.id === job)
      if (row?.pid && row.sessionId && ctx.model.streams.some((s) => s.started)) {
        assert.match(
          row.sessionId,
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        )
        const events = ctx.identities.filter(
          (h) =>
            h.sessionId === row.sessionId &&
            h.job === job &&
            h.pid === row.pid &&
            h.cwd === ctx.vault,
        )
        const ready =
          mode === 'success'
            ? row.status === 'idle' && (await completed(ctx, row.sessionId, prompt))
            : ctx.model.streams.some((s) => s.scoped && s.started && !s.completed && !s.closed)
        if (ready) {
          assert(events.some((h) => h.event === 'SessionStart'))
          assert(events.some((h) => h.event === 'UserPromptSubmit' && h.prompt === prompt))
          const snapshot = ctx.snapshot()
          const worker = snapshot.workers.find((w) => w.pid === row.pid && w.present)
          assert(worker)
          assert(snapshot.supervisors.some((w) => w.present))
          assert(snapshot.spares.length)
          const turn = {
            mode,
            job,
            conversation: row.sessionId,
            pid: row.pid,
            started: worker.started,
            status: row.status,
          }
          report.turns.push(turn)
          console.log('agent.launch', turn)
          if (mode === 'cancel') {
            let leaseChecks = 0
            const terminalCount = ctx.terminals.list().length
            const cancelledAttach = await ctx.sessions.open(
              { attach: job, cols: 80, rows: 24 },
              () => ++leaseChecks < 2,
            )
            assert(!cancelledAttach.ok)
            assert.equal(ctx.terminals.list().length, terminalCount)
            report.lifecycle.push({ action: 'attach-cancel', job, leaseChecks })
            controller.abort(interruption)
            lifetime.throwIfAborted()
          }
          if (mode === 'failure') {
            const missing = 'missing-' + randomUUID()
            const failedAttach = await ctx.sessions.open(
              { attach: missing, cols: 80, rows: 24 },
              () => true,
            )
            assert(failedAttach.ok, failedAttach.message)
            const deadline = Date.now() + 10000
            while (!terminalEvents.some((event) => event.id === failedAttach.terminalId)) {
              assert(Date.now() < deadline, 'Native attach failure was not observed')
              await delay(50, undefined, { signal })
            }
            const exit = terminalEvents.find((event) => event.id === failedAttach.terminalId)
            assert.notEqual(exit.code, 0)
            report.lifecycle.push({ action: 'attach-failure', job: missing, code: exit.code })
            throw interruption
          }
          assert(ctx.model.streams.some((s) => s.scoped && s.completed))
          if (mode === 'success')
            await measureLifecycle(ctx, job, row.sessionId, report, terminalEvents, terminalData)
          assert.deepEqual(await other.listing(), [])
          assert.equal(other.model.streams.length, 0)
          break
        }
      }
      assert(Date.now() < deadline, 'No scoped native turn for ' + mode)
      await delay(250, undefined, { signal })
    }
  } finally {
    const results = await Promise.allSettled(contexts.map((ctx) => ctx.close()))
    await bridge.stop()
    assert.equal(bridge.port(), null)
    for (const result of results) if (result.status === 'rejected') throw result.reason
    for (const ctx of contexts) {
      const snapshot = ctx.snapshot()
      assert(snapshot.removed)
      assert(snapshot.native.every((n) => n.receipt?.drained && !n.failure))
      const daemon = snapshot.native.find((n) => n.kind === 'foreground-supervisor')
      assert.equal(daemon.receipt.nativePid, snapshot.supervisors[0].pid)
      assert(
        [...snapshot.workers, ...snapshot.spares, ...snapshot.supervisors].every((w) => !w.present),
      )
      if (mode !== 'success' && report.turns.at(-1)?.mode === mode) {
        const scoped = snapshot.streams.filter((s) => s.scoped)
        assert(scoped.length > 0 && scoped.every((s) => s.started && s.closed && !s.completed))
      }
    }
  }
}

export async function run(options) {
  options.report.lifecycle = []
  await exercise(options, 'success')
  for (const mode of ['cancel', 'failure']) {
    const interruption = new Error(mode + ' after handoff')
    await assert.rejects(exercise(options, mode, interruption), (error) => error === interruption)
    options.signal.throwIfAborted()
    console.log(mode, 'after handoff: held stream closed, native generations drained')
  }
}
