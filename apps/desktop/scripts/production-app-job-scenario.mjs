import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, readFile, readdir, readlink, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeScreencast } from './native-smoke-recording.mjs'
import { createMdxSmokeUi } from './mdx-native-smoke-ui.mjs'
import { listNativeProcesses } from './production-native-processes.mjs'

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

async function waitUntil(ui, label, observe, deadline = performance.now() + waitMs) {
  for (;;) {
    const value = await ui.untilDeadline(observe, deadline, label)
    if (value) return value
    await ui.untilDeadline(() => ui.delay(100, deadline), deadline, label)
  }
}

async function scopedLauncher(profile, remote, port) {
  const dir = join(
    await realpath(profile),
    'vault-cli',
    ...remote.split('/').map((part) => Buffer.from(part).toString('hex')),
  )
  const entry = join(dir, 'bin', 'holi')
  const descriptor = join(dir, 'cli-endpoint.json')
  for (const path of [entry, descriptor]) {
    const info = await lstat(path)
    assert(
      info.isFile() && info.uid === process.getuid() && (await realpath(path)) === path,
      'Production CLI path must be an owned file',
    )
  }
  assert((await lstat(entry)).mode & 0o100, 'Production CLI is not executable')
  assert.equal((await lstat(descriptor)).mode & 0o777, 0o600)
  const binding = JSON.parse(await readFile(descriptor, 'utf8'))
  assert(
    binding.host === '127.0.0.1' && binding.port === port && /^[0-9a-f]{32}$/.test(binding.token),
    'Production CLI does not have the expected scoped bridge descriptor',
  )
  return { entry, descriptor, port }
}

