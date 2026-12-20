import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export function createFixturePresentationOwnership() {
  let selected = null
  let epoch = 0
  return {
    select(remote) {
      selected = remote
      epoch++
    },
    lease(remote) {
      const captured = epoch
      return () => selected !== null && selected === remote && captured === epoch
    },
  }
}

export function assertNativePromptSafe(text, { bash = false } = {}) {
  assert.equal(typeof text, 'string')
  if (
    /quick safety check|yes,? i trust this folder|use this api key|select login method|sign in to|login with|oauth|enter.*api key/i.test(
      text,
    )
  )
    throw new Error('Unexpected native setup/auth prompt; no input is authorized')
  const approval =
    /do you want to proceed|allow this command|enter to confirm|^\s*❯\s*(?:(?:\d+[.)]\s*)?(?:yes|no)\b|\d+[.)]\s)/im.test(
      text,
    )
  if (approval && !(bash && /Bash/i.test(text) && /printf holi-fixture/.test(text)))
    throw new Error('Unexpected native permission prompt; no input is authorized')
  return approval
}

export function assertCancelledBash(requests) {
  const results = requests
    .flatMap((request) => request.body?.messages ?? [])
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((block) => block?.type === 'tool_result' && block.tool_use_id === 'fixture_bash_1')
  assert(results.length > 0, 'No native Bash cancellation result reached the loopback model')
  assert(
    results.every(
      (result) =>
        result.is_error === true &&
        /reject|cancel|denied|did not|doesn.t want|does not want/i.test(
          JSON.stringify(result.content),
        ),
    ),
    'Bash was not positively refused by the native permission system',
  )
  assert(!results.some((result) => result.content === 'holi-fixture'), 'Bash command executed')
}

function nativeEditor(state, expected) {
  const lines = state.lines ?? []
  const row = lines.findLastIndex((line) => /^\s*❯/.test(line))
  return (
    row > 0 &&
    /^[─━-]{10,}/.test(lines[row - 1].trim()) &&
    lines.slice(row + 1).some((line) => /^[─━-]{10,}\s*$/.test(line.trim())) &&
    /\? for shortcuts|esc to interrupt|ctrl\+c to interrupt|auto mode on \(shift\+tab to cycle\)/i.test(
      state.text,
    ) &&
    (expected === undefined || lines[row].replace(/^\s*❯\s?/, '').trimEnd() === expected)
  )
}

export function physicalIdentity(owner) {
  const identity = {
    sessionId: owner?.sessionId,
    terminalId: owner?.terminalId,
    pid: owner?.pid,
    started: owner?.started,
  }
  assert(
    typeof identity.sessionId === 'string' &&
      identity.sessionId.length > 0 &&
      typeof identity.terminalId === 'string' &&
      identity.terminalId.length > 0 &&
      Number.isInteger(identity.pid) &&
      identity.pid > 0 &&
      typeof identity.started === 'string' &&
      identity.started.length > 0,
    'Physical terminal identity is incomplete',
  )
  return identity
}

function assertVaultOwners(owners) {
  assert(Array.isArray(owners) && owners.length === 2, 'Both live vault owners are required')
  for (const owner of owners) {
    assert(
      typeof owner.remote === 'string' && owner.remote.startsWith('fixture/'),
      'Invalid vault owner remote',
    )
    assert(
      typeof owner.sessionId === 'string' &&
        owner.sessionId &&
        typeof owner.terminalId === 'string' &&
        owner.terminalId &&
        Number.isInteger(owner.pid) &&
        owner.pid > 0 &&
        typeof owner.started === 'string' &&
        owner.started,
      'Live physical vault owner is absent',
    )
  }
  for (const field of ['remote', 'sessionId', 'terminalId', 'pid'])
    assert.notEqual(owners[0][field], owners[1][field], 'Vaults must have distinct physical owners')
}

function assertVaultState(state, remote, initial) {
  assert.equal(state.displayedRemote, remote, 'Vault display did not commit')
  assert.equal(state.displayedLogin, 'synthetic-fixture-A', 'Vault selection changed account')
  assertVaultOwners(state.owners)
  const sorted = (owners) => [...owners].sort((a, b) => a.remote.localeCompare(b.remote))
  assert.deepEqual(
    sorted(state.owners),
    sorted(initial.owners),
    'Vault selection changed physical owners',
  )
  assert.deepEqual(
    state.identity,
    physicalIdentity(initial.owners.find((owner) => owner.remote === remote)),
    'Displayed vault has wrong native identity',
  )
  assert.deepEqual(state.opened, initial.opened, 'Vault selection opened an unrelated URL')
  assert.equal(state.inputCount, initial.inputCount, 'Vault hint leaked to PTY')
}

async function captureCurrentLinkHints(
  driver,
  { initial, target, stage, label, readinessRetirements, rejectRemembered = false },
) {
  let preparation
  let freshState
  let freshTarget
  await driver.wait(label, async () => {
    if (!preparation) {
      preparation = await driver.state()
      assertVaultState(preparation, initial.displayedRemote, initial)
      assert(Number.isSafeInteger(preparation.outputBytes), 'Native output offset is absent')
      await driver.hints('terminal')
    }
    let current = await driver.state()
    assertVaultState(current, initial.displayedRemote, initial)
    if (current.outputBytes === preparation.outputBytes) {
      if (current.hints.length !== 2) return false
      const presented = current.hints
      const discovered = presented.find((hint) => hint.target === target && hint.key)
      assert(discovered, 'Did not discover a fresh current link target')
      if (rejectRemembered)
        assert.equal(
          await driver.activateRememberedHint(),
          false,
          'Fresh discovery revived stale vault hint',
        )
      await driver.capture(stage)
      current = await driver.state()
      if (current.outputBytes === preparation.outputBytes) {
        assertVaultState(current, initial.displayedRemote, initial)
        assert.deepEqual(current.hints, presented, 'Fresh hints changed without output')
        freshState = current
        freshTarget = discovered
        return true
      }
    }
    assert(
      current.outputBytes > preparation.outputBytes,
      'Native output generation did not advance',
    )
    assert.equal(
      await driver.activateRememberedHint(),
      false,
      'Readiness redraw revived the retained stale target',
    )
    const rejected = await driver.state()
    assertVaultState(rejected, initial.displayedRemote, initial)
    const retirement = {
      beforeOutputBytes: preparation.outputBytes,
      afterOutputBytes: rejected.outputBytes,
      staleRejected: true,
    }
    readinessRetirements.push(retirement)
    await driver.readinessRetired?.(retirement)
    await driver.clearHints()
    preparation = undefined
    return false
  })
  return { state: freshState, target: freshTarget }
}

