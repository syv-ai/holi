import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { scopedLauncher } from './production-app-job-scenario.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMdxSmokeUi } from './mdx-native-smoke-ui.mjs'

const waitMs = 30_000
const maxImageBytes = 4 * 1024 * 1024

function pointerTarget(query, point) {
  const matches = [...document.querySelectorAll(query.selector)].filter((element) => {
    if (!element.checkVisibility({ visibilityProperty: true }) || element.matches(':disabled'))
      return false
    if (query.text && !element.innerText.split('\n').some((line) => line.trim() === query.text))
      return false
    return true
  })
  if (matches.length !== 1) return null
  const [target] = matches
  const rect = target.getBoundingClientRect()
  const { x, y } = point ?? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  return target.contains(document.elementFromPoint(x, y)) ? { x, y } : null
}

async function waitUntil(ui, label, observe) {
  const deadline = performance.now() + waitMs
  for (;;) {
    const value = await ui.untilDeadline(observe, deadline, label)
    if (value) return value
    await ui.untilDeadline(() => ui.delay(100, deadline), deadline, label)
  }
}

export async function runProductionClaudeBackgroundScenario(options) {
  const {
    page,
    inspector,
    profile,
    native,
    bridgePort,
    policyExecutable,
    evidence,
    signal,
    run,
    result,
    desktop,
    completion,
    bannerTarget = 'live',
    onBannerVisible,
  } = options
  assert(['live', 'stopped-claude', 'removed-claude'].includes(bannerTarget))
  assert(page && inspector && profile && native && desktop && result && run)
  assert.equal(native.provider, 'claude')
  assert(native.config && native.executable && native.fixtureEnv)
  assert(completion?.provider === 'claude' && completion?.hold === true)
  assert(typeof completion.turns?.[0]?.prompt === 'string' && completion.turns[0].prompt.length > 0)
  const alpha = profile.vaults.find(({ remote }) => remote.endsWith('/alpha'))
  const beta = profile.vaults.find(({ remote }) => remote.endsWith('/beta'))
  assert(alpha && beta)
  const ui = createMdxSmokeUi(signal)
  const evaluate = (expression) => page.evaluate(expression)
  const cap = async (verb, params, remote = alpha.remote) => {
    const response = await evaluate(
      `window.holi.trpc(${JSON.stringify({
        path: 'cap.run',
        type: 'mutation',
        input: {
          remote,
          name: `agent.${verb}`,
          paramsJson: params === undefined ? undefined : JSON.stringify(params),
        },
      })})`,
    )
    if (!response?.ok) throw new Error(`agent.${verb}: ${response?.message ?? 'no reply'}`)
    return response.data
  }
  const wait = (label, observe) => waitUntil(ui, label, observe)
  const click = async (label, selector, text) => {
    const deadline = performance.now() + waitMs
    const query = { selector, ...(text ? { text } : {}) }
    const probe = (point = null) =>
      evaluate(`(${pointerTarget})(${JSON.stringify(query)},${JSON.stringify(point)})`)
    for (;;) {
      const point = await ui.waitFor(() => probe(), label, { deadline })
      try {
        await ui.clickPointerAt(page, point, probe, deadline)
        return
      } catch (error) {
        if (error.code !== 'NATIVE_TARGET_MOVED') throw error
      }
    }
  }
  const processes = () => native.processBinding.background()
  const bindProcesses = processes
  const sessions = () => cap('sessions')
  const nativeListing = async () => {
    const listed = await run(
      policyExecutable,
      [String(native.port), native.executable, 'agents', '--json', '--all'],
      {
        cwd: alpha.clone,
        env: { ...profile.env, ...native.fixtureEnv, CLAUDE_CONFIG_DIR: native.config },
        signal,
        timeoutMs: 10_000,
        label: 'native Claude supervisor listing',
      },
    )
    if (listed.status !== 0) throw new Error('Claude supervisor listing failed')
    let rows
    try {
      rows = JSON.parse(listed.stdout)
    } catch (error) {
      throw new Error('Claude supervisor listing returned invalid JSON', { cause: error })
    }
    if (!Array.isArray(rows)) throw new Error('Claude supervisor listing was not an array')
    return rows
  }
  let frameBytes = 0
  let sessionId
  const jobWorkerPids = new Set()
  let primaryError
  const startedAt = performance.now()
  Object.assign(result, {
    provider: 'claude',
    source: native.provenance,
    remote: alpha.remote,
    capture: { frames: [], video: null },
    cleanup: { confirmed: false, stoppedJobs: [], nativeDrained: false },
  })
  const capture = async (stage) => {
    await ui.settledPaint(page)
    const { data } = await ui.untilDeadline(
      () => page.call('Page.captureScreenshot', { format: 'png', fromSurface: true }),
      performance.now() + waitMs,
      stage,
    )
    assert(typeof data === 'string' && data.length <= 4 * Math.ceil(maxImageBytes / 3))
    const image = Buffer.from(data, 'base64')
    assert(image.length > 24 && image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
    assert(image.length <= maxImageBytes && frameBytes + image.length <= 24 * 1024 * 1024)
    frameBytes += image.length
    const filename = `claude-background-${stage}.png`
    await writeFile(join(evidence, filename), image, { flag: 'wx' })
    const timestamp = (performance.now() - startedAt) / 1000
    result.capture.frames.push({ stage, filename, timestamp })
  }
  try {
    signal.throwIfAborted()
    await page.call('Page.enable')
    const app = await inspector.evaluate(
      `({pid:process.pid,userData:require('electron').app.getPath('userData')})`,
    )
    assert.equal(app.userData, profile.profile)
    result.application = app
    const providers = await wait('Claude provider registration', async () => {
      try {
        return await cap('providers')
      } catch (error) {
        if (error.message.includes('no such method: agent.providers')) return false
        throw error
      }
    })
    for (const { remote } of [alpha, beta]) {
      const update = await evaluate(
        `window.holi.trpc(${JSON.stringify({ path: 'settings.write', type: 'mutation', input: { remote, committedJson: JSON.stringify({ agentInbox: true }) } })})`,
      )
      assert(update.ok && update.data.warnings.length === 0)
    }
    assert(providers.some(({ id, installed }) => id === 'claude' && installed))
    assert.deepEqual(await processes(), [])
    await wait('alpha selected in production app', () =>
      evaluate(
        `document.hasFocus() && [...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim()==="alpha")`,
      ),
    )
    await capture('ready')
    const title = `Claude lifecycle ${randomUUID()}`
    const started = await cap('launch', {
      provider: 'claude',
      permissions: 'asking',
      name: title,
      prompt: completion.turns[0].prompt,
    })
    assert(started?.ok, `Claude background launch refused: ${started?.message ?? 'unknown reason'}`)
    sessionId = started.sessionId

    assert.match(sessionId, /^[0-9a-f]{8}$/)
    result.background = { job: sessionId, conversation: null, target: bannerTarget }
    const listed = await wait('native Claude supervisor job listing', async () => {
      const rows = await nativeListing()
      const match = rows.find((row) => row.id === sessionId && row.name === title)
      return match?.pid && match.sessionId ? { rows, match } : null
    })
    result.background.conversation = listed.match.sessionId
    result.background.nativeListing = listed.rows
    if (listed.match.pid) jobWorkerPids.add(listed.match.pid)
    result.background.discovery = await native.processBinding.list({ binding: true })
    await wait('held local Claude generation', () => native.pendingCompletionCount === 1)
    await native.releaseNextCompletion()
    await wait(
      'one scoped local turn completed',
      () => native.completedCount === 1 && native.pendingCompletionCount === 0,
    )
    const owned = await wait('owned Claude worker identity', async () => {
      const matches = await bindProcesses().catch((error) => {
        if (/ambiguous|eligible/i.test(error.message)) return []
        throw error
      })
      return matches.length ? matches : null
    })
    result.background.processes = owned.map(({ pid, ppid, startTicks, cwd, args }) => ({
      pid,
      ppid,
      startTicks,
      cwd,
      args,
    }))
    result.background.generations = native.processBinding.ownedGenerations()
    const worker = owned.find(({ pid }) => pid === listed.match.pid)
    assert.equal(owned.filter((row) => row.role === 'supervisor').length, 1)
    const supervisor = owned.find(({ role }) => role === 'supervisor')
    const spares = owned.filter(
      ({ pid, role }) => role === 'spare' && pid !== worker?.pid && pid !== worker?.ppid,
    )
    assert(worker, 'Native Claude listing worker lacks process ownership proof')
    jobWorkerPids.add(worker.pid)
    assert(
      owned.some(
        (host) =>
          host.pid === worker.ppid &&
          host.ppid === supervisor.pid &&
          host.args[0] === '--bg-pty-host',
      ),
    )
    assert(supervisor, 'Native Claude supervisor lacks process ownership proof')
    assert(
      spares.some(
        (row) =>
          row.args[0] === '--bg-spare' &&
          spares.some((host) => host.pid === row.ppid && host.ppid === supervisor.pid),
      ),
      'Native Claude spare lacks process ownership proof',
    )
    result.background.processRoles = { worker, supervisor, spares }
    const request = await wait('retained Claude job entry', async () => {
      const rows = await sessions()
      const row = rows.find(({ id }) => id === sessionId)
      return row ? { rows, row } : null
    })
    result.background.jobRow = request.row
    const betaSnapshot = {
      sessions: await cap('sessions', undefined, beta.remote),
      terminals: await cap('terminals', undefined, beta.remote),
      inbox: await cap('inbox', undefined, beta.remote),
    }
    const alphaTerminalBaseline = await cap('terminals')
    assert.deepEqual(betaSnapshot.sessions, [])
    assert.deepEqual(betaSnapshot.terminals, [])
    await capture('native-job-running')
    signal.throwIfAborted()
    await click('alpha vault switcher', 'button[aria-label="Switch vault"]', 'alpha')
    await click('beta vault menu item', '[role="menuitem"]', 'beta')
    await wait('beta displayed before Claude banner', () =>
      evaluate(
        `document.hasFocus() && [...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim()==="beta")`,
      ),
    )
    const betaDisplayed = async () =>
      assert(
        await evaluate(
          `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim()==="beta")`,
        ),
      )
    const bannerTitle = `Banner ${randomUUID()}`
    const interaction = await desktop.interaction({
      title: bannerTitle,
      body: 'Synthetic owned native notification',
      appPid: app.pid,
      publish: async () => {
        const { entry: launcher } = await scopedLauncher(profile.profile, alpha.remote, bridgePort)
        const notified = await run(
          policyExecutable,
          [
            String(bridgePort),
            launcher,
            'agent',
            'notify',
            bannerTitle,
            'Synthetic owned native notification',
            '--session',
            sessionId,
          ],
          {
            cwd: alpha.clone,
            env: profile.env,
            signal,
            timeoutMs: 10_000,
            label: 'owned vault CLI Claude notification',
          },
        )
        assert.match(notified.stdout.trim(), /^(notified|added to the inbox)$/)
        assert.deepEqual(await cap('sessions', undefined, beta.remote), betaSnapshot.sessions)
        assert.deepEqual(await cap('terminals', undefined, beta.remote), betaSnapshot.terminals)
        assert.deepEqual(await cap('inbox', undefined, beta.remote), betaSnapshot.inbox)
        return notified.stdout.trim()
      },
      onVisible: async () => {
        await betaDisplayed()
        const original = (await cap('inbox')).entries.filter(
          (entry) => entry.title === bannerTitle && entry.session === sessionId,
        )
        assert.equal(original.length, 1)
        assert(original[0].id)
        result.background.noticeId = original[0].id
        await capture(`banner-visible-beta-${bannerTarget}`)
        await onBannerVisible?.({ jobId: sessionId, target: bannerTarget })
        signal.throwIfAborted()
        if (bannerTarget === 'live') return
        const stopped = await cap('stop', { id: sessionId })
        assert(
          stopped?.ok,
          `Claude background stop refused: ${stopped?.message ?? 'unknown reason'}`,
        )
        result.cleanup.stoppedJobs.push(sessionId)
        if (native.pendingCompletionCount > 0) native.releaseNextCompletion()
        const retained = await wait('stopped Claude job remains listed', async () => {
          const rows = await nativeListing()
          const row = rows.find(({ id }) => id === sessionId)
          return row ? { row, rows } : null
        })
        result.background.stopped = retained.row
        result.background.stoppedListing = retained.rows
        await wait('stopped Claude job worker drained', async () => {
          const active = await processes()
          return (
            !active.some(({ pid }) => jobWorkerPids.has(pid)) && native.pendingCompletionCount === 0
          )
        })
        if (bannerTarget === 'removed-claude') {
          const removed = await run(
            policyExecutable,
            [String(native.port), native.executable, 'rm', sessionId],
            {
              cwd: alpha.clone,
              env: { ...profile.env, ...native.fixtureEnv, CLAUDE_CONFIG_DIR: native.config },
              signal,
              timeoutMs: 10_000,
              label: 'native Claude supervisor removal',
            },
          )
          if (removed.status !== 0) throw new Error('Claude supervisor removal failed')
          const afterRemoval = await nativeListing()
          if (afterRemoval.some(({ id }) => id === sessionId))
            throw new Error('Claude supervisor retained a removed job')
          result.background.removed = true
          result.background.removedListing = afterRemoval
          result.background.removalProcessBaseline = await processes()
        }
        await betaDisplayed()
      },
      verifyOpened: async () => {
        await wait('alpha selected by native click', () =>
          evaluate(
            `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim()==="alpha")`,
          ),
        )
        const entries = (await cap('inbox')).entries.filter(
          (entry) => entry.title === bannerTitle && entry.session === sessionId,
        )
        assert.equal(entries.length, 1)
        assert.equal(entries[0].id, result.background.noticeId)
        result.background.notice = entries[0]
        if (bannerTarget === 'removed-claude') {
          const unavailable = await wait('removed Claude job unavailable notice', () =>
            evaluate(
              `[...document.querySelectorAll('[data-sonner-toast]')].find(e=>e.checkVisibility() && e.innerText.includes("Claude Code session ${sessionId} is unavailable."))?.innerText`,
            ),
          )
          assert.deepEqual(await cap('terminals'), alphaTerminalBaseline)
          assert.deepEqual(
            (await processes()).filter((r) => r.role !== 'other'),
            result.background.removalProcessBaseline.filter((r) => r.role !== 'other'),
          )
          assert.equal(
            await evaluate(
              `document.querySelectorAll('[data-tab-key="holi:session:agent:session:${sessionId}"]').length`,
            ),
            0,
          )
          assert.equal(
            await evaluate(
              `(() => { const terminal = document.querySelector('[data-pane="holi:session:agent:session:${sessionId}"] [data-session-terminal]'); return !!terminal && terminal.checkVisibility() && terminal.contains(document.activeElement) })()`,
            ),
            false,
          )
          result.background.bannerNavigation = { unavailable, replacement: false, job: sessionId }
        } else {
          await wait('physical banner routes to original alpha job', async () => {
            const selected = await evaluate(
              `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim()==="alpha")`,
            )
            if (!selected) return false
            const tab = await evaluate(
              `(() => { const terminal = document.querySelector('[data-pane="holi:session:agent:session:${sessionId}"] [data-session-terminal]'); return !!terminal && terminal.checkVisibility() && terminal.contains(document.activeElement) })()`,
            )
            const terminals = await cap('terminals')
            return (
              tab &&
              terminals.length === alphaTerminalBaseline.length + 1 &&
              terminals.some((t) => t.launchedFor === sessionId) &&
              (await evaluate(
                `document.hasFocus() && document.activeElement.matches('.xterm-helper-textarea') && document.querySelectorAll('[data-tab-key="holi:session:agent:session:${sessionId}"]').length===1`,
              ))
            )
          })
          result.background.bannerNavigation = {
            opened: true,
            remote: alpha.remote,
            job: sessionId,
          }
          const client = await wait('owned Claude attach client', async () => {
            const candidates = (await processes()).filter(
              (row) => row.role === 'attach' && row.cwd === alpha.clone,
            )
            if (!candidates.length) return null
            assert.equal(candidates.length, 1)
            const [client] = candidates
            const bound = await native.processBinding.bind({
              ppid: app.pid,
              pid: client.pid,
              cwd: alpha.clone,
              signal,
            })
            assert.equal(bound.startTicks, client.startTicks)
            assert(
              bound.args.includes(sessionId) || bound.command?.split(/\s+/).includes(sessionId),
            )
            return client
          })
          result.background.client = client
          if (bannerTarget === 'live') {
            const live = await nativeListing()
            assert.equal(live.length, 1)
            assert.equal(live[0].id, sessionId)
            assert.equal(live[0].sessionId, result.background.conversation)
            assert.equal(live[0].pid, worker.pid)
            assert(
              (await processes()).some(
                (row) => row.pid === worker.pid && row.startTicks === worker.startTicks,
              ),
            )
          }
          if (bannerTarget === 'stopped-claude') {
            const reopened = await wait(
              'stopped Claude job reopened on the same conversation',
              async () => {
                const rows = await nativeListing()
                const row = rows.find(({ id }) => id === sessionId)
                return row?.pid && row.sessionId === result.background.conversation ? row : null
              },
            )
            assert.equal((await nativeListing()).length, 1)
            result.background.reopened = reopened
            const reopenedProcesses = await wait(
              'reopened Claude generation ownership',
              async () => {
                const rows = await bindProcesses().catch((error) => {
                  if (/ambiguous|eligible/i.test(error.message)) return []
                  throw error
                })
                return rows.length ? rows : null
              },
            )
            const reopenedWorker = reopenedProcesses.find(({ pid }) => pid === reopened.pid)
            const retainedSupervisor = reopenedProcesses.find(
              ({ pid, startTicks }) =>
                pid === result.background.processRoles.supervisor.pid &&
                startTicks === result.background.processRoles.supervisor.startTicks,
            )
            assert(reopenedWorker, 'Reopened Claude worker lacks process ownership proof')
            jobWorkerPids.add(reopenedWorker.pid)
            assert(
              reopenedWorker.pid !== worker.pid || reopenedWorker.startTicks !== worker.startTicks,
              'Claude reopening reused the stopped worker identity',
            )
            assert(retainedSupervisor, 'Claude supervisor identity changed across reopening')
            result.background.reopenedProcesses = reopenedProcesses
            result.background.generations = native.processBinding.ownedGenerations()
          }
        }
        await capture(`banner-routed-${bannerTarget}`)
        assert.deepEqual(await cap('sessions', undefined, beta.remote), betaSnapshot.sessions)
        assert.deepEqual(await cap('terminals', undefined, beta.remote), betaSnapshot.terminals)
        assert.deepEqual(await cap('inbox', undefined, beta.remote), betaSnapshot.inbox)
      },
      signal,
    })
    result.background.banner = interaction
    if (bannerTarget === 'removed-claude') {
      const rows = await nativeListing()
      assert.deepEqual(rows, [])
    }
  } catch (error) {
    primaryError = error
    result.failure = String(error.message ?? error).slice(0, 1200)
  } finally {
    const cleanupErrors = []
    const cleanupUi = createMdxSmokeUi(AbortSignal.timeout(30_000))
    const cleanupWait = (label, observe) => waitUntil(cleanupUi, label, observe)
    if (sessionId) {
      try {
        const current = (await sessions()).find(({ id }) => id === sessionId)
        if (current) {
          const stopped = await cap('stop', { id: sessionId })
          assert(
            stopped?.ok,
            `Claude job cleanup stop refused: ${stopped?.message ?? 'unknown reason'}`,
          )
          if (!result.cleanup.stoppedJobs.includes(sessionId))
            result.cleanup.stoppedJobs.push(sessionId)
        }
        if (native.pendingCompletionCount > 0) native.releaseNextCompletion()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    try {
      await cleanupWait('Claude job workers and held model generation drained', async () => {
        const rows = await processes()
        if (rows.some(({ pid }) => jobWorkerPids.has(pid)) || native.pendingCompletionCount !== 0)
          return null
        result.cleanup.remainingSupervisorProcesses = rows.map(
          ({ pid, ppid, startTicks, args }) => ({
            pid,
            ppid,
            startTicks,
            args,
          }),
        )
        return true
      })
    } catch (error) {
      cleanupErrors.push(error)
    }
    try {
      await native.processBinding.drainBackground()
      assert.deepEqual(await processes(), [])
      result.cleanup.nativeDrained = true
    } catch (error) {
      cleanupErrors.push(error)
    }
    if (!result.capture.frames.length)
      cleanupErrors.push(new Error('No production UI capture was recorded'))
    result.cleanup.confirmed = cleanupErrors.length === 0 && result.cleanup.nativeDrained
    if (cleanupErrors.length) {
      result.cleanup.failure = cleanupErrors
        .map((error) => String(error.message ?? error))
        .join('; ')
        .slice(0, 1200)
      throw new AggregateError(
        primaryError ? [primaryError, ...cleanupErrors] : cleanupErrors,
        result.cleanup.failure,
      )
    }
  }
  if (primaryError) throw primaryError
  result.capture.video = result.background.banner.video
}