export async function runProductionJobScenario({
  page,
  inspector,
  profile,
  native,
  bridgePort,
  policyExecutable,
  evidence,
  signal,
  root,
  run,
  result,
  desktop,
  applicationOutput,
  completion,
  onNativeReady,
}) {
  const ui = createMdxSmokeUi(signal)
  const alpha = profile.vaults.find(({ remote }) => remote.endsWith('/alpha'))
  const beta = profile.vaults.find(({ remote }) => remote.endsWith('/beta'))
  assert(alpha && beta, 'Native job scenario requires alpha and beta vaults')
  const isClaude = native.provider === 'claude'
  const isPi = native.provider === 'pi'
  assert(isClaude || isPi || native.provider === 'codex')
  assert(desktop, 'Job scenario requires an owned isolated desktop interaction')
  if (isClaude || isPi) {
    assert.equal(completion?.provider, native.provider)
    assert.equal(completion?.hold, true)
    assert.equal(completion?.turns?.length, 1)
  }
  const evaluate = (expression) => page.evaluate(expression)
  const wait = (label, observe) => waitUntil(ui, label, observe)
  const click = async (label, query) => {
    const deadline = performance.now() + waitMs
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
  const cap = async (verb, params, remote) => {
    const response = await evaluate(
      `window.holi.trpc(${JSON.stringify({
        path: 'cap.run',
        type: 'mutation',
        input: {
          remote: remote ?? alpha.remote,
          name: `agent.${verb}`,
          paramsJson: params && JSON.stringify(params),
        },
      })})`,
    )
    if (!response?.ok) throw new Error(`agent.${verb}: ${response?.message ?? 'no reply'}`)
    return response.data
  }
  const readyProviders = (remote) =>
    wait('agent capabilities registered for ' + remote, async () => {
      try {
        return await cap('providers', undefined, remote)
      } catch (error) {
        if (error.message === 'agent.providers: no such method: agent.providers') return false
        throw error
      }
    })
  const setting = async (method, input) => {
    const response = await evaluate(
      `window.holi.trpc(${JSON.stringify({
        path: `settings.${method}`,
        type: method === 'read' ? 'query' : 'mutation',
        input,
      })})`,
    )
    if (!response?.ok) throw new Error(`settings.${method}: ${response?.message ?? 'no reply'}`)
    return response.data
  }
  const openInbox = async () => {
    await click('Inbox sidebar control', {
      selector:
        '[data-agents-sidebar] section[aria-label="Sessions"] button:is([aria-label="Inbox"], [aria-label^="Inbox,"])',
    })
    await wait('production Inbox view', () =>
      evaluate(`!!document.querySelector('[data-agents-main="inbox"]')?.checkVisibility()`),
    )
  }
  const switchVault = async (from, to) => {
    await click(`${from} vault switcher`, {
      selector: 'button[aria-label="Switch vault"]',
      text: from,
    })
    await click(`${to} vault menu item`, {
      selector: '[role="menuitem"]',
      text: to,
    })
    await wait(`${to} vault selected`, () =>
      evaluate(
        `document.hasFocus() && [...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === ${JSON.stringify(to)})`,
      ),
    )
  }
  const captureFrames = []
  let frameBytes = 0
  const startedAt = performance.now()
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
    const filename = `${native.provider}-job-${stage}.png`
    await writeFile(join(evidence, filename), image, { flag: 'wx' })
    const timestamp = (performance.now() - startedAt) / 1000
    captureFrames.push({ image, timestamp })
    result.capture.frames.push({ stage, filename, timestamp })
  }
  const processes = () =>
    isPi
      ? native.processBinding.list()
      : listNativeProcesses(
          {
            executable: native.executable,
            configVariable: isClaude ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
          },
          { binding: true },
        )
  const listingObservations = new Map()
  const processKeys = (rows) => {
    const agents = []
    for (const row of rows) {
      const readOnlyListing =
        isClaude &&
        (JSON.stringify(row.args) === JSON.stringify(['agents', '--json', '--all']) ||
          JSON.stringify(row.args) === JSON.stringify(['agents', '--json']))
      if (readOnlyListing) {
        const proof = {
          pid: row.pid,
          startTicks: row.startTicks,
          cwd: row.cwd,
          executable: row.executable,
          args: row.args,
        }
        const key = JSON.stringify(proof)
        if (!listingObservations.has(key)) {
          assert(listingObservations.size < 32, 'Too many Claude listing observations')
          listingObservations.set(key, proof)
          result.readOnlyListingObservations = [...listingObservations.values()]
        }
      } else {
        agents.push({
          pid: row.pid,
          startTicks: row.startTicks,
          executable: row.executable,
          cwd: row.cwd,
        })
      }
    }
    return agents.sort((a, b) => a.pid - b.pid)
  }
  const observeNative = async (vault, sessionId, requestIndex) => {
    if (isPi) {
      await wait(
        'held Pi RPC generation',
        () => native.requests[requestIndex]?.admitted && native.pendingCompletionCount === 1,
      )
      const identity = await wait('Pi RPC process admission', async () => {
        const row = (await sessions(vault.remote)).find(({ id }) => id === sessionId)
        if (!row) return null
        try {
          return await native.processBinding.bind({
            ppid: appPid,
            cwd: vault.clone,
            ...(row.conversationId ? { conversation: row.conversationId } : {}),
            signal,
          })
        } catch (error) {
          if (/not eligible|ambiguous|startup identity/i.test(error.message)) return null
          throw error
        }
      })
      assert.equal(identity.executable, native.executable)
      assert.equal(identity.script, native.script)
      assert.equal(identity.PI_CODING_AGENT_DIR, native.config)
      assert(!identity.args.includes('--preset-ignored-fixture'))
      assert.equal(identity.conversation, undefined)
      assert.equal(identity.ppid, appPid)
      assert.equal(identity.cwd, await realpath(vault.clone))
      assert.equal(identity.networkNamespace, await readlink('/proc/self/ns/net'))
      assert.equal(identity.group, identity.pid)
      assert.equal(identity.sid, identity.pid)
      assert.match(identity.stdin ?? '', /^socket:\[\d+\]$/)
      const scope = createHash('sha256')
        .update(JSON.stringify([vault.remote.toLowerCase(), await realpath(vault.clone)]))
        .digest('hex')
      const ownership = join(profile.profile, 'agent-ownership', scope, 'pi')
      const readOwned = async (path) => {
        const info = await lstat(path)
        assert(info.isFile() && !info.isSymbolicLink() && info.nlink === 1)
        assert.equal(info.uid, process.getuid?.())
        assert.equal(info.mode & 0o077, 0)
        assert(info.size > 0 && info.size <= 2048)
        return readFile(path, 'utf8')
      }
      const links = []
      for (const nonce of await readdir(ownership)) {
        const path = join(ownership, nonce, 'link')
        const text = await readOwned(path).catch((error) => {
          if (error.code === 'ENOENT') return ''
          throw error
        })
        const match = /^HOLI-AGENT-1 ([0-9a-f-]{36})\n([0-9a-f-]{36}) native ([0-9a-f]{8})\n$/.exec(
          text,
        )
        if (match?.[1] === nonce && match[3] === sessionId) links.push({ nonce, path, text })
      }
      assert.equal(links.length, 1, 'Expected one native Pi ownership link')
      const journalPath = join(ownership, links[0].nonce, 'native', links[0].nonce, 'journal')
      const journal = await readOwned(journalPath)
      assert(journal.startsWith(`HOLI-POSIX-1 ${links[0].nonce}\nROOT ${identity.pid}\n`))
      const request = native.requests[requestIndex]
      assert(request?.admitted && request.path === '/v1/chat/completions')
      return {
        ...identity,
        conversationId: identity.conversation,
        remote: vault.remote,
        proof: {
          processStartTicks: identity.startTicks,
          processCwd: identity.cwd,
          config: identity.PI_CODING_AGENT_DIR,
          ownershipLink: join(ownership, links[0].nonce, 'link'),
          ownershipJournal: journalPath,
          ownershipRootPid: identity.pid,
          requestIndex,
        },
      }
    }
    const vaultRoot = await realpath(vault.clone)
    const scope = createHash('sha256')
      .update(JSON.stringify([vault.remote.toLowerCase(), vaultRoot]))
      .digest('hex')
    const scratch = join(profile.profile, 'agent-scratch', scope, 'jobs')
    const jobCwd = join(scratch, sessionId)
    const state = `${jobCwd}.agent`
    const codeHome = join(state, 'codex-home')
    const claudeConfig = native.config
    const ownership = join(profile.profile, 'agent-ownership', scope, 'jobs')
    const readReceipt = async (path, expected) => {
      const info = await lstat(path)
      assert(info.isFile() && !info.isSymbolicLink() && info.nlink === 1)
      assert.equal(info.uid, process.getuid?.())
      assert(info.size > 0 && info.size <= 1024)
      const text = await readFile(path, 'utf8')
      if (expected !== undefined) assert.equal(text, expected)
      return text
    }
    const observed = await wait(`${native.provider} job admission for ${sessionId}`, async () => {
      const turns = await readReceipt(join(scratch, `${sessionId}.turn`)).catch(() => '')
      if (turns !== `HOLI-JOB-1 ${sessionId}\nACTIVE\n`) return null
      const pidText = await readReceipt(join(scratch, `${sessionId}.pid`)).catch(() => '')
      const [pidLine, cwdLine, extra] = pidText.trimEnd().split('\n')
      if (extra !== undefined || !/^\d+$/.test(pidLine ?? '') || cwdLine !== jobCwd) return null
      const links = await readdir(ownership).catch(() => [])
      let owner
      for (const nonce of links) {
        const path = join(ownership, nonce, 'link')
        const text = await readReceipt(path).catch(() => '')
        if (
          text.startsWith(`HOLI-AGENT-1 ${nonce}\n`) &&
          new RegExp(`^[0-9a-f-]{36} native ${sessionId}\n$`, 'm').test(text)
        ) {
          if (owner) throw new Error(`Ambiguous owned Codex job ${sessionId}`)
          owner = { nonce, path }
        }
      }
      if (!owner) return null
      const rows = await processes()
      const candidates = rows.filter(
        (row) =>
          row.executable === native.executable &&
          row.cwd === jobCwd &&
          (isClaude
            ? row.CLAUDE_CONFIG_DIR === claudeConfig &&
              JSON.stringify(row.args) ===
                JSON.stringify([
                  '--print',
                  '--output-format',
                  'json',
                  '--tools',
                  '',
                  '--strict-mcp-config',
                  '--mcp-config',
                  '{"mcpServers":{}}',
                  '--disable-slash-commands',
                  '--setting-sources',
                  '',
                  '--settings',
                  '{"disableAllHooks":true}',
                  '--no-session-persistence',
                  '--',
                  completion.turns[0].prompt,
                ])
            : row.CODEX_HOME === codeHome && row.args?.[0] === 'exec') &&
          row.pid === Number(pidLine),
      )
      if (candidates.length !== 1) return null
      const request = native.requests[requestIndex]
      if (!request?.admitted || request.path !== (isClaude ? '/v1/messages' : '/v1/responses'))
        return null
      const captured = typeof applicationOutput === 'function' ? applicationOutput() : ''
      const output = typeof captured === 'string' ? captured : (captured.stdout?.tail ?? '')
      const thread = isClaude
        ? null
        : String(output).match(
            new RegExp(`\\[agent-jobs\\] ${sessionId}: thread ([0-9a-f-]{36})`, 'i'),
          )?.[1]
      if (!isClaude && !thread) return null
      return { process: candidates[0], owner, thread, turns, pidText }
    })
    return {
      ...observed.process,
      command: observed.process.args,
      jobId: sessionId,
      remote: vault.remote,
      ...(observed.thread ? { thread: observed.thread } : {}),
      proof: {
        pidReceipt: observed.pidText,
        turnReceipt: observed.turns,
        ownershipLink: observed.owner.path,
        processStartTicks: observed.process.startTicks,
        processCwd: observed.process.cwd,
        ...(isClaude
          ? { configDir: observed.process.CLAUDE_CONFIG_DIR, args: observed.process.args }
          : { codeHome: observed.process.CODEX_HOME }),
        requestIndex,
      },
    }
  }
  const owned = []
  const settings = new Map()
  let primaryError
  let appPid
  const encodeVideo = async () => {
    const filename = `${native.provider}-job-native.webm`
    await encodeScreencast(captureFrames, {
      root,
      evidence: root,
      filename,
      run: (command, args) =>
        run(command, args, {
          cwd: root,
          env: {
            ...profile.env,
            PATH: process.env.PATH ?? profile.env.PATH,
            ...(process.env.LD_LIBRARY_PATH
              ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }
              : {}),
          },
          timeoutMs: waitMs,
          ...(signal.aborted ? {} : { signal }),
          label: `encode ${native.provider} job frames`,
        }),
    })
    const path = join(root, filename)
    const info = await lstat(path)
    assert(info.size > 0 && info.size <= 16 * 1024 * 1024)
    await copyFile(path, join(evidence, filename), constants.COPYFILE_EXCL)
    result.capture.video = filename
  }
  Object.assign(result, {
    provider: native.provider,
    source: native.provenance,
    remote: alpha.remote,
    capture: { frames: [], video: null },
    cleanup: { confirmed: false, stoppedJobs: [], nativeDrained: false },
  })
  const sessions = (remote) => cap('sessions', undefined, remote)
  const terminals = (remote) => cap('terminals', undefined, remote)
  const inspectJob = async (vault, job) => {
    const rows = await sessions(vault.remote)
    return rows.find((row) => row.id === job)
  }
  const setInbox = async (vault, enabled) => {
    const update = await setting('write', {
      remote: vault.remote,
      committedJson: JSON.stringify({ agentInbox: enabled }),
    })
    assert.equal(update.warnings.length, 0)
  }
  const launch = async (vault, name) => {
    await readyProviders(vault.remote)
    const started = isPi
      ? await cap(
          'launch',
          {
            provider: 'pi',
            tools: 'none',
            keep: true,
            name,
            prompt: completion.turns[0].prompt,
          },
          vault.remote,
        )
      : await cap(
          'job',
          {
            provider: native.provider,
            ...(isClaude ? { tools: 'none' } : {}),
            name,
            scope: { read: [], write: [] },
            prompt: isClaude
              ? completion.turns[0].prompt
              : 'Holi synthetic job notification fixture',
          },
          vault.remote,
        )
    assert(started?.ok, `${native.provider} run refused: ${started?.message ?? 'unknown reason'}`)
    assert.match(started.sessionId, isPi ? /^[0-9a-f]{8}$/ : /^j[0-9a-f]{12}$/)
    if (isPi) result.launchRequest = { provider: 'pi', tools: 'none', keep: true }
    owned.push({ vault, id: started.sessionId })
    return started.sessionId
  }
  const launchers = new Map()
  const notify = async (vault, jobId, title, body = 'Synthetic Codex job notice') => {
    const scoped =
      launchers.get(vault.remote) ??
      (await scopedLauncher(profile.profile, vault.remote, bridgePort))
    launchers.set(vault.remote, scoped)
    const output = await run(
      policyExecutable,
      [String(bridgePort), scoped.entry, 'agent', 'notify', title, body, '--session', jobId],
      {
        cwd: vault.clone,
        env: profile.env,
        signal,
        timeoutMs: 10_000,
        label: `owned vault CLI ${native.provider} notice`,
      },
    )
    return output.stdout.trim()
  }
  const notice = async (vault, jobId, title) =>
    wait(`${native.provider} job notice in production Inbox`, async () => {
      const { entries } = await cap('inbox', undefined, vault.remote)
      return entries.find((entry) => entry.title === title && entry.session === jobId)
    })
  const refusalText = isPi
    ? 'Pi background sessions have no TUI to attach to.'
    : 'A job runs with no terminal'
  const clickNotice = async (vault, entry, title, baselineProcesses) => {
    const selector = `li[data-inbox-entry=${JSON.stringify(entry.id)}] > button`
    await wait('exact rendered Codex job notice', () =>
      evaluate(`(() => {
        const row = document.querySelector(${JSON.stringify(selector)});
        return row?.checkVisibility() && row.innerText.includes(${JSON.stringify(title)});
      })()`),
    )
    await click('actual rendered Codex job notice', { selector })
    const refusal = await wait('visible no-terminal run refusal', () =>
      evaluate(
        `[...document.querySelectorAll('[data-sonner-toast]')].find(e => e.checkVisibility() && e.innerText.includes(${JSON.stringify(refusalText)}))?.innerText`,
      ),
    )
    assert.equal(
      await evaluate(
        `document.querySelectorAll('[data-tab-key^="holi:session:agent:session:"]').length`,
      ),
      0,
    )
    assert.equal(
      await evaluate(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`),
      true,
      'Job notice disappeared after a refused attachment',
    )
    assert.deepEqual(await terminals(vault.remote), [])
    const after = await processes()
    assert.deepEqual(
      processKeys(after),
      processKeys(baselineProcesses),
      'Notice click changed native job process identity',
    )
    return refusal
  }
  const checkNoTerminal = async (vault, baselineProcesses) => {
    assert.deepEqual(await terminals(vault.remote), [])
    const rows = await sessions(vault.remote)
    assert.deepEqual(
      new Set(rows.map((row) => row.id)),
      new Set(
        owned.filter(({ vault: owner }) => owner.remote === vault.remote).map(({ id }) => id),
      ),
    )
    assert(
      rows.every(
        (row) =>
          row.provider === native.provider &&
          (isPi ? /^[0-9a-f]{8}$/.test(row.id) : /^j[0-9a-f]{12}$/.test(row.id)),
      ),
    )
    const now = await processes()
    assert.deepEqual(processKeys(now), processKeys(baselineProcesses))
  }
  try {
    await page.call('Page.enable')
    const inspect = await inspector.evaluate(
      `({pid:process.pid,userData:require('electron').app.getPath('userData')})`,
    )
    assert.equal(inspect.userData, await realpath(profile.profile))
    appPid = inspect.pid
    result.application = inspect
    await wait('alpha selected in production app', () =>
      evaluate(
        `document.hasFocus() && [...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === 'alpha')`,
      ),
    )
    const providerRows = await readyProviders(alpha.remote)
    assert(providerRows.some(({ id, installed }) => id === native.provider && installed))
    await readyProviders(beta.remote)
    assert.deepEqual(await processes(), [])
    const alphaLauncher = await scopedLauncher(profile.profile, alpha.remote, bridgePort)
    launchers.set(alpha.remote, alphaLauncher)
    const alphaSettings = await setting('read', { remote: alpha.remote })
    const betaSettings = await setting('read', { remote: beta.remote })
    settings.set(alpha.remote, alphaSettings.agentInbox)
    settings.set(beta.remote, betaSettings.agentInbox)
    await setInbox(alpha, true)
    await setInbox(beta, true)

    const alphaId = await launch(alpha, `Synthetic alpha ${randomUUID()}`)
    result.jobs = [{ remote: alpha.remote, id: alphaId }]
    const alphaNative = await observeNative(alpha, alphaId, 0)
    result.jobs[0].nativeIdentity = alphaNative
    if (isPi) {
      const active = await inspectJob(alpha, alphaId)
      assert.equal(active?.state, 'working')
    }
    await wait(
      'admitted alpha Responses request',
      () => native.requests[0]?.admitted && native.pendingCompletionCount === 1,
    )
    assert.equal(native.requests.length, 1)
    assert.equal(native.requests[0].method, 'POST')
    assert.equal(
      native.requests[0].path,
      isClaude ? '/v1/messages' : isPi ? '/v1/chat/completions' : '/v1/responses',
    )
    assert(native.requests[0].bytes > 0)
    assert.equal(native.requests[0].completion, 'complete')
    if (isClaude) assert.equal(native.requests[0].generation, 'pending')
    assert.equal(native.requests[0].admitted, true)
    if (!isClaude && !isPi) assert.match(native.requests[0].responseId, /^resp_[0-9a-f]{32}$/)
    else {
      assert.equal(native.validationOutcome, 'pending')
      assert.equal(native.completedCount, 0)
    }
    assert.equal(native.pendingCompletionCount, 1)
    result.jobs[0].transport = { ...native.requests[0] }
    if (isClaude || isPi) await capture('alpha-held-job-running')
    onNativeReady?.({
      provider: native.provider,
      jobId: alphaId,
      request: { ...native.requests[0] },
    })
    signal.throwIfAborted()
    const alphaTitle = `Alpha active job ${randomUUID()}`
    assert.match(await notify(alpha, alphaId, alphaTitle), /^(notified|added to the inbox)$/)
    const alphaEntry = await notice(alpha, alphaId, alphaTitle)
    await capture('alpha-active-job-notice')
    const alphaNativeBeforeClick = isPi ? [alphaNative] : await processes()
    if (isPi) await checkNoTerminal(alpha, alphaNativeBeforeClick)
    await openInbox()
    result.jobs[0].activeRefusal = await clickNotice(
      alpha,
      alphaEntry,
      alphaTitle,
      alphaNativeBeforeClick,
    )
    await capture('alpha-active-job-refusal')
    await checkNoTerminal(alpha, alphaNativeBeforeClick)
    assert.equal(native.pendingCompletionCount, 1)
    await native.releaseNextCompletion()
    const alphaCompleted = await wait('completed retained alpha job', async () => {
      const row = await inspectJob(alpha, alphaId)
      return row?.outcome === 'completed' ? row : null
    })
    assert.equal(alphaCompleted.provider, native.provider)
    if (isPi) {
      assert.equal(alphaCompleted.state, 'idle')
      assert.equal(alphaCompleted.outcome, 'completed')
    }
    if (isClaude || isPi) {
      const reply = await cap('reply', { session: alphaId })
      assert.equal(typeof reply?.output, 'string')
      assert.equal(reply.output, completion.turns[0].reply)
      assert.equal(native.completedCount, 1)
      assert.equal(native.validationOutcome, 'complete')
    }
    result.jobs[0].completed = alphaCompleted
    if (isPi) await checkNoTerminal(alpha, alphaNativeBeforeClick)
    else await wait('alpha native process drainage', async () => (await processes()).length === 0)
    await wait('active refusal toast dismissed', () =>
      evaluate(
        `![...document.querySelectorAll('[data-sonner-toast]')].some(e => e.checkVisibility() && e.innerText.includes(${JSON.stringify(refusalText)}))`,
      ),
    )
    assert.equal(native.pendingCompletionCount, 0)
    const completedTitle = `Alpha completed job ${randomUUID()}`
    assert.match(await notify(alpha, alphaId, completedTitle), /^(notified|added to the inbox)$/)
    const completedEntry = await notice(alpha, alphaId, completedTitle)
    await capture('alpha-completed-job-notice')
    const alphaBaseline = isPi ? [alphaNative] : await processes()
    await openInbox()
    result.jobs[0].completedRefusal = await clickNotice(
      alpha,
      completedEntry,
      completedTitle,
      alphaBaseline,
    )
    await capture('alpha-completed-job-refusal')
    await checkNoTerminal(alpha, alphaBaseline)
    await wait('completed refusal toast dismissed', () =>
      evaluate(
        `![...document.querySelectorAll('[data-sonner-toast]')].some(e => e.checkVisibility() && e.innerText.includes(${JSON.stringify(refusalText)}))`,
      ),
    )
    await switchVault('alpha', 'beta')
    const betaTitleFromAlpha = `Banner ${randomUUID()}`
    result.crossVault = {
      title: betaTitleFromAlpha,
      jobId: alphaId,
      baselineIdentity: result.jobs[0].nativeIdentity,
    }
    const betaSnapshot = {
      sessions: await sessions(beta.remote),
      terminals: await terminals(beta.remote),
      inbox: (await cap('inbox', undefined, beta.remote)).entries,
    }
    assert.deepEqual(betaSnapshot.sessions, [])
    assert.deepEqual(betaSnapshot.terminals, [])
    await capture('beta-selected-before-alpha-banner')
    if (desktop) {
      result.crossVault.banner = await desktop.interaction({
        title: betaTitleFromAlpha,
        body: 'Synthetic owned native notification',
        appPid,
        publish: async () => {
          const sent = await notify(
            alpha,
            alphaId,
            betaTitleFromAlpha,
            'Synthetic owned native notification',
          )
          assert.match(sent, /^(notified|added to the inbox)$/)
          assert.deepEqual(await sessions(beta.remote), betaSnapshot.sessions)
          assert.deepEqual(await terminals(beta.remote), betaSnapshot.terminals)
          assert.deepEqual((await cap('inbox', undefined, beta.remote)).entries, betaSnapshot.inbox)
          return sent
        },
        verifyOpened: async () => {
          await wait('physical notice selected alpha', () =>
            evaluate(
              `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === 'alpha')`,
            ),
          )
          const bannerEntry = await notice(alpha, alphaId, betaTitleFromAlpha)
          assert.equal(bannerEntry.session, alphaId)
          const bannerUiState = () =>
            evaluate(`(() => {
              const visible = [...document.querySelectorAll('[data-sonner-toast]')]
                .filter((element) => element.checkVisibility())
                .slice(0, 8)
              return {
                selectedAlpha: [...document.querySelectorAll('button[aria-label="Switch vault"]')]
                  .some((element) => element.checkVisibility() && element.innerText.trim() === 'alpha'),
                matchingNoticeVisible: [...document.querySelectorAll('body *')]
                  .some((element) => element.children.length === 0 && element.checkVisibility() && element.innerText?.includes(${JSON.stringify(betaTitleFromAlpha)})),
                visibleToastCount: visible.length,
                visibleToasts: visible.map((element) => ({
                  jobRefusal: element.innerText.includes(${JSON.stringify(refusalText)}),
                  sessionOpenRefusal: element.innerText.includes('Could not open agent session'),
                })),
              }
            })()`)
          result.crossVault.bannerPostClick = await bannerUiState()
          try {
            result.crossVault.bannerRefusal = await wait('physical banner job refusal', () =>
              evaluate(
                `[...document.querySelectorAll('[data-sonner-toast]')].find(e => e.checkVisibility() && e.innerText.includes(${JSON.stringify(refusalText)}))?.innerText`,
              ),
            )
          } catch (error) {
            result.crossVault.bannerPostClickTimeout = await bannerUiState()
            throw error
          }
          await checkNoTerminal(alpha, alphaBaseline)
          assert.equal(
            await evaluate(
              `document.querySelectorAll('[data-tab-key^="holi:session:agent:session:"]').length`,
            ),
            0,
          )
          await capture('physical-banner-job-refusal')
          assert.deepEqual(await sessions(alpha.remote), [alphaCompleted])
          assert.deepEqual(await sessions(beta.remote), betaSnapshot.sessions)
          assert.deepEqual(await cap('providers'), providerRows)
          assert.deepEqual(await terminals(beta.remote), betaSnapshot.terminals)
          assert.deepEqual((await cap('inbox', undefined, beta.remote)).entries, betaSnapshot.inbox)
        },
        onVisible: async () => {
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === 'beta')`,
            ),
            true,
          )
          await capture('alpha-banner-visible-beta-selected')
          await desktop.capture(`${native.provider}-job-alpha-banner-visible.png`)
        },
        signal,
      })
      await wait('banner refusal toast dismissed', () =>
        evaluate(
          `![...document.querySelectorAll('[data-sonner-toast]')].some(e => e.checkVisibility() && e.innerText.includes(${JSON.stringify(refusalText)}))`,
        ),
      )
      assert.deepEqual(await terminals(alpha.remote), [])
      await capture('alpha-cross-vault-refusal')
      if (isPi) await checkNoTerminal(alpha, [alphaNative])
      await desktop.capture(`${native.provider}-job-alpha-banner.png`)
    }

    if (!isClaude && !isPi) {
      await switchVault('alpha', 'beta')
      const betaId = await launch(beta, `Synthetic beta ${randomUUID()}`)
      result.jobs.push({ remote: beta.remote, id: betaId })
      const betaNative = await observeNative(beta, betaId, 1)
      result.jobs[1].nativeIdentity = betaNative
      await wait(
        'admitted beta Responses request',
        () => native.requests[1]?.admitted && native.pendingCompletionCount === 1,
      )
      assert.equal(native.requests.length, 2)
      assert(
        native.requests.every((request) => request.admitted && request.completion === 'complete'),
      )
      result.jobs[1].transport = { ...native.requests[1] }
      await native.releaseNextCompletion()
      const betaCompleted = await wait('completed retained beta job', async () => {
        const row = await inspectJob(beta, betaId)
        return row?.outcome === 'completed' ? row : null
      })
      result.jobs[1].completed = betaCompleted
      await wait('beta Codex process drainage', async () => (await processes()).length === 0)
      const betaTitle = `Beta job ${randomUUID()}`
      assert.match(await notify(beta, betaId, betaTitle), /^(notified|added to the inbox)$/)
      const betaEntry = await notice(beta, betaId, betaTitle)
      await capture('beta-job-notice')
      const betaBaseline = await processes()
      await openInbox()
      result.jobs[1].refusal = await clickNotice(beta, betaEntry, betaTitle, betaBaseline)
      await capture('beta-retained-job-refusal')
      await checkNoTerminal(beta, betaBaseline)
    }
  } catch (error) {
    primaryError = error
    result.failure = String(error.message ?? error).slice(0, 1200)
  } finally {
    const cleanupErrors = []
    const cleanupUi = createMdxSmokeUi(AbortSignal.timeout(30_000))
    const cleanupDeadline = performance.now() + 30_000
    const cleanupCall = (label, operation) =>
      cleanupUi.untilDeadline(operation, cleanupDeadline, label)
    for (const item of [...owned].reverse()) {
      try {
        let row = await cleanupCall('read owned job before stop', () =>
          inspectJob(item.vault, item.id),
        )
        for (let attempt = 0; row && attempt < 2; attempt += 1) {
          const stopped = await cleanupCall('stop owned job', () =>
            cap('stop', { id: item.id }, item.vault.remote),
          )
          assert(stopped?.ok, `Owned job stop refused: ${stopped?.message ?? 'unknown reason'}`)
          if (!result.cleanup.stoppedJobs.includes(item.id))
            result.cleanup.stoppedJobs.push(item.id)
          row = await cleanupCall('confirm owned job stop', () => inspectJob(item.vault, item.id))
        }
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    try {
      await waitUntil(
        cleanupUi,
        'owned jobs, terminals, and native processes drained',
        async () => {
          for (const vault of [alpha, beta]) {
            const ids = (
              await cleanupCall('read remaining job sessions', () => sessions(vault.remote))
            ).map(({ id }) => id)
            if (ids.length) return null
            if (
              (await cleanupCall('read remaining terminals', () => terminals(vault.remote))).length
            )
              return null
          }
          if (
            (await cleanupCall(`read native ${native.provider} processes`, () => processes()))
              .length
          )
            return null
          if ((isClaude || isPi) && native.pendingCompletionCount !== 0) return null
          return true
        },
        cleanupDeadline,
      )
      result.cleanup.nativeDrained = true
      if (
        isClaude &&
        primaryError &&
        native.pendingCompletionCount > 0 &&
        (native.completedCount !== 0 || native.validationOutcome === 'complete')
      )
        throw new Error(`Cancelled held ${native.provider} generation was counted as completed`)
    } catch (error) {
      cleanupErrors.push(error)
    }
    for (const [remote, enabled] of settings) {
      try {
        await cleanupCall('restore original agent Inbox setting', () =>
          setInbox(
            profile.vaults.find((vault) => vault.remote === remote),
            enabled,
          ),
        )
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    if (!result.capture.frames.length)
      cleanupErrors.push(new Error('No production UI capture was recorded'))
    result.cleanup.confirmed = cleanupErrors.length === 0 && result.cleanup.nativeDrained
    if (cleanupErrors.length) {
      const errors = [...(primaryError ? [primaryError] : []), ...cleanupErrors]
      result.cleanup.failure = cleanupErrors
        .map((error) => String(error.message ?? error))
        .join('; ')
        .slice(0, 1200)
      throw new AggregateError(errors, errors.map((error) => error.message).join('; '))
    }
  }
  if (primaryError) throw primaryError
  if (captureFrames.length) {
    try {
      await encodeVideo()
    } catch (error) {
      result.capture.video = null
      result.capture.fallback = `Production PNG sequence; WebM unavailable: ${String(error.message).slice(0, 300)}`
    }
  }
}