function assertVaultEvidence(vault, account, matchesOwner) {
  assert(vault, 'Complete vault evidence is required')
  assertVaultOwners(vault.initialOwners)
  assert.equal(vault.original, 'https://example.invalid/holi-1169-recovery')
  assert(
    Array.isArray(vault.initialOpened) &&
      Number.isInteger(vault.initialInputCount) &&
      vault.initialInputCount >= 0,
  )
  assert(matchesOwner(vault.initialIdentity), 'Initial vault owner differs from native owner')
  assert.deepEqual(
    vault.initialOpened,
    account.activation.opened,
    'Vault segment did not follow account recovery',
  )
  assert.equal(vault.initialInputCount, account.activation.inputCount)
  const initial = {
    owners: vault.initialOwners,
    opened: vault.initialOpened,
    inputCount: vault.initialInputCount,
  }
  const originalOwner = vault.initialOwners.find((owner) => owner.remote === vault.initialRemote)
  assert(originalOwner, 'Initial displayed vault is absent')
  assert.deepEqual(vault.initialIdentity, physicalIdentity(originalOwner))
  const other = vault.initialOwners.find((owner) => owner.remote !== vault.initialRemote)
  assert(
    Array.isArray(vault.transitions) && vault.transitions.length === 2,
    'Vault B and restored A evidence is required',
  )
  for (const [index, remote] of [other.remote, vault.initialRemote].entries()) {
    const transition = vault.transitions[index]
    assert.equal(transition.remote, remote, 'Vault B was not observed before restoring A')
    assert.equal(transition.rejected, true, 'Stale vault target revived')
    assertVaultState(transition, remote, initial)
  }
  assert.equal(
    vault.activation?.target,
    vault.original,
    'Fresh vault hint did not recover original URL',
  )
  assert.equal(vault.activation.staleRejected, true, 'Discovery revived a stale vault hint')
  assertVaultState(
    { ...vault.activation, displayedLogin: 'synthetic-fixture-A', opened: vault.initialOpened },
    vault.initialRemote,
    initial,
  )
  assert.deepEqual(
    vault.activation.opened,
    [...vault.initialOpened, vault.original],
    'Fresh vault hint did not open exactly once',
  )
}

function pointerState(state) {
  const { display, identity, owners, inputs, opened } = state
  return structuredClone({ display, identity, owners, inputs, opened })
}

