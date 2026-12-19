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

const retainedOwners = (current, selectedRemotes = remotes, isReady = ready, ownerEvidence) =>
  selectedRemotes.map((remote) => {
    const context = current.contexts.findLast((context) => context.remote === remote)
    assert(isReady(context), 'Both original native contexts must remain ready')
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
      ...(ownerEvidence?.(context) ?? {}),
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
  adapter,
}) {
  const selectedRemotes = adapter?.remotes ?? remotes
  const isReady = adapter?.ready ?? ready
  const fixtureState = () =>
    page.evaluate((name) => window[name](), adapter?.state ?? 'codexHintFixtureState')
  const remember = () =>
    page.evaluate((name) => window[name](), adapter?.remember ?? 'codexHintRemember')
  const activateRemembered = () =>
    page.evaluate(
      (name) => window[name](),
      adapter?.activateRemembered ?? 'codexHintActivateRemembered',
    )
  const ownersFor = (current) =>
    retainedOwners(current, selectedRemotes, isReady, adapter?.ownerEvidence)
  const writesAtAdmission = (await proof()).writes
  let previousCommit = 0
  let previousMainCommit = 0
  let committed
  const commit = async (native, path, theme) => {
    await controls({ native, path, theme, visible: true, account: 'isolated-native-fixture' })
    const current = await until(async (current) => {
      const state = await fixtureState()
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
    const state = await fixtureState()
    const terminal = state.terminals.find((terminal) => terminal.id === native.terminalId)
    assert.equal(terminal?.launchedFor, native.sessionId)
    assert.equal(
      state.sessions.find((session) => session.id === native.sessionId)?.provider,
      adapter?.provider ?? 'codex',
    )
    previousCommit = state.presentation.epoch
    previousMainCommit = current.presentation.epoch
    await settle()
    committed = await request('fixture.navigationCommit', {
      rendererEpoch: state.presentation.epoch,
    })
  }
  const settle = async () => {
    await page.locator('#host-focus').focus()
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    let last
    let stableSince = Date.now()
    await until(async (current) => {
      const state = await fixtureState()
      const target = state.targets.find((target) => target.adapter && target.label === url)
      const signature = JSON.stringify([current.writes, current.offset, target?.token])
      const stable = signature === last
      if (!stable) stableSince = Date.now()
      last = signature
      return (
        stable &&
        Date.now() - stableSince >= (adapter?.settleQuietMs ?? 0) &&
        target &&
        current.writes.every((write) => write.applied)
      )
    }, 'committed native replay and protocol settlement')
  }
  const rendererOutput = async (current, optional = false) => {
    const state = await fixtureState()
    const target = state.targets.find((target) => target.adapter && target.label === url)
    if (optional && !target) return null
    assert(target && typeof target.token === 'string', 'Displayed production native hint missing')
    const revision = Number(target.token.split(':')[0])
    assert(Number.isSafeInteger(revision) && revision >= 0)
    const { mirror, ...binding } = current.presentation
    return {
      binding,
      token: target.token,
      revision,
      nativeBytes: current.offset,
      deliveryOrder: current.deliveries.at(-1)?.order ?? 0,
    }
  }
  const readiness = []
  for (const remote of selectedRemotes) {
    const native = await request('fixture.start', { ...geometry, mode: 'success', remote })
    await commit(native, 'surface', 'light')
    await until(
      (current) => isReady(current.contexts.findLast((context) => context.remote === remote)),
      'native retained vault ready',
    )
    await snapshot(remote === selectedRemotes[0] ? 'vault-a-native-ready' : 'vault-b-native-ready')
    const current = await proof()
    const state = await fixtureState()
    readiness.push({
      ready: isReady(current.contexts.findLast((context) => context.remote === remote)),
      presentation: state.presentation,
      mainPresentation: current.presentation,
      displayedTerminalId: await page
        .locator('[data-session-terminal]')
        .getAttribute('data-session-terminal'),
      selectedSessionId: state.presentation.sessionId,
    })
  }
  const owners = ownersFor(await proof())
  if (cancelWhenNativeReady)
    return { owners, readiness, writesAtAdmission, receipts: [], cancelled: true }
  const receipts = []
  let priorRecordedWrites = writesAtAdmission
  for (const path of ['surface', 'agents']) {
    for (const theme of ['light', 'dark']) {
      await commit(await request('fixture.present', { remote: selectedRemotes[0] }), path, theme)
      const baseline = await proof()
      baseline.actionBoundary = await request('fixture.hintBoundary')
      const startingOpened = baseline.opened.length
      let previousWrites = priorRecordedWrites
      const beforeOwners = ownersFor(baseline)
      const identity = ({ writes, ...owner }) => owner
      assert.deepEqual(beforeOwners.map(identity), owners.map(identity))
      const observe = async (stage, before, staleAccepted, freshDiscovered = false) => {
        const actionAfter = await request('fixture.hintBoundary')
        const current = await proof()
        const state = await fixtureState()
        const observedOwners = ownersFor(current)
        const actionOwners = ownersFor(before)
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
          observedOwners.map(identity),
          beforeOwners.map(identity),
          'Navigation changed an original physical native owner',
        )
        assert.deepEqual(
          observedOwners,
          actionOwners,
          'Hint action changed a retained owner or its writes',
        )
        assert.deepEqual(current.writes, before.writes, 'Hint keys leaked to a retained native PTY')
        assert.deepEqual(
          before.writes.slice(0, previousWrites.length),
          previousWrites,
          'Recorded writes were lost or changed',
        )
        const navigationWrites = before.writes.slice(previousWrites.length)
        previousWrites = current.writes
        return {
          stage,
          owners: observedOwners,
          ownersBefore: actionOwners,
          presentation: state.presentation,
          mainPresentation: current.presentation,
          commit: committed,
          actionBefore: before.actionBoundary,
          actionAfter,
          displayedTerminalId,
          selectedSessionId: selectedSession?.id,
          staleAccepted,
          freshDiscovered: Boolean(target),
          freshUrl: target?.label ?? null,
          opened: current.opened.slice(startingOpened),
          writesBefore: before.writes,
          writes: current.writes,
          navigationWrites,
          protocolReplays: current.protocolReplays,
        }
      }
      const rejectRemembered = async () => {
        const accepted = await activateRemembered()
        assert.equal(accepted, false, 'Old A hint regained authority')
        return accepted
      }
      const oldLabel = await hints()
      assert(await remember(), 'Actual A hint could not be remembered')
      const stages = [await observe('initial-a', baseline, null)]
      const captured = await request('fixture.holdAttachment')
      await commit(await request('fixture.present', { remote: selectedRemotes[1] }), path, theme)
      const beforeB = await proof()
      beforeB.actionBoundary = await request('fixture.hintBoundary')
      await page.keyboard.type(oldLabel)
      const rejectedB = await rejectRemembered()
      stages.push(await observe('rejected-b', beforeB, rejectedB))
      await snapshot('vault-' + path + '-' + theme + '-rejected-b')
      await cancel()
      await commit(await request('fixture.present', { remote: selectedRemotes[0] }), path, theme)
      const beforeRestored = await proof()
      beforeRestored.actionBoundary = await request('fixture.hintBoundary')
      await page.keyboard.type(oldLabel)
      stages.push(await observe('rejected-restored-a', beforeRestored, await rejectRemembered()))
      await cancel()
      const delayedAttachment = await request('fixture.releaseAttachment', { id: captured.id })
      assert.equal(delayedAttachment.leaseLiveAtRelease, false)
      assert.equal(delayedAttachment.staleRefused, true)
      assert.equal(delayedAttachment.detached, true)
      assert.deepEqual(
        delayedAttachment.currentBefore,
        delayedAttachment.currentAfter,
        'Old A disposal changed the restored binding',
      )
      await settle()
      const beforeOutput = await rendererOutput(await proof())
      await request('fixture.redraw')
      const recovered = await until(async (current) => {
        const output = await rendererOutput(current, true)
        return (
          output &&
          output.revision > beforeOutput.revision &&
          output.nativeBytes > beforeOutput.nativeBytes &&
          current.deliveries.some(
            (delivery) =>
              delivery.order > delayedAttachment.disposed.order &&
              delivery.epoch === beforeOutput.binding.epoch,
          ) &&
          (await fixtureState()).rendererDeliveries.some(
            (delivery) =>
              delivery.order > delayedAttachment.disposed.order &&
              delivery.invalidatedDuringDispatch &&
              typeof delivery.afterToken === 'string' &&
              Number(delivery.afterToken.split(':')[0]) > beforeOutput.revision,
          )
        )
      }, 'real restored native output advances the production renderer hint generation')
      await settle()
      const recoveryProof = await proof()
      const deliveryOrders = new Set(recoveryProof.deliveries.map((delivery) => delivery.order))
      const rendererDeliveries = (await fixtureState()).rendererDeliveries.filter(
        (delivery) =>
          delivery.order > recovered.redraws.at(-1).order && deliveryOrders.has(delivery.order),
      )
      const recovery = {
        before: beforeOutput,
        after: await rendererOutput(recoveryProof),
        probe: recovered.redraws.at(-1),
        deliveries: recoveryProof.deliveries.filter(
          (delivery) => delivery.order > recovered.redraws.at(-1).order,
        ),
        rendererDeliveries,
      }
      assert.deepEqual(recovery.before.binding, recovery.after.binding)
      const beforeDiscovery = await proof()
      beforeDiscovery.actionBoundary = await request('fixture.hintBoundary')
      const fresh = await hints()
      stages.push(
        await observe(
          'rejected-after-fresh-discovery',
          beforeDiscovery,
          await rejectRemembered(),
          true,
        ),
      )
      await snapshot('vault-' + path + '-' + theme + '-restored-fresh-a')
      const beforeActivation = await proof()
      beforeActivation.actionBoundary = await request('fixture.hintBoundary')
      await page.keyboard.type(fresh)
      await until(
        (current) => current.opened.length === startingOpened + 1,
        'fresh original A URL opens exactly once',
      )
      assert.equal((await proof()).opened.at(-1), url)
      stages.push(
        await observe('fresh-activation', beforeActivation, await rejectRemembered(), true),
      )
      await snapshot('vault-' + path + '-' + theme + '-fresh-activation')
      receipts.push({
        path,
        theme,
        action: 'vault-a-b-a-fresh-activation',
        status: 'pass',
        stages,
        delayedAttachment,
        recovery,
      })
      priorRecordedWrites = stages.at(-1).writes
      await cancel()
    }
  }
  return { owners, readiness, writesAtAdmission, receipts, cancelled: false }
}
