import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readlink, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMdxSmokeUi } from './mdx-native-smoke-ui.mjs'
import { observeAgent, pointerTarget, scopedLauncher } from './production-app-inbox-scenario.mjs'
import { listNativeProcesses, listPtySession } from './production-native-processes.mjs'
import { encodeScreencast } from './native-smoke-recording.mjs'
import { verifyCodexTuiProvenance } from '../../../scripts/codex-tui-provenance.mjs'

const waitMs = 30_000
const maxImageBytes = 4 * 1024 * 1024
const maxEvidenceBytes = 24 * 1024 * 1024
const squash = (text) => text.replace(/\s+/gu, ' ').trim()

export async function runProductionAppCompetingInboxScenario({
  page,
  profile,
  native,
  bridgePort,
  policyExecutable,
  inspector,
  evidence,
  signal,
  root,
  run,
  result,
  onNativeReady,
  navigationDelay,
}) {
  const ui = createMdxSmokeUi(signal)
  const alpha = profile.vaults.find(({ remote }) => remote.endsWith('/alpha'))
  const beta = profile.vaults.find(({ remote }) => remote.endsWith('/beta'))
  assert(alpha && beta, 'Competing Inbox requires both fixture vaults')
  const vaults = [alpha, beta]
  const evaluate = (source) => page.evaluate(source)
  const wait = async (label, observe) => {
    const deadline = performance.now() + waitMs
    return ui.untilDeadline(async () => (await observe()) || null, deadline, label)
  }
  const click = async (selector, text) => {
    const deadline = performance.now() + waitMs
    const query = selector.startsWith('li[data-inbox-entry]')
      ? { selector, title: text }
      : { selector, text }
    const probe = (point = null) =>
      evaluate(`(${pointerTarget})(${JSON.stringify(query)},${JSON.stringify(point)})`)
    for (;;) {
      const point = await ui.waitFor(() => probe(), `visible control ${selector}`, { deadline })
      try {
        await ui.clickPointerAt(page, point, probe, deadline)
        return
      } catch (error) {
        if (error.code !== 'NATIVE_TARGET_MOVED') throw error
      }
    }
  }
  const cap = async (remote, verb, params) => {
    const response = await evaluate(
      `window.holi.trpc(${JSON.stringify({
        path: 'cap.run',
        type: 'mutation',
        input: { remote, name: `agent.${verb}`, paramsJson: params && JSON.stringify(params) },
      })})`,
    )
    if (!response?.ok) throw new Error(`agent.${verb}: ${response?.message ?? 'no reply'}`)
    return response.data
  }
  const selected = (label) =>
    wait(`${label} selected vault`, async () =>
      evaluate(
        `document.hasFocus() && [...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility()&&e.innerText.trim()===${JSON.stringify(label)})`,
      ),
    )
  const switchVault = async (from, to) => {
    await click('button[aria-label="Switch vault"]', from)
    await click('[role="menuitem"]', to)
    await selected(to)
  }
  const switchInbox = async (remote, name) => {
    const target = remote === alpha.remote ? 'alpha' : 'beta'
    if (target !== currentVault) {
      await switchVault(currentVault, target)
      currentVault = target
    }
    await click(
      '[data-agents-sidebar] section[aria-label="Sessions"] button:is([aria-label="Inbox"], [aria-label^="Inbox,"])',
    )
    await wait('Inbox surface', () =>
      evaluate('!!document.querySelector(`[data-agents-main="inbox"]`)?.checkVisibility()'),
    )
    if (name) await click('li[data-inbox-entry] > button', name)
  }
  const visibleNote = async (focused = false) =>
    wait('explicit alpha note selected', async () =>
      evaluate(
        `(() => { const editor=document.querySelector('.tiptap[contenteditable="true"]'); return !!editor?.checkVisibility() && editor.innerText.includes('Alpha production fixture') && (!${focused} || (document.hasFocus() && document.activeElement===editor)); })()`,
      ),
    )
  const visibleTarget = async (terminalId) =>
    wait(`focused canonical terminal ${terminalId}`, async () =>
      evaluate(
        `(() => { const main=document.querySelector('[data-agents-main="session"]'); const term=document.querySelector('[data-session-terminal=${JSON.stringify(terminalId)}]'); return !!main?.checkVisibility() && !!term?.checkVisibility() && term.contains(document.activeElement) && document.activeElement.matches('.xterm-helper-textarea') && term.querySelector('.xterm-rows')?.textContent?.trim().length>0; })()`,
      ),
    )
  const processes = async () =>
    native.processBinding
      ? native.processBinding.list({ binding: true })
      : listNativeProcesses({ executable: native.executable }, { binding: true })
  const mainPid = await inspector.evaluate('process.pid')
  const identities = new Map()
  let currentVault = 'alpha'
  const sessions = new Map()
  const terminals = new Map()
  const notices = new Map()
  const gates = []
  let evidenceBytes = 0
  const recordingFrames = []
  const capture = async (name) => {
    await ui.settledPaint(page)
    const { data } = await page.call('Page.captureScreenshot', { format: 'png', fromSurface: true })
    const bytes = Buffer.from(data, 'base64')
    assert(bytes.length > 24 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
    assert(bytes.length <= maxImageBytes && evidenceBytes + bytes.length <= maxEvidenceBytes)
    evidenceBytes += bytes.length
    const filename = `codex-competing-${name}.png`
    await writeFile(join(evidence, filename), bytes, { flag: 'wx' })
    result.capture.frames.push(filename)
    recordingFrames.push({ image: bytes, timestamp: performance.now() / 1000 })
  }
  const assertBoth = async () => {
    const observed = await Promise.all(
      vaults.map(async (vault) => ({
        remote: vault.remote,
        sessions: await cap(vault.remote, 'sessions'),
        terminals: await cap(vault.remote, 'terminals'),
      })),
    )
    for (const [index, vault] of vaults.entries()) {
      assert.deepEqual(
        observed[index].sessions.map(({ id }) => id),
        [sessions.get(vault.remote)],
      )
      assert.deepEqual(
        observed[index].terminals.map(({ id, launchedFor }) => ({ id, launchedFor })),
        [{ id: terminals.get(vault.remote), launchedFor: sessions.get(vault.remote) }],
      )
    }
    for (const vault of vaults) {
      const expected = [...notices.entries()]
        .filter(([remote]) => remote === vault.remote || remote.startsWith(`${vault.remote}:`))
        .map(([, entry]) => entry)
      const { entries } = await cap(vault.remote, 'inbox')
      for (const notice of expected)
        assert.equal(
          entries.filter(
            (entry) => entry.id === notice.id && entry.session === sessions.get(vault.remote),
          ).length,
          1,
          'Expected the original Inbox entry to remain',
        )
    }
    const live = await processes()
    assert.equal(live.length, 2, 'Expected exactly two original pinned Codex processes')
    for (const identity of identities.values())
      assert(live.some((row) => row.pid === identity.pid && row.startTicks === identity.startTicks))
    return {
      inventories: observed,
      nativeIdentities: live.map(({ pid, startTicks }) => ({ pid, startTicks })),
    }
  }
  const stopBoth = async () => {
    const live = vaults.filter((vault) => sessions.has(vault.remote))
    const outcomes = await Promise.allSettled(
      live.map((vault) => cap(vault.remote, 'stop', { id: sessions.get(vault.remote) })),
    )
    const failures = outcomes.filter((entry) => entry.status === 'rejected' || !entry.value?.ok)
    if (failures.length)
      throw new AggregateError(
        failures.map(
          (entry) => entry.reason ?? new Error(entry.value?.message ?? 'agent.stop refused'),
        ),
        'Both competing sessions must stop',
      )
  }
  result.provider = 'codex'
  result.scenario = 'codex-inbox-competing'
  result.capture = { frames: [] }
  result.cleanup = { confirmed: false, stopAttempts: [] }
  let primary
  try {
    assert.equal(native.provider, 'codex')
    await page.call('Page.enable')
    await page.call('Page.bringToFront')
    await selected('alpha')
    for (const vault of vaults) {
      if (vault.remote === beta.remote) {
        await switchVault(currentVault, 'beta')
        currentVault = 'beta'
      }
      await evaluate(
        `(() => { window.__productionInboxObservation?.unsubscribe?.(); (${observeAgent.toString()})(${JSON.stringify(vault.remote)}); })()`,
      )
      await click(
        '[data-agents-sidebar] section[aria-label="Sessions"] button:is([aria-label="Inbox"], [aria-label^="Inbox,"])',
      )
      await wait('Inbox surface', () =>
        evaluate('!!document.querySelector(`[data-agents-main="inbox"]`)?.checkVisibility()'),
      )
      const inventories = await cap(vault.remote, 'sessions')
      assert.deepEqual(inventories, [])
      await click('[data-agents-main="inbox"] button', 'New session')
      const session = await wait(`actual ${vault.remote} session`, async () =>
        (await cap(vault.remote, 'sessions')).find(
          (entry) => entry.provider === 'codex' && !entry.closed,
        ),
      )
      sessions.set(vault.remote, session.id)
      const terminal = await wait(`terminal launched for ${session.id}`, async () =>
        (await cap(vault.remote, 'terminals')).find((entry) => entry.launchedFor === session.id),
      )
      terminals.set(vault.remote, terminal.id)
      const events = await wait(`public agent events for ${vault.remote}`, async () => {
        const seen = await evaluate('window.__productionInboxObservation?.seen')
        return seen?.sessions.includes(session.id) && seen.terminals.includes(terminal.id)
          ? seen
          : null
      })
      await visibleTarget(terminal.id)
      const prompt = await wait(`native Codex trust prompt in ${vault.remote}`, async () => {
        const rows = await evaluate(
          `[...document.querySelectorAll(${JSON.stringify(`[data-session-terminal="${terminal.id}"] .xterm-rows > div`)})].map(e=>e.textContent).join(' ')`,
        )
        const text = squash(rows)
        return text.includes('Trust this folder?') &&
          /1\. Trust and continue/u.test(text) &&
          /2\. Quit/u.test(text)
          ? text
          : null
      })
      const process = await wait(`pinned Codex process for ${vault.remote}`, async () =>
        (await processes()).find(
          (row) =>
            row.HOLI_AGENT_SESSION === session.id &&
            row.HOLI_AGENT_VAULT_ROOT === vault.clone &&
            row.CODEX_HOME === native.config,
        ),
      )
      assert.equal(process.executable, native.executable)
      assert.equal(process.cwd, await realpath(vault.clone))
      assert.equal(process.HOLI_AGENT_VAULT_ROOT, await realpath(vault.clone))
      assert.equal(
        verifyCodexTuiProvenance(native.installation).executableSha256,
        native.provenance.executableSha256,
      )
      assert.equal(
        process.networkNamespace,
        await (await import('node:fs/promises')).readlink('/proc/self/ns/net'),
      )
      assert.equal(process.group, process.pid)
      assert.equal(process.sid, process.pid)
      assert(process.tty && /^\/dev\/pts\/\d+$/.test(process.stdin))
      const parentChain = []
      let ancestorPid = process.ppid
      for (let depth = 0; depth < 16 && ancestorPid > 1; depth += 1) {
        const stat = await readFile(`/proc/${ancestorPid}/stat`, 'utf8')
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
        parentChain.push({
          pid: ancestorPid,
          ppid: Number(fields[1]),
          startTicks: fields[19],
          executable: await readlink(`/proc/${ancestorPid}/exe`),
        })
        if (ancestorPid === mainPid) break
        ancestorPid = Number(fields[1])
      }
      assert(
        parentChain.some(({ pid }) => pid === mainPid),
        'Native process ancestry does not reach the owned Electron process',
      )
      const identity = {
        ...process,
        executableSha256: native.provenance.executableSha256,
        parentChain,
      }
      assert.equal(identity.executableSha256, native.provenance.executableSha256)
      identities.set(vault.remote, identity)
      result.sessions ??= []
      result.sessions.push({
        remote: vault.remote,
        sessionId: session.id,
        terminalId: terminal.id,
        nativeIdentity: identity,
        events: { sessions: events.sessions, terminals: events.terminals },
        prompt,
      })
      await capture(`${vault.remote.endsWith('/alpha') ? 'alpha' : 'beta'}-native-prompt`)
    }
    await assertBoth()
    const names = new Map()
    for (const vault of vaults) {
      const title = `Competing ${randomUUID()}`
      names.set(vault.remote, title)
      const descriptor = await scopedLauncher(profile.profile, vault.remote, bridgePort)
      const line = `Driver-originated navigation notice ${randomUUID()}`
      const sent = await run(
        policyExecutable,
        [
          String(bridgePort),
          descriptor.entry,
          'agent',
          'notify',
          title,
          line,
          '--session',
          sessions.get(vault.remote),
        ],
        {
          cwd: vault.clone,
          env: profile.env,
          signal,
          timeoutMs: 10000,
          label: 'owned vault CLI notice',
        },
      )
      assert.match(sent.stdout.trim(), /^(notified|added to the inbox)$/)
      const inbox = await wait(`private notice in ${vault.remote}`, async () => {
        const { entries } = await cap(vault.remote, 'inbox')
        const rows = entries.filter(
          (entry) => entry.title === title && entry.session === sessions.get(vault.remote),
        )
        return rows.length === 1 ? rows[0] : null
      })
      const notice = { title, line, origin: 'driver', id: inbox.id }
      notices.set(vault.remote, { ...notice, remote: vault.remote })
      result.sessions.find((entry) => entry.remote === vault.remote).notice = notice
    }
    const alphaNoteTitle = `Alpha note ${randomUUID()}`
    const alphaCli = await scopedLauncher(profile.profile, alpha.remote, bridgePort)
    const alphaNoteLine = 'Driver-originated alpha note selection'
    const alphaNote = await run(
      policyExecutable,
      [
        String(bridgePort),
        alphaCli.entry,
        'agent',
        'notify',
        alphaNoteTitle,
        alphaNoteLine,
        '--path',
        alpha.notePath,
        '--session',
        sessions.get(alpha.remote),
      ],
      {
        cwd: alpha.clone,
        env: profile.env,
        signal,
        timeoutMs: 10000,
        label: 'owned vault alpha note notice',
      },
    )
    assert.match(alphaNote.stdout.trim(), /^(notified|added to the inbox)$/)
    const alphaNoteEntry = await wait('alpha note notice persisted', async () => {
      const { entries } = await cap(alpha.remote, 'inbox')
      const rows = entries.filter(
        (entry) =>
          entry.title === alphaNoteTitle &&
          entry.path === alpha.notePath &&
          entry.session === sessions.get(alpha.remote),
      )
      return rows.length === 1 ? rows[0] : null
    })
    const alphaNoteNotice = {
      title: alphaNoteTitle,
      line: alphaNoteLine,
      path: alpha.notePath,
      id: alphaNoteEntry.id,
      origin: 'driver',
    }
    notices.set(`${alpha.remote}:note`, { ...alphaNoteNotice, remote: alpha.remote })
    await switchInbox(alpha.remote, names.get(alpha.remote))
    await visibleTarget(terminals.get(alpha.remote))
    await assertBoth()
    await capture('newer-alpha-target')
    const holdAttachment = async (remote, title) => {
      const targetVault = remote === alpha.remote ? 'alpha' : 'beta'
      await switchInbox(remote, null)
      await switchVault(targetVault, targetVault === 'alpha' ? 'beta' : 'alpha')
      currentVault = targetVault === 'alpha' ? 'beta' : 'alpha'
      const inventoryToken = await navigationDelay.arm({ remote, operation: 'agent.terminals' })
      gates.push(inventoryToken)
      const attachToken = await navigationDelay.arm({
        remote,
        operation: 'agent.open',
        sessionId: sessions.get(remote),
      })
      gates.push(attachToken)
      await switchInbox(remote, title)
      const inventoryHeld = await navigationDelay.waitHeld(inventoryToken)
      const attachHeld = await navigationDelay.waitHeld(attachToken)
      await navigationDelay.release(inventoryToken)
      gates.splice(gates.indexOf(inventoryToken), 1)
      result.navigationCases ??= []
      const caseEvidence = {
        remote,
        held: [inventoryHeld, attachHeld].map(
          ({ remote: heldRemote, operation, sessionId, terminalId }) => ({
            remote: heldRemote,
            operation,
            sessionId,
            terminalId,
          }),
        ),
      }
      result.navigationCases.push(caseEvidence)
      return { token: attachToken, evidence: caseEvidence }
    }
    const firstAlpha = await holdAttachment(alpha.remote, names.get(alpha.remote))
    await onNativeReady?.({
      sessions: [...sessions.values()],
      terminals: [...terminals.values()],
      identities: [...identities.values()],
      heldResponse: firstAlpha.token,
    })
    signal.throwIfAborted()
    await switchInbox(beta.remote, names.get(beta.remote))
    await visibleTarget(terminals.get(beta.remote))
    await capture('newer-beta-while-alpha-held')
    await navigationDelay.release(firstAlpha.token)
    gates.splice(gates.indexOf(firstAlpha.token), 1)
    await visibleTarget(terminals.get(beta.remote))
    await selected('beta')
    Object.assign(firstAlpha.evidence, {
      name: 'older-alpha-released-while-beta-selected',
      selectedRemote: beta.remote,
      terminalId: terminals.get(beta.remote),
      verified: await assertBoth(),
    })
    await capture('older-alpha-released-while-beta-selected')

    const secondAlpha = await holdAttachment(alpha.remote, names.get(alpha.remote))
    await switchInbox(beta.remote, names.get(beta.remote))
    await visibleTarget(terminals.get(beta.remote))
    await switchInbox(alpha.remote, null)
    await click('li[data-inbox-entry] > button', alphaNoteTitle)
    await visibleNote()
    await click('.tiptap[contenteditable="true"]')
    await visibleNote(true)
    await capture('explicit-alpha-note-while-stale-alpha-held')
    await navigationDelay.release(secondAlpha.token)
    gates.splice(gates.indexOf(secondAlpha.token), 1)
    await visibleNote(true)
    await selected('alpha')
    Object.assign(secondAlpha.evidence, {
      name: 'explicit-alpha-note-after-stale-release',
      selectedRemote: alpha.remote,
      path: alpha.notePath,
      verified: await assertBoth(),
    })
    await capture('explicit-alpha-note-after-stale-release')
    await switchInbox(alpha.remote, names.get(alpha.remote))
    await visibleTarget(terminals.get(alpha.remote))
    await assertBoth()
    await capture('fresh-alpha-retry-after-alpha-stale-result')

    const delayedBeta = await holdAttachment(beta.remote, names.get(beta.remote))
    await switchInbox(alpha.remote, names.get(alpha.remote))
    await visibleTarget(terminals.get(alpha.remote))
    await navigationDelay.release(delayedBeta.token)
    gates.splice(gates.indexOf(delayedBeta.token), 1)
    await visibleTarget(terminals.get(alpha.remote))
    await selected('alpha')
    Object.assign(delayedBeta.evidence, {
      name: 'reverse-stale-beta-released-while-alpha-selected',
      selectedRemote: alpha.remote,
      terminalId: terminals.get(alpha.remote),
      verified: await assertBoth(),
    })
    await capture('reverse-stale-beta-released-while-alpha-selected')
    try {
      await encodeScreencast(recordingFrames, {
        root,
        evidence,
        filename: 'codex-competing-navigation.webm',
      })
      result.capture.video = 'codex-competing-navigation.webm'
    } catch (error) {
      result.capture.videoError = error.message.slice(0, 1000)
    }
  } catch (error) {
    primary = error
  } finally {
    for (const token of gates) {
      try {
        await navigationDelay?.release(token)
      } catch {}
    }
    try {
      for (const vault of vaults) {
        const live = (await cap(vault.remote, 'sessions')).filter((session) => !session.closed)
        for (const session of live) {
          sessions.set(vault.remote, session.id)
          const terminal = (await cap(vault.remote, 'terminals')).find(
            ({ launchedFor }) => launchedFor === session.id,
          )
          if (terminal) terminals.set(vault.remote, terminal.id)
        }
      }
      if (sessions.size) await stopBoth()
      result.cleanup.stopAttempts = [...sessions.entries()].map(([remote, id]) => ({ remote, id }))
      const deadline = performance.now() + waitMs
      await ui.untilDeadline(
        async () => {
          const inventory = await Promise.all(
            vaults.map(async (vault) => [
              await cap(vault.remote, 'sessions'),
              await cap(vault.remote, 'terminals'),
            ]),
          )
          const nativeRows = await processes()
          const pty = await Promise.all(
            [...identities.values()].map(({ sid }) => listPtySession(sid)),
          )
          return inventory.every(([s, t]) => !s.length && !t.length) &&
            nativeRows.length === 0 &&
            pty.every((rows) => rows.length === 0)
            ? true
            : null
        },
        deadline,
        'both competing Codex sessions, processes, and PTYs drain',
      )
      assert.equal(
        verifyCodexTuiProvenance(native.installation).executableSha256,
        native.provenance.executableSha256,
      )
      result.cleanup.confirmed = true
    } catch (error) {
      result.cleanup.error = error.message
      primary ??= error
    }
  }
  if (primary) throw primary
}