function assertPointerEvidence(evidence, display, identity, owners, retained) {
  assert(
    Array.isArray(evidence) && evidence.length === 2,
    'Complete HTTP/HTTPS pointer evidence is required',
  )
  assertVaultOwners(owners)
  const protocols = new Set(['http', 'https'])
  let previous
  const assertState = (state) => {
    assert(state, 'Pointer state is absent')
    assert.deepEqual(state.display, display, 'Pointer displayed ownership changed')
    assert.deepEqual(state.identity, identity, 'Pointer physical owner changed')
    assert.deepEqual(state.owners, owners, 'Pointer vault owners changed')
    assert(
      Array.isArray(state.opened) && state.opened.every((url) => typeof url === 'string'),
      'Pointer opened history is absent',
    )
    assert(Array.isArray(state.inputs), 'Complete raw pointer input history is required')
    if (retained)
      assert.deepEqual(
        state.inputs,
        retained.inputs.slice(0, state.inputs.length),
        'Pointer history is not the exact retained raw input prefix',
      )
    const counters = new Map()
    for (const input of state.inputs) {
      assert(
        typeof input.id === 'string' &&
          input.id &&
          typeof input.action === 'string' &&
          typeof input.data === 'string' &&
          input.data,
        'Raw pointer input is invalid',
      )
      if (retained)
        assert(
          retained.owners.some(
            (owner) =>
              owner.terminalId === input.id &&
              owner.sessionId === owner.terminalOwner?.sessionId &&
              owner.terminalOwner?.nativePid === owner.terminalOwner?.process?.pid &&
              Number.isInteger(owner.terminalOwner?.process?.pid) &&
              owner.terminalOwner.process.pid > 0 &&
              typeof owner.terminalOwner.process.started === 'string' &&
              owner.terminalOwner.process.started.length > 0,
          ),
          'Pointer input terminal has no retained physical owner',
        )
      if (input.action !== 'solicited-native-terminal-protocol') continue
      const counts = counters.get(input.id) ?? {
        cursorReplies: 0,
        secondaryReplies: 0,
        statusReplies: 0,
      }
      const admission = input.admission
      assert(typeof admission?.output === 'string', 'Pointer protocol admission is absent')
      if (/^\x1b\[([1-9][0-9]{0,2});([1-9][0-9]{0,2})R$/.test(input.data)) counts.cursorReplies++
      else if (input.data === '\x1b[>0;276;0c') counts.secondaryReplies++
      else if (input.data === '\x1b[0n') counts.statusReplies++
      for (const [field, query] of [
        ['cursorReplies', /\x1b\[6n/g],
        ['secondaryReplies', /\x1b\[>0?c/g],
        ['statusReplies', /\x1b\[5n/g],
      ]) {
        assert.equal(
          admission[field],
          counts[field],
          'Pointer protocol counter was replayed or skipped',
        )
        assert(
          counts[field] <= (admission.output.match(query)?.length ?? 0),
          'Pointer protocol query budget exceeded',
        )
      }
      counters.set(input.id, counts)
    }
  }
  const assertInputs = (before, after, point) => {
    let remaining = 4
    assert(after.length >= before.length, 'Pointer input history was truncated')
    assert.deepEqual(after.slice(0, before.length), before, 'Pointer raw input history was altered')
    for (const input of after.slice(before.length)) {
      assert.equal(
        input.action,
        'solicited-native-terminal-protocol',
        'Pointer leaked user input to a PTY',
      )
      assert(
        owners.some((owner) => owner.terminalId === input.id),
        'Pointer protocol terminal is not owned',
      )
      const admission = input.admission
      assert(typeof admission?.output === 'string', 'Pointer protocol admission is absent')
      const output = admission.output
      const cursor = /^\x1b\[([1-9][0-9]{0,2});([1-9][0-9]{0,2})R$/.exec(input.data)
      const mouse = /^\x1b\[<(0|35);([1-9][0-9]{0,2});([1-9][0-9]{0,2})(M|m)$/.exec(input.data)
      if (mouse) {
        assert(point, 'Mouse protocol arrived outside a pointer interaction')
        assert.deepEqual(
          admission.pointer,
          {
            row: point.row,
            minColumn: point.minColumn,
            maxColumn: point.maxColumn,
            remaining,
          },
          'Mouse protocol did not consume the interaction coordinate budget',
        )
        remaining--
      }
      const budget = (count, query) =>
        Number.isInteger(count) && count > 0 && count <= (output.match(query)?.length ?? 0)
      const enabled = (mode) =>
        output.lastIndexOf('\x1b[?' + mode + 'h') > output.lastIndexOf('\x1b[?' + mode + 'l')
      assert(
        (cursor &&
          Number(cursor[1]) <= 200 &&
          Number(cursor[2]) <= 500 &&
          budget(admission.cursorReplies, /\x1b\[6n/g)) ||
          (input.data === '\x1b[>0;276;0c' && budget(admission.secondaryReplies, /\x1b\[>0?c/g)) ||
          (input.data === '\x1b[0n' && budget(admission.statusReplies, /\x1b\[5n/g)) ||
          (['\x1b[I', '\x1b[O'].includes(input.data) && enabled('1004')) ||
          (mouse &&
            enabled('1003') &&
            input.id === display.terminalId &&
            admission.pointer?.remaining > 0 &&
            Number(mouse[2]) >= admission.pointer.minColumn &&
            Number(mouse[2]) <= admission.pointer.maxColumn &&
            Number(mouse[3]) === admission.pointer.row),
        'Unexplained pointer bytes are not admitted native protocol',
      )
    }
  }
  if (retained)
    assert.equal(
      evidence[0].before.inputs.filter(
        (input) => input.action !== 'solicited-native-terminal-protocol',
      ).length,
      retained.initialInputCount,
      'Initial pointer history did not retain the earlier user inputs',
    )
  for (const entry of evidence) {
    assert(protocols.delete(entry.protocol), 'Duplicate or unexpected pointer protocol')
    assert.equal(entry.url, entry.protocol + '://example.invalid/holi-1169-recovery')
    assertState(entry.before)
    if (previous) {
      assert.deepEqual(
        entry.before.opened,
        previous.opened,
        'Pointer opened history changed between protocols',
      )
      assertInputs(previous.inputs, entry.before.inputs)
    }
    let before = entry.before
    for (const [kind, modified] of [
      ['plain', false],
      ['modified', true],
    ]) {
      const interaction = entry[kind]
      assert(
        Array.isArray(interaction?.events) && interaction.events.length === 1,
        'Exactly one observed pointerdown is required',
      )
      const event = interaction.events[0]
      assert.equal(event.type, 'pointerdown')
      assert.equal(event.trusted, true, 'Pointer event was not trusted')
      assert.equal(event.isPrimary, true)
      assert.equal(event.pointerType, 'mouse')
      assert.equal(event.button, 0)
      assert.deepEqual(
        event.modifiers,
        { alt: false, ctrl: false, meta: modified, shift: false },
        'Wrong pointer modifiers',
      )
      assert.equal(event.terminalId, display.terminalId, 'Pointer hit the wrong terminal')
      assert.deepEqual(event.display, display, 'Pointer event displayed the wrong owner')
      const bounds = event.bounds
      assert(
        bounds &&
          [
            bounds.left,
            bounds.top,
            bounds.right,
            bounds.bottom,
            event.x,
            event.y,
            interaction.point?.x,
            interaction.point?.y,
          ].every(Number.isFinite),
        'Pointer geometry is absent',
      )
      assert(
        bounds.right > bounds.left &&
          bounds.bottom > bounds.top &&
          event.x >= bounds.left &&
          event.x < bounds.right &&
          event.y >= bounds.top &&
          event.y < bounds.bottom,
        'Pointer was outside its terminal',
      )
      assert(
        Math.abs(event.x - interaction.point.x) <= 1 &&
          Math.abs(event.y - interaction.point.y) <= 1,
        'Observed pointer missed its intended coordinates',
      )
      assertState(interaction.after)
      assert.deepEqual(
        interaction.after.opened,
        modified ? [...before.opened, entry.url] : before.opened,
        'Pointer did not preserve the exact opened history',
      )
      assertInputs(before.inputs, interaction.after.inputs, interaction.point)
      before = interaction.after
    }
    previous = before
  }
}

export function assertScrollEvidence(evidence, { rawOutput, inputs, owner, owners, display } = {}) {
  assert(evidence?.gestures?.length === 2, 'Native scroll gestures are absent')
  assert(evidence.away?.markers?.length >= 1, 'Away transcript markers are absent')
  assert(evidence.returned?.markers?.length >= 1, 'Returned transcript markers are absent')
  assert(evidence.targetMarkers?.length >= 1, 'Captured target-position markers are absent')
  assert.notDeepEqual(evidence.away.markers, evidence.targetMarkers)
  assert(
    Number(evidence.away.markers[0].slice(-3)) < Number(evidence.targetMarkers[0].slice(-3)),
    'PageUp did not move toward earlier transcript markers',
  )
  assert.deepEqual(evidence.returned.markers, evidence.targetMarkers)
  assert(evidence.gestures[0].key === 'PageUp' && evidence.gestures[1].key === 'PageDown')
  const expected = ['\x1b[5~', '\x1b[6~']
  const normalizedOwner = physicalIdentity(owner ?? JSON.parse(evidence.owner))
  const terminalId = normalizedOwner.terminalId
  assert.deepEqual(physicalIdentity(JSON.parse(evidence.owner)), normalizedOwner)
  if (owners) assert.deepEqual(evidence.owners, owners)
  if (display) assert.deepEqual(evidence.display, display)
  assert(terminalId, 'Scroll terminal identity is absent')
  assert.equal(evidence.initialAdmission?.target, evidence.target)
  assert.equal(evidence.initialAdmission?.terminalId, terminalId)
  assert.deepEqual(evidence.initialAdmission?.display, display ?? evidence.display)
  assert.deepEqual(
    evidence.measuredKeys?.invalidations,
    [],
    'Measured interval changed ownership or surface',
  )
  for (let index = 0; index < 2; index++) {
    const gesture = evidence.gestures[index]
    assert.deepEqual(
      gesture.events?.map((event) => event.type),
      ['keydown', 'keyup'],
    )
    assert.deepEqual(
      gesture.events.map((event) => event.key),
      [gesture.key, gesture.key],
    )
    assert.deepEqual(
      gesture.events.map((event) => event.code),
      [gesture.key, gesture.key],
    )
    assert(gesture.events.every((event) => event.trusted === true && event.repeat === false))
    assert(
      gesture.events.every(
        (event) =>
          event.terminalId === terminalId &&
          event.terminalInstanceCurrent === true &&
          event.displayMatchesAnchor === true,
      ),
    )
    assert(
      gesture.events.every(
        (event) => event.windowCurrent === true && event.targetTag === 'TEXTAREA',
      ),
    )
    assert(
      gesture.events.every(
        (event) =>
          JSON.stringify(event.modifiers) ===
          JSON.stringify({ alt: false, ctrl: false, meta: false, shift: false }),
      ),
    )
    assert(
      gesture.events.every(
        (event) => JSON.stringify(event.display) === JSON.stringify(display ?? evidence.display),
      ),
    )
    assert.equal(gesture.expectedBytes, expected[index])
    assert.equal(gesture.inputRecord?.id, terminalId)
    assert.equal(gesture.inputRecord?.data, expected[index])
    assert.equal(gesture.inputRecord?.action, evidence.inputAction + gesture.key)
    assert.equal(gesture.afterInputCount, gesture.beforeInputCount + 1)
  }
  assert.equal(evidence.measuredKeys?.dropped, 0, 'Measured key evidence overflowed')
  assert.deepEqual(
    evidence.measuredKeys?.events,
    evidence.gestures.flatMap((gesture) => gesture.events),
    'Measured key evidence differs from the gestures',
  )
  assert.deepEqual(
    evidence.inputHistory.filter((input) => input.action !== 'solicited-native-terminal-protocol'),
    evidence.gestures.map((gesture) => gesture.inputRecord),
  )
  assert(evidence.away.staleRejected && evidence.returned.staleRejected)
  assert.deepEqual(evidence.away.opened, evidence.initialOpened)
  assert.deepEqual(evidence.returned.opened, evidence.initialOpened)
  assert.equal(evidence.away.inputCount, evidence.initialInputCount + 1)
  assert.equal(evidence.returned.inputCount, evidence.initialInputCount + 2)
  assert.equal(evidence.freshActivation?.target, evidence.target)
  assert.deepEqual(evidence.urlDelta, [evidence.target])
  assert.deepEqual(evidence.freshActivation.opened, [...evidence.initialOpened, evidence.target])
  assert.equal(evidence.freshActivation.inputCount, evidence.initialInputCount + 2)
  assert(evidence.away.image && evidence.returned.image)
  assert.equal(evidence.away.owner, evidence.owner)
  assert.equal(evidence.returned.owner, evidence.owner)
  assert.deepEqual(evidence.away.owners, evidence.owners)
  assert.deepEqual(evidence.returned.owners, evidence.owners)
  assert.deepEqual(evidence.away.display, evidence.display)
  assert.deepEqual(evidence.returned.display, evidence.display)
  assert.deepEqual(evidence.away.dimensions, evidence.startDimensions)
  assert.deepEqual(evidence.returned.dimensions, evidence.startDimensions)
  assert.equal(evidence.modelRequestsAfterStart, 0)
  assert.equal(evidence.alternateBufferChanged, false)
  assert(Number.isInteger(evidence.output?.startOffset) && evidence.output.startOffset >= 0)
  assert(
    Number.isInteger(evidence.output?.endOffset) &&
      evidence.output.endOffset >= evidence.output.startOffset,
  )
  assert.equal(evidence.output.bytes, evidence.output.endOffset - evidence.output.startOffset)
  const retainedOutput = rawOutput ?? Buffer.from(evidence.output.base64 ?? '', 'base64')
  assert(evidence.output.endOffset <= retainedOutput.length)
  const rawSegment = retainedOutput.subarray(evidence.output.startOffset, evidence.output.endOffset)
  assert.equal(rawSegment.length, evidence.output.bytes)
  assert.equal(createHash('sha256').update(rawSegment).digest('hex'), evidence.output.sha256)
  assert(
    !/\x1b\[\?1049[hl]/.test(rawSegment.toString('utf8')),
    'Scroll changed terminal alternate buffer',
  )
  const inputInterval = inputs
    ? inputs.slice(evidence.inputStartIndex, evidence.inputEndIndex)
    : evidence.inputHistory
  if (inputs)
    assert.deepEqual(
      inputInterval,
      evidence.inputHistory,
      'Scroll inputs are not the exact indexed retained interval',
    )
  assert.deepEqual(
    inputInterval.filter((input) => input.action !== 'solicited-native-terminal-protocol'),
    evidence.gestures.map((gesture) => gesture.inputRecord),
    'Scroll interval contains unexplained user input',
  )
  assert(
    Number.isInteger(evidence.recoveryInputEndIndex) &&
      evidence.recoveryInputEndIndex >= evidence.inputEndIndex,
  )
  assert.equal(
    evidence.recoveryInputEndIndex - evidence.inputEndIndex,
    evidence.recoveryInputHistory.length,
  )
  const recoveryInputs = inputs
    ? inputs.slice(evidence.inputEndIndex, evidence.recoveryInputEndIndex)
    : evidence.recoveryInputHistory
  assert.deepEqual(recoveryInputs, evidence.recoveryInputHistory)
  assert(
    recoveryInputs.every((input) => input.action === 'solicited-native-terminal-protocol'),
    'Fresh hint keys leaked input',
  )
  const counts = new Map()
  for (const input of inputs?.slice(0, evidence.inputStartIndex) ?? []) {
    if (input.action !== 'solicited-native-terminal-protocol') continue
    const count = counts.get(input.id) ?? {
      cursorReplies: 0,
      secondaryReplies: 0,
      statusReplies: 0,
    }
    if (/^\x1b\[([1-9][0-9]{0,2});([1-9][0-9]{0,2})R$/.test(input.data)) count.cursorReplies++
    else if (input.data === '\x1b[>0;276;0c') count.secondaryReplies++
    else if (input.data === '\x1b[0n') count.statusReplies++
    counts.set(input.id, count)
  }
  for (const input of [...inputInterval, ...recoveryInputs]) {
    if (input.action !== 'solicited-native-terminal-protocol') continue
    assert.equal(input.id, terminalId, 'Scroll protocol came from another terminal')
    const count = counts.get(input.id) ?? {
      cursorReplies: 0,
      secondaryReplies: 0,
      statusReplies: 0,
    }
    const admission = input.admission
    assert(typeof admission?.output === 'string')
    const cursor = /^\x1b\[([1-9][0-9]{0,2});([1-9][0-9]{0,2})R$/.exec(input.data)
    if (cursor) {
      assert(
        Number(cursor[1]) <= 200 && Number(cursor[2]) <= 500,
        'Protocol coordinates exceed native bounds',
      )
      count.cursorReplies++
    } else if (input.data === '\x1b[>0;276;0c') count.secondaryReplies++
    else if (input.data === '\x1b[0n') count.statusReplies++
    else if (['\x1b[I', '\x1b[O'].includes(input.data) && recoveryInputs.includes(input))
      assert(
        admission.output.lastIndexOf('\x1b[?1004h') > admission.output.lastIndexOf('\x1b[?1004l') &&
          retainedOutput.lastIndexOf('\x1b[?1004h') > retainedOutput.lastIndexOf('\x1b[?1004l'),
        'Recovery focus reporting was not enabled',
      )
    else assert.fail('Unexpected terminal protocol input during scroll')
    for (const [field, query] of [
      ['cursorReplies', /\x1b\[6n/g],
      ['secondaryReplies', /\x1b\[>0?c/g],
      ['statusReplies', /\x1b\[5n/g],
    ]) {
      assert.equal(admission[field], count[field], 'Protocol admission counter changed')
      assert(count[field] <= (admission.output.match(query)?.length ?? 0))
    }
    counts.set(input.id, count)
  }
  assert.equal(evidence.inputEndIndex - evidence.inputStartIndex, inputInterval.length)
}

export async function runClaudeProductionScenario({ scenario, driver }) {
  assert(['native-link-hint', 'bash-tool-use'].includes(scenario), 'Unsupported live scenario')
  const checks = []
  let accountEvidence
  let vaultEvidence
  let resizeEvidence
  let scrollEvidence
  const pointerEvidence = []
  await driver.wait('native ready editor', async () => {
    const state = await driver.state()
    assertNativePromptSafe(state.text)
    return nativeEditor(state, '') && state.identityReady
  })
  await driver.capture('native-ready')
  await driver.hints('global')
  await driver.wait('globally available host hints', async () =>
    (await driver.state()).hints.some((hint) => hint.target === 'Fixture navigation'),
  )
  await driver.capture('global-hints')
  await driver.clearHints()
  checks.push('global-hints-available')
  const prompt =
    scenario === 'native-link-hint' ? 'f held response fixture' : 'f request synthetic Bash fixture'
  await driver.type(prompt)
  await driver.wait('native editor typing', async () => nativeEditor(await driver.state(), prompt))
  await driver.capture('native-typed')
  await driver.key('Enter')
  await driver.wait('owned native prompt and actual model request', async () => {
    const state = await driver.state()
    return (
      state.prompts.includes(prompt) &&
      state.requests.some((request) => JSON.stringify(request.body ?? null).includes(prompt))
    )
  })
  checks.push('native-typing-owned')
  if (scenario === 'native-link-hint') {
    await driver.wait('genuine held native response', async () => {
      const state = await driver.state()
      assertNativePromptSafe(state.text)
      return (
        state.streams.some((stream) => stream.started && !stream.closed && !stream.completed) &&
        state.text.includes('Synthetic response underway.')
      )
    })
    await driver.capture('native-held-response')
    await driver.key('Escape')
    await driver.wait('native interruption closed held stream', async () => {
      const state = await driver.state()
      assertNativePromptSafe(state.text)
      return (
        state.streams.some((stream) => stream.closed && !stream.completed) &&
        nativeEditor(state, '')
      )
    })
    checks.push('native-held-response-interrupted')
    await driver.type('f show synthetic links fixture')
    await driver.wait('native recovery editor', async () =>
      nativeEditor(await driver.state(), 'f show synthetic links fixture'),
    )
    await driver.key('Enter')
    await driver.wait('native HTTP and HTTPS prose painted', async () => {
      const state = await driver.state()
      assertNativePromptSafe(state.text)
      return (
        state.text.includes('http://example.invalid/holi-1169-recovery') &&
        state.text.includes('https://example.invalid/holi-1169-recovery') &&
        state.text.includes('approval required.') &&
        state.text.includes('fixture-command-name') &&
        state.prompts.includes('f show synthetic links fixture') &&
        state.streams.some((stream) => stream.completed)
      )
    })
    await driver.capture('native-link-and-permission-prose')
    const before = await driver.state()
    await driver.hints('terminal')
    await driver.wait('native HTTP and HTTPS host hints', async () => {
      const state = await driver.state()
      return state.hints.length === 2
    })
    const presented = await driver.state()
    assert.deepEqual(
      presented.hints.map((hint) => hint.target).sort(),
      ['http://example.invalid/holi-1169-recovery', 'https://example.invalid/holi-1169-recovery'],
      'Host hints included prose or native controls',
    )
    const selected = presented.hints.find((hint) => hint.target.startsWith('https://'))
    assert(selected?.key, 'Displayed HTTPS target has no hint key')
    await driver.capture('native-http-host-hints')
    for (const character of selected.key) await driver.hintKey(character)
    await driver.wait(
      'hint activation opened exact original URL',
      async () => (await driver.state()).opened.length > before.opened.length,
    )
    let activated = await driver.state()
    assert.deepEqual(activated.opened, [...before.opened, selected.target])
    assert.equal(activated.inputCount, before.inputCount, 'Hint keys leaked to the PTY')
    assert.equal(activated.terminalControls, 0, 'Native prose acquired terminal controls')
    checks.push('terminal-scoped-http-hint-activates-without-pty-leakage')
    await driver.rememberHint(selected.target)
    assert.equal(typeof driver.switchAccount, 'function', 'Account switching driver is required')
    const initial = await driver.state()
    const initialOwner = initial.identity
    assert(
      initialOwner?.sessionId &&
        initialOwner.terminalId &&
        Number.isInteger(initialOwner.pid) &&
        initialOwner.pid > 0 &&
        initialOwner.started,
      'Live native account owner is absent',
    )
    assert.equal(initial.displayedLogin, 'synthetic-fixture-A')
    accountEvidence = {
      original: selected.target,
      initialOpened: [...initial.opened],
      initialInputCount: initial.inputCount,
      initialIdentity: { ...initialOwner },
      transitions: [],
    }
    await driver.capture('native-account-initial')
    for (const login of ['synthetic-fixture-B', 'synthetic-fixture-A']) {
      assert.equal(await driver.switchAccount(login), login)
      const changed = await driver.state()
      assert.equal(changed.displayedLogin, login)
      assert.deepEqual(changed.identity, initialOwner, 'Account switch changed native owner')
      assert.deepEqual(changed.opened, initial.opened, 'Account switch opened a URL')
      assert.equal(changed.inputCount, initial.inputCount, 'Account switch leaked to PTY')
      assert.equal(await driver.activateRememberedHint(), false, 'Stale account hint activated')
      const rejected = await driver.state()
      assert.equal(rejected.displayedLogin, login)
      assert.deepEqual(rejected.identity, initialOwner, 'Stale account hint changed native owner')
      assert.deepEqual(rejected.opened, initial.opened, 'Stale account hint opened a URL')
      assert.equal(rejected.inputCount, initial.inputCount, 'Account hint leaked to PTY')
      accountEvidence.transitions.push({
        login,
        displayedLogin: rejected.displayedLogin,
        identity: rejected.identity,
        opened: rejected.opened,
        inputCount: rejected.inputCount,
        rejected: true,
      })
      await driver.capture(
        login === 'synthetic-fixture-B'
          ? 'native-account-B-rejected'
          : 'native-account-A-restored-rejected',
      )
    }
    await driver.settle()
    accountEvidence.readinessRetirements = []
    const { state: freshStateAccount, target: fresh } = await captureCurrentLinkHints(driver, {
      initial,
      target: selected.target,
      stage: 'native-account-fresh-hints',
      label: 'fresh account link target',
      readinessRetirements: accountEvidence.readinessRetirements,
    })
    assert.deepEqual(freshStateAccount.identity, initialOwner)
    assert.deepEqual(freshStateAccount.opened, initial.opened)
    assert.equal(freshStateAccount.inputCount, initial.inputCount)
    assert(fresh, 'Restored account did not discover a fresh current link target')
    for (const character of fresh.key) await driver.hintKey(character)
    await driver.wait(
      'fresh account link activates',
      async () => (await driver.state()).opened.length === initial.opened.length + 1,
    )
    const activatedAccount = await driver.state()
    assert.deepEqual(activatedAccount.opened, [...initial.opened, selected.target])
    assert.equal(activatedAccount.inputCount, initial.inputCount)
    assert.deepEqual(activatedAccount.identity, initialOwner)
    assert.equal(activatedAccount.displayedLogin, 'synthetic-fixture-A')
    accountEvidence.activation = {
      target: selected.target,
      opened: activatedAccount.opened,
      inputCount: activatedAccount.inputCount,
      identity: activatedAccount.identity,
      displayedLogin: activatedAccount.displayedLogin,
    }
    activated = activatedAccount
    await driver.capture('native-account-fresh-activated')
    checks.push('synthetic-account-change-rejects-stale-target-without-native-owner-change')
    assert.equal(typeof driver.selectVault, 'function', 'Vault selection driver is required')
    await driver.rememberHint(selected.target)
    const vaultInitial = await driver.state()
    assertVaultOwners(vaultInitial.owners)
    assertVaultState(vaultInitial, vaultInitial.displayedRemote, vaultInitial)
    const otherOwner = vaultInitial.owners.find(
      (owner) => owner.remote !== vaultInitial.displayedRemote,
    )
    vaultEvidence = {
      original: selected.target,
      initialOpened: [...vaultInitial.opened],
      initialInputCount: vaultInitial.inputCount,
      initialIdentity: { ...vaultInitial.identity },
      initialRemote: vaultInitial.displayedRemote,
      initialOwners: structuredClone(vaultInitial.owners),
      transitions: [],
    }
    await driver.capture('native-vault-initial')
    for (const remote of [otherOwner.remote, vaultInitial.displayedRemote]) {
      assert.equal(
        await driver.selectVault(remote),
        remote,
        'Vault selection returned wrong committed remote',
      )
      assertVaultState(await driver.state(), remote, vaultInitial)
      assert.equal(await driver.activateRememberedHint(), false, 'Stale vault hint activated')
      const rejected = await driver.state()
      assertVaultState(rejected, remote, vaultInitial)
      vaultEvidence.transitions.push({
        remote,
        displayedRemote: rejected.displayedRemote,
        displayedLogin: rejected.displayedLogin,
        identity: rejected.identity,
        owners: rejected.owners,
        opened: rejected.opened,
        inputCount: rejected.inputCount,
        rejected: true,
      })
      await driver.capture(
        remote === otherOwner.remote
          ? 'native-vault-B-rejected'
          : 'native-vault-A-restored-rejected',
      )
    }
    await driver.settle()
    vaultEvidence.readinessRetirements = []
    const { state: vaultFresh, target: vaultTarget } = await captureCurrentLinkHints(driver, {
      initial: vaultInitial,
      target: selected.target,
      stage: 'native-vault-fresh-hints',
      label: 'fresh restored vault link target',
      readinessRetirements: vaultEvidence.readinessRetirements,
      rejectRemembered: true,
    })
    assertVaultState(vaultFresh, vaultInitial.displayedRemote, vaultInitial)
    assert(vaultTarget, 'Restored vault has no fresh original target')
    for (const character of vaultTarget.key) await driver.hintKey(character)
    await driver.wait(
      'fresh vault hint opens original URL once',
      async () => (await driver.state()).opened.length === vaultInitial.opened.length + 1,
    )
    const vaultActivated = await driver.state()
    assert.deepEqual(vaultActivated.opened, [...vaultInitial.opened, selected.target])
    assertVaultState(
      { ...vaultActivated, opened: vaultInitial.opened },
      vaultInitial.displayedRemote,
      vaultInitial,
    )
    vaultEvidence.activation = {
      target: selected.target,
      displayedRemote: vaultActivated.displayedRemote,
      identity: vaultActivated.identity,
      owners: vaultActivated.owners,
      opened: vaultActivated.opened,
      inputCount: vaultActivated.inputCount,
      staleRejected: true,
    }
    activated = vaultActivated
    await driver.capture('native-vault-fresh-activated')
    checks.push('vault-selection-rejects-stale-target-with-both-native-owners-retained')
    await driver.rememberHint(selected.target)
    await driver.revisit()
    assert.equal(
      await driver.activateRememberedHint(),
      false,
      'Retired presentation target activated',
    )
    assert.deepEqual((await driver.state()).opened, activated.opened, 'Stale target opened a URL')
    await driver.hints('terminal')
    await driver.wait(
      'current link targets after retained visit',
      async () => (await driver.state()).hints.length === 2,
    )
    await driver.rememberHint(selected.target)
    await driver.capture('native-before-resize')
    const resize = await driver.resizeWindow()
    assert(
      resize.owner?.pid && resize.before?.cols > 0 && resize.before?.rows > 0,
      'Resize did not retain the live native terminal owner and starting dimensions',
    )
    assert(
      resize.changed?.cols > 0 &&
        resize.changed?.rows > 0 &&
        (resize.changed.cols !== resize.before.cols || resize.changed.rows !== resize.before.rows),
      'Native PTY dimensions did not change',
    )
    assert(
      resize.redraw?.bytes > 0 && resize.redraw.sha256,
      'Native resize redraw was not observed',
    )
    await driver.capture('native-resized')
    assert.equal(await driver.activateRememberedHint(), false, 'Resize revived a stale target')
    assert.deepEqual(
      (await driver.state()).opened,
      activated.opened,
      'Resized stale target opened a URL',
    )
    assert.equal((await driver.state()).inputCount, activated.inputCount, 'Resize leaked PTY input')
    const restored = await driver.restoreWindow()
    assert.deepEqual(
      restored.restored,
      resize.before,
      'Restoring the window did not restore PTY dimensions',
    )
    assert(
      restored.restoreRedraw?.bytes > 0 && restored.restoreRedraw.sha256,
      'Native restoration redraw was not observed',
    )
    await driver.capture('native-restored')
    assert.equal(
      await driver.activateRememberedHint(),
      false,
      'Restoring the window revived a stale target',
    )
    assert.deepEqual(
      (await driver.state()).opened,
      activated.opened,
      'Restored stale target opened a URL',
    )
    assert.equal(
      (await driver.state()).inputCount,
      activated.inputCount,
      'Restore leaked PTY input',
    )
    resizeEvidence = { ...resize, ...restored, readinessRetirements: [] }
    const readinessInitial = {
      ...vaultInitial,
      opened: activated.opened,
      inputCount: activated.inputCount,
    }
    const { state: freshState, target: freshTarget } = await captureCurrentLinkHints(driver, {
      initial: readinessInitial,
      target: selected.target,
      stage: 'native-restored-fresh-hints',
      label: 'retained visit restores current link hints',
      readinessRetirements: resizeEvidence.readinessRetirements,
    })
    const beforeFreshActivation = freshState.opened
    for (const character of freshTarget.key) await driver.hintKey(character)
    await driver.wait(
      'fresh resized target activates exact original URL once',
      async () => (await driver.state()).opened.length === beforeFreshActivation.length + 1,
    )
    const freshActivated = await driver.state()
    assert.deepEqual(freshActivated.opened, [...beforeFreshActivation, selected.target])
    assert.equal(
      freshActivated.inputCount,
      activated.inputCount,
      'Fresh hint keys leaked to the PTY',
    )
    checks.push('native-pty-resize-redraw-preserves-stale-target-rejection')
    await driver.clearHints()
    checks.push('presentation-revisit-rejects-stale-target')
    for (const protocol of ['http', 'https']) {
      const url = `${protocol}://example.invalid/holi-1169-recovery`
      const before = pointerState(await driver.state())
      const plain = await driver.pointer(url, false)
      await driver.settle()
      const plainAfter = pointerState(await driver.state())
      assert.deepEqual(
        plainAfter.opened,
        before.opened,
        'Ordinary pointer activated a terminal URL',
      )
      const modified = await driver.pointer(url, true)
      await driver.wait(
        'modified pointer activates exactly once',
        async () => (await driver.state()).opened.length > before.opened.length,
      )
      const after = pointerState(await driver.state())
      pointerEvidence.push({
        protocol,
        url,
        before,
        plain: { ...plain, after: plainAfter },
        modified: { ...modified, after },
      })
      checks.push(`${protocol}-native-pointer-modifier-only`)
    }
    assertPointerEvidence(
      pointerEvidence,
      pointerEvidence[0].before.display,
      vaultInitial.identity,
      vaultInitial.owners,
    )
    await driver.capture('native-links-activated')
    await driver.type('f show synthetic scroll fixture')
    await driver.wait('native scroll fixture prompt', async () =>
      nativeEditor(await driver.state(), 'f show synthetic scroll fixture'),
    )
    await driver.key('Enter')
    await driver.wait('native numbered scroll transcript and recovery URLs', async () => {
      const state = await driver.state()
      return (
        state.lines.some((line) => /HOLI_SCROLL_ROW_\d{3}/.test(line)) &&
        state.lines.some((line) => line.includes('http://example.invalid/holi-1169-recovery')) &&
        state.lines.some((line) => line.includes('https://example.invalid/holi-1169-recovery')) &&
        state.prompts.includes('f show synthetic scroll fixture') &&
        state.requests.some((request) =>
          JSON.stringify(request).includes('f show synthetic scroll fixture'),
        ) &&
        state.streams.at(-1)?.started &&
        state.streams.at(-1)?.completed &&
        state.prompts.includes('f show synthetic scroll fixture') &&
        state.streams.some((stream) => stream.completed)
      )
    })
    await driver.settle()
    scrollEvidence = await driver.scrollTranscript(selected.target)
    assertScrollEvidence(scrollEvidence)
    checks.push('native-transcript-scroll-retires-stale-target-and-rediscovers-current-link')
  } else {
    await driver.wait('genuine native Bash approval', async () => {
      const state = await driver.state()
      return (
        assertNativePromptSafe(state.text, { bash: true }) && /printf holi-fixture/.test(state.text)
      )
    })
    await driver.capture('native-bash-approval')
    const before = await driver.state()
    await driver.hints('terminal')
    await driver.settle()
    const after = await driver.state()
    assert.deepEqual(after.hints, [], 'Native permission selector became host hints')
    assert.equal(
      after.inputCount,
      before.inputCount,
      'Hint invocation answered a native permission prompt',
    )
    assert.equal(after.terminalControls, 0)
    await driver.key('Escape')
    await driver.wait('native Bash selector cancelled', async () => {
      const state = await driver.state()
      return !assertNativePromptSafe(state.text, { bash: true }) && nativeEditor(state, '')
    })
    await driver.capture('native-bash-cancelled')
    await driver.type('f acknowledge cancelled tool fixture')
    await driver.wait('native post-refusal editor', async () =>
      nativeEditor(await driver.state(), 'f acknowledge cancelled tool fixture'),
    )
    await driver.key('Enter')
    await driver.wait('positive native tool refusal result', async () => {
      try {
        assertCancelledBash((await driver.state()).requests)
        return true
      } catch {
        return false
      }
    })
    assertCancelledBash((await driver.state()).requests)
    checks.push('native-bash-cancelled-without-execution', 'claude-hints-cannot-approve')
    await driver.capture('native-bash-refusal-result')
  }
  return {
    ok: true,
    checks,
    ...(pointerEvidence.length ? { pointerEvidence } : {}),
    ...(scrollEvidence ? { scrollEvidence } : {}),
    ...(resizeEvidence ? { resizeEvidence } : {}),
    ...(accountEvidence ? { accountEvidence } : {}),
    ...(vaultEvidence ? { vaultEvidence } : {}),
  }
}

export function assertClaudeProductionReceipt(report) {
  assert(
    Array.isArray(report.scenarios) && report.scenarios.length === 8,
    'The caller/theme/native scenario matrix is incomplete',
  )
  const expected = new Set(
    ['AgentSurface', 'AgentsView'].flatMap((caller) =>
      ['light', 'dark'].flatMap((theme) =>
        ['native-link-hint', 'bash-tool-use'].map((scenario) => `${caller}:${theme}:${scenario}`),
      ),
    ),
  )
  for (const scenario of report.scenarios) {
    const key = `${scenario.caller}:${scenario.theme}:${scenario.scenario}`
    assert(expected.delete(key), 'Duplicate or unexpected live scenario')
    assert.equal(scenario.ok, true, 'A native scenario failed')
    const checks =
      scenario.scenario === 'native-link-hint'
        ? [
            'global-hints-available',
            'native-typing-owned',
            'native-held-response-interrupted',
            'terminal-scoped-http-hint-activates-without-pty-leakage',
            'presentation-revisit-rejects-stale-target',
            'native-pty-resize-redraw-preserves-stale-target-rejection',
            'synthetic-account-change-rejects-stale-target-without-native-owner-change',
            'vault-selection-rejects-stale-target-with-both-native-owners-retained',
            'http-native-pointer-modifier-only',
            'https-native-pointer-modifier-only',
            'native-transcript-scroll-retires-stale-target-and-rediscovers-current-link',
          ]
        : [
            'global-hints-available',
            'native-typing-owned',
            'native-bash-cancelled-without-execution',
            'claude-hints-cannot-approve',
          ]
    assert(
      checks.every((check) => scenario.checks?.includes(check)),
      'Required native outcomes are absent',
    )
    assert(
      scenario.identity?.terminalOwner?.process && scenario.identity?.listing?.pid,
      'Native process identities are absent',
    )
    assert(
      scenario.rawOutput?.bytes > 0 && /^[a-f0-9]{64}$/.test(scenario.rawOutput?.sha256),
      'Native output provenance is absent',
    )
    const retainedOutput = Buffer.from(scenario.rawOutput.base64 ?? '', 'base64')
    assert.equal(retainedOutput.length, scenario.rawOutput.bytes, 'Raw output byte count changed')
    assert.equal(
      createHash('sha256').update(retainedOutput).digest('hex'),
      scenario.rawOutput.sha256,
      'Retained native output hash changed',
    )
    if (scenario.scenario === 'native-link-hint') {
      const account = scenario.accountEvidence
      const owner = scenario.identity
      const matchesOwner = (identity) =>
        typeof identity?.sessionId === 'string' &&
        identity.sessionId.length > 0 &&
        typeof identity.terminalId === 'string' &&
        identity.terminalId.length > 0 &&
        Number.isInteger(identity.pid) &&
        identity.pid > 0 &&
        typeof identity.started === 'string' &&
        identity.started.length > 0 &&
        identity.sessionId === owner.sessionId &&
        identity.terminalId === owner.terminalId &&
        identity.pid === owner.terminalOwner.process.pid &&
        identity.started === owner.terminalOwner.process.started
      assert(
        account?.original === 'https://example.invalid/holi-1169-recovery' &&
          Array.isArray(account.initialOpened) &&
          Number.isInteger(account.initialInputCount) &&
          account.initialInputCount >= 0 &&
          matchesOwner(account.initialIdentity) &&
          account.transitions?.length === 2 &&
          account.transitions[0].login === 'synthetic-fixture-B' &&
          account.transitions[1].login === 'synthetic-fixture-A' &&
          account.transitions.every(
            (transition) =>
              transition.displayedLogin === transition.login &&
              transition.rejected === true &&
              JSON.stringify(transition.opened) === JSON.stringify(account.initialOpened) &&
              transition.inputCount === account.initialInputCount &&
              matchesOwner(transition.identity),
          ) &&
          account.activation?.target === account.original &&
          account.activation.displayedLogin === 'synthetic-fixture-A' &&
          account.activation.inputCount === account.initialInputCount &&
          matchesOwner(account.activation.identity) &&
          JSON.stringify(account.activation.opened) ===
            JSON.stringify([...account.initialOpened, account.original]),
        'Synthetic account transition evidence is absent or changed native ownership',
      )
      assertVaultEvidence(scenario.vaultEvidence, account, matchesOwner)
      assert(
        Array.isArray(scenario.pointerEvidence) && scenario.pointerEvidence.length === 2,
        'Complete pointer evidence is required',
      )
      assertScrollEvidence(scenario.scrollEvidence, {
        rawOutput: Buffer.from(scenario.rawOutput.base64, 'base64'),
        inputs: report.inputs,
        owner: physicalIdentity({
          ...scenario.identity,
          ...scenario.identity.terminalOwner.process,
        }),
        display: scenario.pointerEvidence[0].before.display,
        owners: scenario.vaultEvidence.initialOwners,
      })
      for (const owner of scenario.vaultEvidence.initialOwners) {
        const originals = scenario.contexts?.filter((context) => context.remote === owner.remote)
        const closures = scenario.closedContexts?.filter(
          (context) => context.remote === owner.remote,
        )
        const original = originals?.[0]
        const physical = original?.terminalOwner
        const closed = closures?.[0]
        const retired = closed?.closedContext?.terminalOwners?.filter(
          (record) => record.sessionId === owner.sessionId && record.nativePid === owner.pid,
        )
        assert(
          scenario.closedContexts?.length === 2 &&
            originals?.length === 1 &&
            closures?.length === 1 &&
            !closed.error &&
            closed.closedContext?.remote === owner.remote &&
            original.sessionId === owner.sessionId &&
            original.terminalId === owner.terminalId &&
            physical?.sessionId === owner.sessionId &&
            physical.nativePid === owner.pid &&
            physical.process?.pid === owner.pid &&
            physical.process.started === owner.started &&
            physical.retired === false &&
            typeof physical.path === 'string' &&
            physical.path.length > 0 &&
            typeof physical.journal === 'string' &&
            physical.journal.startsWith(
              'HOLI-POSIX-1 ' + physical.path.split('/').at(-1) + '\nROOT ' + owner.pid + '\n',
            ) &&
            physical.journal.trimEnd().split('\n').includes('COMPLETE') &&
            retired?.length === 1 &&
            retired[0].retired === true &&
            retired[0].path === physical.path &&
            retired[0].journal === physical.journal,
          'Both physical vault terminals require matching original retirement evidence',
        )
      }
      assert.deepEqual(
        scenario.pointerEvidence?.[0]?.before?.opened,
        [...scenario.vaultEvidence.activation.opened, scenario.vaultEvidence.original],
        'Pointer opened history did not follow fresh resized recovery',
      )
      const originalContext = scenario.contexts.find(
        (context) => context.remote === scenario.identity.remote,
      )
      assert.equal(
        scenario.identity.remote,
        scenario.vaultEvidence.initialRemote,
        'Pointer remote differs from the original physical owner',
      )
      const originalOwner = scenario.vaultEvidence.initialOwners.find(
        (owner) => owner.remote === scenario.identity.remote,
      )
      assert(originalContext && originalOwner, 'Original pointer context is absent')
      assert.deepEqual(
        physicalIdentity(originalOwner),
        physicalIdentity({ ...originalContext, ...originalContext.terminalOwner.process }),
        'Selected context differs from original physical owner',
      )
      assert(
        typeof originalContext.vault === 'string' && originalContext.vault.length > 0,
        'Owned vault path is absent',
      )
      assert(Array.isArray(report.inputs), 'Complete retained raw input log is absent')
      assertPointerEvidence(
        scenario.pointerEvidence,
        {
          caller: scenario.caller,
          theme: scenario.theme,
          login: 'synthetic-fixture-A',
          remote: scenario.identity.remote,
          vault: originalContext.vault,
          provider: 'claude',
          sessionId: scenario.identity.sessionId,
          terminalId: scenario.identity.terminalId,
          launchedFor: scenario.identity.sessionId,
        },
        physicalIdentity({ ...scenario.identity, ...scenario.identity.terminalOwner.process }),
        scenario.vaultEvidence.initialOwners,
        {
          inputs: report.inputs,
          owners: report.scenarios.flatMap((entry) => entry.contexts ?? []),
          initialInputCount: scenario.vaultEvidence.activation.inputCount,
        },
      )
      const resize = scenario.resizeEvidence
      const resizedEvents = resize?.orderedResizes ?? []
      const changedIndex = resizedEvents.findIndex(
        (event) =>
          event.id === scenario.identity?.terminalId &&
          event.cols === resize?.changed?.cols &&
          event.rows === resize?.changed?.rows,
      )
      const restoredIndex = resizedEvents.findIndex(
        (event) =>
          event.id === scenario.identity?.terminalId &&
          event.cols === resize?.before?.cols &&
          event.rows === resize?.before?.rows,
      )
      assert(
        resize?.owner?.pid === scenario.identity?.terminalOwner?.process?.pid &&
          resize.owner.started === scenario.identity?.terminalOwner?.process?.started &&
          typeof resize.owner.tty === 'string' &&
          resize.owner.tty.length > 0 &&
          resize?.before?.cols > 0 &&
          resize.before.rows > 0 &&
          resize?.changed?.cols > 0 &&
          resize?.changed?.rows > 0 &&
          (resize.changed.cols !== resize.before.cols ||
            resize.changed.rows !== resize.before.rows) &&
          resize.restored?.cols === resize.before.cols &&
          resize.restored?.rows === resize.before.rows &&
          resize.redraw?.bytes > 0 &&
          /^[a-f0-9]{64}$/.test(resize.redraw.sha256) &&
          resize.restoreRedraw?.bytes > 0 &&
          /^[a-f0-9]{64}$/.test(resize.restoreRedraw.sha256) &&
          changedIndex >= 0 &&
          restoredIndex > changedIndex &&
          resize.redraw.startOffset === resizedEvents[changedIndex].outputBytes &&
          resize.redraw.bytes === resize.redraw.endOffset - resize.redraw.startOffset &&
          resize.restoreRedraw.startOffset === resizedEvents[restoredIndex].outputBytes &&
          resize.restoreRedraw.bytes ===
            resize.restoreRedraw.endOffset - resize.restoreRedraw.startOffset,
        'Live native resize evidence is absent or belongs to another terminal',
      )
    }
    assert.equal(scenario.context?.executableVersion, '2.1.319 (Claude Code)')
    assert.equal(
      scenario.context?.setupConsent?.confirmed,
      true,
      'Authorized native workspace consent was not observed',
    )
    assert(
      Array.isArray(scenario.closedContexts) && scenario.closedContexts.length > 0,
      'Owned context drainage evidence is absent',
    )
    for (const closed of scenario.closedContexts) {
      assert(
        !closed.error &&
          Array.isArray(closed.closedContext?.native) &&
          closed.closedContext.native.length > 0 &&
          closed.closedContext.native.every((native) => native.receipt?.drained === true),
        'Owned native handles were not drained',
      )
      assert.equal(closed.closedModel?.listening, false, 'Model listener remained open')
      assert.equal(closed.closedModel?.connections, 0, 'Model clients were not drained')
    }
    const captures =
      report.captures?.filter((capture) => capture.label === key.replaceAll(':', '-')) ?? []
    if (scenario.scenario === 'native-link-hint')
      for (const [phase, image, markers] of [
        ['away', scenario.scrollEvidence.away.image, scenario.scrollEvidence.away.markers],
        [
          'return',
          scenario.scrollEvidence.returned.image,
          scenario.scrollEvidence.returned.markers,
        ],
      ]) {
        const capture = captures.find((entry) => entry.filename === image)
        assert(capture, `Actual native scroll ${phase} image is absent`)
        assert.equal(capture.sessionId, scenario.identity.sessionId)
        assert.equal(capture.terminalId, scenario.identity.terminalId)
        assert.equal(capture.remote, scenario.identity.remote)
        assert.deepEqual(capture.snapshot?.display, scenario.scrollEvidence.display)
        assert(
          markers.every((marker) => capture.snapshot?.lines?.some((line) => line.includes(marker))),
        )
        const capturedRaw = retainedOutput.subarray(0, capture.outputBytes)
        assert.equal(createHash('sha256').update(capturedRaw).digest('hex'), capture.outputSha256)
      }
    if (scenario.scenario === 'native-link-hint')
      assert(
        [
          'native-vault-initial',
          'native-vault-B-rejected',
          'native-vault-A-restored-rejected',
          'native-vault-fresh-hints',
          'native-vault-fresh-activated',
          'native-account-initial',
          'native-account-B-rejected',
          'native-account-A-restored-rejected',
          'native-account-fresh-hints',
          'native-account-fresh-activated',
          'scroll-away',
          'scroll-return',
        ].every((stage) => captures.some((capture) => capture.stage === stage)),
        'Actual account or vault transition captures are absent',
      )
    assert(
      captures.some((capture) => capture.stage === 'native-ready') &&
        captures.some(
          (capture) =>
            capture.stage ===
            (scenario.scenario === 'native-link-hint'
              ? 'native-links-activated'
              : 'native-bash-refusal-result'),
        ),
      'Actual native prompt/result captures are absent',
    )
  }
  assert.equal(report.nonactivating?.visible, false)
  assert.equal(report.nonactivating?.focused, false)
  assert.equal(report.rejected?.length, 0)
  assert(report.frames > 0, 'Actual live video frames are absent')
}
