import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

const remotes = ['fixture/codex-links', 'fixture/codex-links-other']
const url = 'https://example.invalid/fixture'

const nativeIdentity = (pid) => {
  assert(Number.isSafeInteger(pid) && pid > 1, 'Native owner PID missing')
  const result = spawnSync('/bin/ps', ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  })
  assert.equal(result.status, 0, 'Retained native owner disappeared')
  const match = result.stdout
    .trim()
    .match(
      /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
    )
  assert(match, 'Native owner identity unavailable')
  return {
    pid,
    ppid: Number(match[1]),
    pgid: Number(match[2]),
    start: match[3],
    command: match[4],
    alive: true,
  }
}

const ready = (context) =>
  context?.registered === true &&
  context.snapshot.native.length === 1 &&
  context.snapshot.native[0].fixtureConsents.length === 2 &&
  !context.snapshot.native[0].receipt &&
  !context.snapshot.native[0].failure &&
  context.snapshot.consumed.some((event) => event.admitted) &&
  context.output.includes(url)

const retainedOwners = (current) =>
  remotes.map((remote) => {
    const context = current.contexts.findLast((context) => context.remote === remote)
    assert(ready(context), 'Both original native contexts must remain ready')
    return {
      remote,
      sessionId: context.sessionId,
      terminalId: context.terminalId,
      registered: context.registered,
      physicalIds: context.physicalIds.map((physical) => ({
        ...physical,
        receipt: physical.receipt ?? null,
      })),
      native: nativeIdentity(context.nativePids[0]),
      writes: context.writes,
      ready: true,
    }
  })

export async function runVaultNavigation({
  page,
  request,
  proof,
  controls,
  until,
  hints,
  cancel,
  snapshot,
  geometry,
  cancelWhenNativeReady,
}) {
  let previousCommit = 0
  let previousMainCommit = 0
  const commit = async (native, path, theme) => {
    await controls({ native, path, theme, visible: true, account: 'isolated-native-fixture' })
    const current = await until(async (current) => {
      const state = await page.evaluate(() => window.codexHintFixtureState())
      const presentation = state.presentation
      return (
        presentation?.epoch > previousCommit &&
        current.presentation?.epoch > previousMainCommit &&
        current.presentation.live &&
        ['remote', 'sessionId', 'terminalId'].every(
          (field) =>
            presentation[field] === native[field] && current.presentation[field] === native[field],
        ) &&
        presentation.path === path &&
        presentation.theme === theme &&
        presentation.visible &&
        presentation.account === 'isolated-native-fixture' &&
        (await page
          .locator('[data-session-terminal]')
          .evaluateAll((nodes) =>
            nodes.length === 1 ? nodes[0].getAttribute('data-session-terminal') : null,
          )) === native.terminalId &&
        (path !== 'agents' ||
          (await page.locator('[data-agents-main="session"] [data-session-terminal]').count()) ===
            1)
      )
    }, 'committed exact retained vault presentation')
    const state = await page.evaluate(() => window.codexHintFixtureState())
    const terminal = state.terminals.find((terminal) => terminal.id === native.terminalId)
    assert.equal(terminal?.launchedFor, native.sessionId)
    assert.equal(
      state.sessions.find((session) => session.id === native.sessionId)?.provider,
      'codex',
    )
    previousCommit = state.presentation.epoch
    previousMainCommit = current.presentation.epoch
  }
  const readiness = []
  for (const remote of remotes) {
    const native = await request('fixture.start', { ...geometry, mode: 'success', remote })
    await commit(native, 'surface', 'light')
    await until(
      (current) => ready(current.contexts.findLast((context) => context.remote === remote)),
      'native retained vault ready',
    )
    await snapshot(remote === remotes[0] ? 'vault-a-native-ready' : 'vault-b-native-ready')
    const current = await proof()
    const state = await page.evaluate(() => window.codexHintFixtureState())
    readiness.push({
      ready: ready(current.contexts.findLast((context) => context.remote === remote)),
      presentation: state.presentation,
      mainPresentation: current.presentation,
      displayedTerminalId: await page
        .locator('[data-session-terminal]')
        .getAttribute('data-session-terminal'),
      selectedSessionId: state.presentation.sessionId,
    })
  }
  const owners = retainedOwners(await proof())
  if (cancelWhenNativeReady) return { owners, readiness, receipts: [], cancelled: true }
  const receipts = []
  for (const path of ['surface', 'agents']) {
    for (const theme of ['light', 'dark']) {
      await commit(await request('fixture.present', { remote: remotes[0] }), path, theme)
      const oldLabel = await hints()
      assert(
        await page.evaluate(() => window.codexHintRemember()),
        'Actual A hint could not be remembered',
      )
      const baseline = await proof()
      const startingOpened = baseline.opened.length
      const beforeOwners = retainedOwners(baseline)
      assert.deepEqual(
        beforeOwners.map(({ writes, ...owner }) => owner),
        owners.map(({ writes, ...owner }) => owner),
      )
      const observe = async (stage, staleAccepted, freshDiscovered = false) => {
        const current = await proof()
        const state = await page.evaluate(() => window.codexHintFixtureState())
        const observedOwners = retainedOwners(current)
        const displayedTerminalId = await page
          .locator('[data-session-terminal]')
          .getAttribute('data-session-terminal')
        const displayedTerminal = state.terminals.find(
          (terminal) => terminal.id === displayedTerminalId,
        )
        const selectedSession = state.sessions.find(
          (session) => session.id === displayedTerminal?.launchedFor,
        )
        const target = freshDiscovered
          ? state.targets.find((target) => target.adapter && target.label === url)
          : null
        if (freshDiscovered)
          assert(target, 'Fresh A URL was not discovered on the displayed native terminal')
        assert.deepEqual(
          observedOwners,
          beforeOwners,
          'Navigation or hint input changed an original native owner or its writes',
        )
        assert.deepEqual(
          current.writes,
          baseline.writes,
          'Hint keys leaked to a retained native PTY',
        )
        return {
          stage,
          owners: observedOwners,
          presentation: state.presentation,
          mainPresentation: current.presentation,
          displayedTerminalId,
          selectedSessionId: selectedSession?.id,
          staleAccepted,
          freshDiscovered: Boolean(target),
          freshUrl: target?.label ?? null,
          opened: current.opened.slice(startingOpened),
          writesBefore: baseline.writes,
          writes: current.writes,
        }
      }
      const rejectRemembered = async () => {
        const accepted = await page.evaluate(() => window.codexHintActivateRemembered())
        assert.equal(accepted, false, 'Old A hint regained authority')
        return accepted
      }
      const stages = [await observe('initial-a', null)]
      await commit(await request('fixture.present', { remote: remotes[1] }), path, theme)
      await page.locator('#host-focus').focus()
      await page.keyboard.type(oldLabel)
      const rejectedB = await rejectRemembered()
      await snapshot('vault-' + path + '-' + theme + '-rejected-b')
      stages.push(await observe('rejected-b', rejectedB))
      await cancel()
      await commit(await request('fixture.present', { remote: remotes[0] }), path, theme)
      await page.locator('#host-focus').focus()
      await page.keyboard.type(oldLabel)
      stages.push(await observe('rejected-restored-a', await rejectRemembered()))
      await cancel()
      const fresh = await hints()
      stages.push(await observe('rejected-after-fresh-discovery', await rejectRemembered(), true))
      await snapshot('vault-' + path + '-' + theme + '-restored-fresh-a')
      await page.keyboard.type(fresh)
      await until(
        (current) => current.opened.length === startingOpened + 1,
        'fresh original A URL opens exactly once',
      )
      assert.equal((await proof()).opened.at(-1), url)
      await snapshot('vault-' + path + '-' + theme + '-fresh-activation')
      stages.push(await observe('fresh-activation', await rejectRemembered(), true))
      receipts.push({ path, theme, action: 'vault-a-b-a-fresh-activation', status: 'pass', stages })
      await cancel()
    }
  }
  return { owners, readiness, receipts, cancelled: false }
}
