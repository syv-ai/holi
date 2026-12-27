import assert from 'node:assert/strict'
import test from 'node:test'
import {
  validateAccountTransitionReceipts,
  validateActiveResponseInterruptionReceipts,
  validatePointerActivationReceipts,
} from './pi-link-hints-native-smoke-receipts.mjs'

const receipt = (path, theme) => ({
  path,
  theme,
  action: 'account-a-b-a-fresh-activation',
  status: 'pass',
  ownership: {
    sessionId: 'native-pi-hint-session',
    terminalId: 'native-pi-hint-terminal',
    nativePid: 123,
  },
  stages: ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation'].map(
    (stage, index) => ({
      stage,
      account: [
        'isolated-native-fixture',
        'other',
        'isolated-native-fixture',
        'isolated-native-fixture',
      ][index],
      sessionId: 'native-pi-hint-session',
      terminalId: 'native-pi-hint-terminal',
      native: { pid: 123, ppid: 1, pgid: 123, start: '1', command: 'pi', alive: true },
      opened: index === 3 ? ['https://example.invalid/fixture'] : [],
      writesBefore: [],
      writes: [],
    }),
  ),
})

const pointerMatrix = (identity = {}, terminalId = 'native-pi-hint-terminal') =>
  ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => {
      const native = {
        pid: 123,
        ppid: 1,
        pgid: 123,
        start: 'start',
        command: 'pi',
        alive: true,
        ...identity,
      }
      const displayed = {
        path,
        theme,
        terminalId,
        account: 'isolated-native-fixture',
        remote: 'native-fixture/pi-links',
        provider: 'pi',
        sessionId: 'native-pi-hint-session',
        launchedFor: 'native-pi-hint-session',
      }
      return {
        ...displayed,
        action: 'terminal-pointer-activation',
        status: 'pass',
        native,
        activations: ['none', 'meta'].map((modifier) => {
          const pointer = {
            trusted: true,
            button: 0,
            metaKey: modifier === 'meta',
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            x: 120,
            y: 80,
            terminalId: displayed.terminalId,
          }
          return {
            ...pointer,
            modifier,
            bounds: { left: 20, top: 40, right: 500, bottom: 300 },
            target: {
              x: 120,
              y: 80,
              token:
                modifier === 'meta'
                  ? '9:1:70:2:20:https://example.invalid/fixture'
                  : '8:1:1:1:31:https://example.invalid/fixture',
            },
            nativeBefore: structuredClone(native),
            nativeAfter: structuredClone(native),
            displayedBefore: structuredClone(displayed),
            displayedAfter: structuredClone(displayed),
            observations: [{ ...pointer }],
            opened: modifier === 'meta' ? ['https://example.invalid/fixture'] : [],
            callbackCount: modifier === 'meta' ? 1 : 0,
            writesBefore: ['earlier native input'],
            writes: ['earlier native input'],
          }
        }),
      }
    }),
  )

for (const [mode, validate, matrix] of [
  [
    'account',
    validateAccountTransitionReceipts,
    () =>
      ['surface', 'agents'].flatMap((path) =>
        ['light', 'dark'].map((theme) => receipt(path, theme)),
      ),
  ],
  ['pointer', validatePointerActivationReceipts, pointerMatrix],
]) {
  test(`bounds each Pi ${mode} write by its serialized bridge request`, () => {
    const receipts = matrix().reverse()
    const replay = (data) => {
      for (const entry of receipts) {
        for (const stage of entry.stages ?? entry.activations) {
          stage.writesBefore = ['earlier input', data]
          stage.writes = [...stage.writesBefore]
        }
      }
      validate(receipts)
    }
    const limit = 'é'.repeat(65525)
    replay(limit)
    assert.throws(() => replay(limit + 'x'))
    assert.throws(() => replay(limit.slice(1) + '"'))
  })
}

for (const launchedFor of [undefined, null, 'other-session']) {
  test(`rejects an invalid original pointer launch owner: ${launchedFor}`, () => {
    const receipts = pointerMatrix().reverse()
    validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts)))
    receipts[2].launchedFor = launchedFor
    assert.throws(() => validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts))))
  })
}

test('rejects a terminal switch between pointer cases', () => {
  const receipts = pointerMatrix()
  receipts[2] = pointerMatrix({}, 'another-terminal')[2]
  assert.throws(() => validatePointerActivationReceipts(receipts))
})

for (const terminalId of ['another-terminal', ' native-pi-hint-terminal ']) {
  test(`rejects a consistent non-fixture pointer terminal: ${terminalId}`, () => {
    const receipts = pointerMatrix({}, terminalId).reverse()
    assert.throws(() => validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts))))
  })
}

for (const terminalId of ['  ', 42]) {
  test(`rejects pointer terminal ${JSON.stringify(terminalId)} even without prior input`, () => {
    const receipts = pointerMatrix({}, terminalId)
    for (const receipt of receipts)
      for (const activation of receipt.activations) {
        activation.writesBefore = []
        activation.writes = []
      }
    assert.throws(() => validatePointerActivationReceipts(receipts))
  })
}

for (const [name, identity] of [
  ['self-parenting process', { ppid: 123 }],
  ['oversized pid', { pid: 0x80000000 }],
  ['oversized ppid', { ppid: 0x80000000 }],
  ['oversized pgid', { pgid: 0x80000000 }],
]) {
  test(`rejects a consistent ${name} across all pointer receipts`, () => {
    assert.throws(() => validatePointerActivationReceipts(pointerMatrix(identity)))
  })
}

for (const change of ['truncate', 'replace', 'reorder']) {
  test(`rejects a pointer history change across presentations: ${change}`, () => {
    const receipts = pointerMatrix()
    const history = ['first', 'second', 'third']
    for (const [index, receipt] of receipts.entries()) {
      for (const activation of receipt.activations) {
        activation.writesBefore = history.slice(0, index)
        activation.writes = structuredClone(activation.writesBefore)
      }
    }
    receipts.reverse()
    validatePointerActivationReceipts(receipts)
    const writes = structuredClone(history)
    if (change === 'truncate') writes.length = 1
    if (change === 'replace') writes[0] = 'other input'
    if (change === 'reorder') writes.reverse()
    for (const activation of receipts[0].activations) {
      activation.writesBefore = writes
      activation.writes = structuredClone(writes)
    }
    assert.throws(() => validatePointerActivationReceipts(receipts))
  })
}

test('accepts empty pointer histories in unordered reports', () => {
  const receipts = pointerMatrix().reverse()
  for (const receipt of receipts) {
    for (const activation of receipt.activations) {
      activation.writesBefore = []
      activation.writes = []
    }
  }
  validatePointerActivationReceipts(receipts)
})

for (const change of ['insert', 'remove', 'replace']) {
  test(`rejects a pointer history change between clicks: ${change}`, () => {
    const receipts = pointerMatrix().reverse()
    const cmd = receipts[2].activations[1]
    const writes = cmd.writesBefore
    if (change === 'insert') writes.push('extra input')
    if (change === 'remove') writes.pop()
    if (change === 'replace') writes[0] = 'different input'
    cmd.writes = structuredClone(writes)
    assert.throws(() => validatePointerActivationReceipts(receipts))
  })
}

test('accepts a wrapped pointer target at revision zero', () => {
  const receipts = pointerMatrix().reverse()
  receipts[0].activations[0].target.token = '0:1:70:2:20:https://example.invalid/fixture'
  validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts)))
})

for (const token of [
  '   ',
  '00:1:1:1:31:https://example.invalid/fixture',
  '8:01:1:1:31:https://example.invalid/fixture',
  '8:1:01:1:31:https://example.invalid/fixture',
  '8:1:1:01:31:https://example.invalid/fixture',
  '8:1:1:1:031:https://example.invalid/fixture',
  '0:0:1:1:31:https://example.invalid/fixture',
  '8:1:0:1:31:https://example.invalid/fixture',
  '8:1:1:2:0:https://example.invalid/fixture',
  '8:2:1:1:31:https://example.invalid/fixture',
  '8:1:50:1:31:https://example.invalid/fixture',
  '9007199254740992:1:1:1:31:https://example.invalid/fixture',
  '8:1:1:1:9007199254740992:https://example.invalid/fixture',
  '8:1:1:1:31:',
  '8:1:x:1:31:https://example.invalid/fixture',
  '8:1:1:1:31:https://example.invalid/other',
  '8:1:1:1:31:https://example.invalid/other:https://example.invalid/fixture',
]) {
  test(`rejects pointer target token ${JSON.stringify(token)}`, () => {
    for (const index of [0, 1]) {
      const receipts = pointerMatrix()
      receipts[0].activations[index].target.token = token
      assert.throws(() => validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts))))
    }
  })
}

for (const field of ['x', 'y', 'left', 'top', 'right', 'bottom']) {
  test(`rejects pointer geometry changes between clicks: ${field}`, () => {
    const receipts = pointerMatrix().reverse()
    const cmd = receipts[2].activations[1]
    if (field === 'x' || field === 'y') {
      cmd.target[field] += 1
      cmd[field] = cmd.observations[0][field] = cmd.target[field]
    } else {
      cmd.bounds[field] += 1
    }
    assert.throws(() => validatePointerActivationReceipts(receipts))
  })
}

for (const [edge, axis, offset] of [
  ['left', 'x', -1],
  ['top', 'y', -1],
  ['right', 'x', 1],
  ['bottom', 'y', 1],
]) {
  test(`rejects a pointer target outside the ${edge} edge despite rounding tolerance`, () => {
    const receipts = pointerMatrix().reverse()
    for (const { bounds, target } of receipts[0].activations) {
      target[axis] += offset
      bounds[edge] = target[axis] + (offset < 0 ? 0 : 1)
    }
    assert.doesNotThrow(() => validatePointerActivationReceipts(receipts))
    for (const { bounds } of receipts[0].activations) bounds[edge] -= offset
    assert.throws(() => validatePointerActivationReceipts(receipts))
  })
}

test('accepts trusted passive and Cmd-click receipts for both Pi terminal surfaces', () => {
  const receipts = pointerMatrix().reverse()
  const validated = validatePointerActivationReceipts(receipts)
  assert.equal(validated.length, receipts.length)
  assert.deepEqual(validated[0].activations[0].writes, [
    { id: 'native-pi-hint-terminal', data: 'earlier native input' },
  ])
})

test('rejects Pi pointer receipts that lose trust, routing, or ownership evidence', () => {
  const invalid = [
    (r) => (r[0].activations[0].trusted = false),
    (r) => (r[0].activations[0].button = 2),
    (r) => (r[0].activations[1].metaKey = false),
    (r) => (r[0].activations[1].displayedAfter.sessionId = 'another-session'),
    (r) => (r[0].activations[1].terminalId = 'another-terminal'),
    (r) => (r[0].activations[1].writes = [{ id: 'native-pi-hint-terminal', data: 'leak' }]),
    (r) => (r[0].activations[0].opened = ['https://example.invalid/fixture']),
  ]
  for (const mutate of invalid) {
    const receipts = pointerMatrix()
    mutate(receipts)
    assert.throws(() => validatePointerActivationReceipts(receipts))
  }
})

const interruptionReceipt = (path, theme, contextIndex) => {
  const sandbox = `/fixture/${path}-${theme}`
  const owner = {
    account: 'isolated-native-fixture',
    remote: 'native-fixture/pi-links',
    provider: 'pi',
    sessionId: `pabcdef${String(contextIndex).padStart(6, '0')}`,
    terminalId: `codex-b051100a-7b6e-4d38-9520-${String(contextIndex).padStart(12, '0')}`,
  }
  const pid = 123 + contextIndex
  const native = { pid, ppid: 1, pgid: pid, start: 'same-second', command: 'pi', alive: true }
  const launch = {
    pid,
    contextIndex,
    argv: [
      '-f',
      `${sandbox}/policy.sb`,
      '/fixture/unpacked/dist/bundle/cli.js',
      '--model',
      'openai/fixture-model',
      '--models',
      'openai/fixture-model,openai/fixture-model-two',
      '--no-tools',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      '--no-mcp',
      '--session-dir',
      `${sandbox}/sessions`,
      '--session-id',
      `2271fa01-b29a-4d9e-a412-${String(contextIndex).padStart(12, '0')}`,
      '--append-system-prompt',
      'scratchpad guidance\nsecond line',
      '--',
      `Held initial ${path}-${theme}`,
    ],
  }
  const baseline = [{ id: owner.terminalId, data: 'prompt' }]
  const interruptedWrites = [...baseline, { id: owner.terminalId, data: '\u001b' }]
  const stage = (stream, requestCount, writes, recognized) => ({
    owner: structuredClone(owner),
    native: structuredClone(native),
    launch: structuredClone(launch),
    launchCount: contextIndex * 3 + 2,
    stream,
    requestCount,
    opened: [],
    writes,
    recognized,
  })
  return {
    path,
    theme,
    held: stage({ ordinal: 1, started: true, closed: false, completed: false }, 1, baseline, [
      'Held-open synthetic response.',
    ]),
    interrupted: stage(
      { ordinal: 1, started: true, closed: true, completed: false },
      1,
      interruptedWrites,
      ['interrupted'],
    ),
    recovery: {
      ...stage(
        { ordinal: 2, started: true, closed: true, completed: true },
        2,
        [
          ...structuredClone(interruptedWrites),
          { id: owner.terminalId, data: 'Recovery ' },
          { id: owner.terminalId, data: `${path}-${theme}\r` },
        ],
        ['Native fixture says hello.'],
      ),
      prompt: `Recovery ${path}-${theme}`,
      receivedPrompt: `Recovery ${path}-${theme}`,
    },
    escape: {
      key: 'Escape',
      code: 'Escape',
      trusted: true,
      modifiers: { alt: false, ctrl: false, meta: false, shift: false },
      target: 'terminal',
      terminalId: owner.terminalId,
    },
  }
}

const interruptionMatrix = () => {
  const first = interruptionReceipt('surface', 'light', 0)
  const second = interruptionReceipt('surface', 'dark', 2)
  const third = interruptionReceipt('agents', 'light', 4)
  const last = interruptionReceipt('agents', 'dark', 6)
  let previous = first.recovery
  for (const receipt of [second, third, last]) {
    for (const stage of [receipt.held, receipt.interrupted, receipt.recovery]) {
      stage.writes.unshift(...structuredClone(previous.writes))
      stage.opened = [...previous.opened, ...Array(4).fill('https://example.invalid/fixture')]
    }
    previous = receipt.recovery
  }
  return [last, first, third, second]
}

for (const stageName of ['held', 'interrupted', 'recovery']) {
  test('requires exact Pi interruption write fields from ' + stageName, () => {
    const receipts = JSON.parse(JSON.stringify(interruptionMatrix())).reverse()
    const index = receipts[0][stageName].writes.length - 1
    const { id, data } = receipts[0][stageName].writes[index]
    const snapshots = receipts
      .flatMap(({ held, interrupted, recovery }) => [held, interrupted, recovery])
      .filter((stage) => stage.writes.length > index)
    for (const stage of snapshots) stage.writes[index] = { data, id }
    assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
    for (const stage of snapshots) stage.writes[index].applied = false
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

test('rejects a non-fixture URL repeated throughout Pi interruption history', () => {
  const receipts = interruptionMatrix()
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery])
      if (stage.opened.length) stage.opened[0] = 'https://example.invalid/fixture?other'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

test('bounds historical Pi interruption writes in UTF-16 code units', () => {
  const receipts = interruptionMatrix()
  const limit = '🦊'.repeat(32768)
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery]) stage.writes[0].data = limit
  assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery]) stage.writes[0].data = limit + 'x'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

test('rejects a non-fixture terminal throughout Pi interruption write history', () => {
  const receipts = interruptionMatrix()
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery]) stage.writes[0].id = 'not-a-terminal'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

for (const field of ['writes', 'opened']) {
  for (const change of ['truncate', 'replace']) {
    test(`rejects Pi interruption cases that ${change} earlier ${field}`, () => {
      const receipts = interruptionMatrix()
      const { held, interrupted, recovery } = receipts[0]
      const length = held[field].length
      for (const stage of [held, interrupted, recovery]) {
        if (change === 'truncate') stage[field].splice(0, length)
        else if (field === 'writes') stage.writes[0].data = 'changed'
        else stage.opened[0] = 'https://other.invalid'
      }
      assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
    })
  }
}

test('accepts complete active-response interruption and recovery matrix', () => {
  const receipts = interruptionMatrix()
  assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
})

for (const index of [2, 18]) {
  test(`requires lossless Unicode in Pi interruption argument ${index}`, () => {
    for (const value of ['�🌍', '\ud800', '\udfff']) {
      const receipts = interruptionMatrix()
      for (const receipt of receipts)
        for (const stage of ['held', 'interrupted', 'recovery'])
          receipt[stage].launch.argv[index] =
            index === 2 ? '/' + value + '/dist/bundle/cli.js' : 'guidance ' + value
      const validate = () => validateActiveResponseInterruptionReceipts(receipts)
      if (value === '�🌍') assert.doesNotThrow(validate)
      else assert.throws(validate)
    }
  })
}

for (const terminalId of [
  'not-a-terminal',
  'pi-b051100a-7b6e-4d38-9520-123456789abc',
  'codex-B051100A-7B6E-4D38-9520-123456789ABC',
  'codex-b051100a-7b6e-1d38-9520-123456789abc',
  'codex-b051100a-7b6e-4d38-7520-123456789abc',
]) {
  test('rejects a consistent but impossible Pi terminal owner: ' + terminalId, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery, escape } = receipts[0]
    const original = held.owner.terminalId
    for (const stage of [held, interrupted, recovery]) {
      stage.owner.terminalId = terminalId
      for (const write of stage.writes) if (write.id === original) write.id = terminalId
    }
    escape.terminalId = terminalId
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const sessionId of [
  'session-6',
  'qabcdef012345',
  'pABCDEF012345',
  'pabcdef01234g',
  'pabcdef01234',
  'pabcdef0123456',
  ' pabcdef012345 ',
]) {
  test('rejects a consistent but impossible Pi host session: ' + sessionId, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery]) stage.owner.sessionId = sessionId
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const field of ['sessionId', 'terminalId']) {
  for (const padded of [false, true]) {
    test(`rejects a reused Pi interruption ${field} (padded: ${padded})`, () => {
      const receipts = interruptionMatrix()
      const original = receipts[3].held.owner[field]
      const duplicate = padded ? ` ${original} ` : original
      const receipt = receipts[0]
      const terminal = receipt.held.owner.terminalId
      for (const stage of [receipt.held, receipt.interrupted, receipt.recovery]) {
        stage.owner[field] = duplicate
        if (field === 'terminalId')
          for (const write of stage.writes) if (write.id === terminal) write.id = duplicate
      }
      if (field === 'terminalId') receipt.escape.terminalId = duplicate
      assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
    })
  }
}

for (const directory of ['/opt/.', '/opt//pi', '/opt/pkg/../pi']) {
  test(`rejects a shared noncanonical Pi bundle directory: ${directory}`, () => {
    const receipts = interruptionMatrix()
    for (const { held, interrupted, recovery } of receipts)
      for (const stage of [held, interrupted, recovery])
        stage.launch.argv[2] = `${directory}/dist/bundle/cli.js`
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

test('requires identical Pi system prompts across interruption cases in either order', () => {
  const receipts = interruptionMatrix()
  for (const receipt of receipts)
    for (const stage of [receipt.held, receipt.interrupted, receipt.recovery])
      stage.launch.argv[18] = 'Shared guidance\n🌍'
  const replay = () =>
    validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
  assert.doesNotThrow(replay)
  const changed = receipts[0]
  for (const stage of [changed.held, changed.interrupted, changed.recovery])
    stage.launch.argv[18] += ' '
  assert.throws(replay, /Inconsistent Pi interruption system prompt/)
  receipts.reverse()
  assert.throws(replay, /Inconsistent Pi interruption system prompt/)
})

test('requires the same Pi bundle path across interruption cases', () => {
  const receipts = interruptionMatrix()
  for (const receipt of receipts)
    for (const stage of ['held', 'interrupted', 'recovery'])
      receipt[stage].launch.argv[2] = '/π/dist/bundle/cli.js'
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
  for (const stage of ['held', 'interrupted', 'recovery'])
    receipts[3][stage].launch.argv[2] = '/other/dist/bundle/cli.js'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

test('requires a distinct Pi conversation for each fresh interruption case', () => {
  const receipts = interruptionMatrix()
  const original = receipts[0].held.launch.argv[16]
  const other = receipts[3].held.launch.argv[16]
  for (const id of [other, other.toUpperCase()]) {
    for (const stage of ['held', 'interrupted', 'recovery']) receipts[0][stage].launch.argv[16] = id
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  }
  for (const stage of ['held', 'interrupted', 'recovery'])
    receipts[0][stage].launch.argv[16] = original.toUpperCase()
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
})

for (const id of ['2271fa01-b29a-1d9e-a412-be4ec1ff7504', '2271fa01-b29a-4d9e-7412-be4ec1ff7504']) {
  test(`rejects a fresh Pi conversation outside UUIDv4: ${id}`, () => {
    const receipts = interruptionMatrix()
    for (const stage of ['held', 'interrupted', 'recovery']) receipts[0][stage].launch.argv[16] = id
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

test('allows Pi PID reuse across cases only with a different process start', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[0]
  const stages = [held, interrupted, recovery]
  for (const stage of stages) {
    stage.native = structuredClone(receipts[3].held.native)
    stage.launch.pid = stage.native.pid
  }
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  for (const stage of stages) stage.native.start = '  ' + stage.native.start + ' '
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  for (const stage of stages) stage.native.start = 'later'
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
})

test('distinguishes the largest Pi context index from the largest launch count', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[0]
  const stages = [held, interrupted, recovery]
  for (const stage of stages) {
    stage.launch.contextIndex = 2 ** 32 - 2
    stage.launchCount = 2 ** 32 - 1
  }
  const validate = () => validateActiveResponseInterruptionReceipts(receipts)
  assert.doesNotThrow(validate)
  for (const stage of stages) stage.launch.contextIndex = 2 ** 32 - 1
  assert.throws(validate)
  for (const stage of stages) {
    stage.launch.contextIndex = 2 ** 32 - 2
    stage.launchCount = 2 ** 32
  }
  assert.throws(validate)
})

for (const increment of [-1, 0, 1, 2, 3, 4]) {
  test(`checks a Pi launch count change of ${increment} between interruption cases`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery])
      stage.launchCount = receipts[2].held.launchCount + increment
    const validate = () => validateActiveResponseInterruptionReceipts(receipts)
    if (increment === 4) assert.doesNotThrow(validate)
    else assert.throws(validate, /launch count/)
  })
}

test('rejects a Pi context slot reused across interruption cases', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[3]
  for (const stage of [held, interrupted, recovery])
    stage.launch.contextIndex = receipts[1].held.launch.contextIndex
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

for (const directory of ['/fixture/unique/../new', '/fixture//new', '/fixture/./new', '']) {
  test(`rejects an impossible Pi sandbox at ${directory}/policy.sb even without reuse`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery]) {
      stage.launch.argv[1] = `${directory}/policy.sb`
      stage.launch.argv[14] = `${directory}/sessions`
    }
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const prefix of ['', 'other/../']) {
  test(`rejects a Pi sandbox reused across interruption cases via ${prefix}policy.sb`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[3]
    for (const stage of [held, interrupted, recovery]) {
      stage.launch.argv[1] = `/fixture/agents-dark/${prefix}policy.sb`
      stage.launch.argv[14] = `/fixture/agents-dark/${prefix}sessions`
    }
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

for (const [field, value] of [
  ['ppid', 123],
  ['pid', 2 ** 31],
  ['ppid', 2 ** 31],
  ['pgid', 2 ** 31],
]) {
  test(`rejects stable native Pi ${field} ${value} during interruption`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[1]
    for (const stage of [held, interrupted, recovery]) {
      stage.native[field] = value
      stage.launch.pid = stage.native.pid
    }
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const count of [1, 0, -1]) {
  test(`rejects a stable launch count of ${count} during interruption`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[1]
    for (const stage of [held, interrupted, recovery]) stage.launchCount = count
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const args of [
  ['--version'],
  ['--model'],
  ['--model', 'openai/fixture-model-two'],
  ['--model', 'openai/fixture-model', '--model', 'other'],
  ['--model', 'other', '--model', 'openai/fixture-model'],
  ['--model', 'openai/fixture-model', '--model=other'],
]) {
  test(`rejects interruption with invalid Pi model selection: ${args.join(' ')}`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery]) stage.launch.argv.splice(3, 2, ...args)
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

test('rejects a NUL in matching Pi sandbox and session paths', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[0]
  for (const stage of [held, interrupted, recovery]) {
    stage.launch.argv[1] = '/fixture/other\0/policy.sb'
    stage.launch.argv[14] = '/fixture/other\0/sessions'
  }
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

for (const [name, index, removed, ...options] of [
  ['NUL in the executable', 2, 1, '/fixture/other\0/dist/bundle/cli.js'],
  ['NUL in the system prompt', 18, 1, 'guidance\0more'],
  ['missing sandbox', 0, 3],
  ['foreign model list', 6, 1, 'other'],
  ['enabled tools', 7, 1, '--tools', 'bash'],
  ['external extension', 8, 1, '--extension', 'foreign'],
  ['missing skills guard', 9, 1],
  ['missing template guard', 10, 1],
  ['missing context guard', 11, 1],
  ['duplicate guard instead of MCP guard', 12, 1, '--no-tools'],
  ['extra extension', 19, 0, '--extension', 'foreign'],
  ['option replacing prompt separator', 19, 1, '--tools'],
]) {
  test(`rejects stable Pi interruption evidence with ${name}`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery])
      stage.launch.argv.splice(index, removed, ...options)
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

test('rejects interruption evidence that could mistake completion or stale recovery for success', () => {
  const cases = [
    (r) => {
      r.held.stream.closed = true
      r.held.stream.completed = true
    },
    (r) => {
      r.interrupted.stream.completed = true
    },
    (r) => {
      r.escape = undefined
    },
    (r) => {
      r.escape.trusted = false
    },
    (r) => {
      r.escape.terminalId = 'other'
    },
    (r) => {
      r.escape.modifiers.ctrl = true
    },
    (r) => {
      r.interrupted.writes.at(-1).data = 'ESC'
    },
    (r) => {
      r.recovery.receivedPrompt = `${r.recovery.prompt} stale`
    },
    (r) => {
      r.recovery.receivedPrompt = `prefix ${r.recovery.prompt}`
    },
    (r) => {
      r.recovery.stream.completed = false
    },
    (r) => {
      r.recovery.recognized = ['']
    },
    (r) => {
      r.held.owner.account = 'other'
    },
    (r) => {
      r.interrupted.owner.remote = 'other/repo'
    },
    (r) => {
      r.recovery.owner.provider = 'claude'
    },
    (r) => {
      r.recovery.owner.sessionId = 'other-session'
    },
    (r) => {
      r.recovery.owner.terminalId = 'other-terminal'
    },
    (r) => {
      r.recovery.native.pid = 124
      r.recovery.launch.pid = 124
    },
    (r) => {
      r.recovery.native.start = 'reused-pid'
    },
    (r) => {
      r.recovery.launch.argv = ['other']
    },
    (r) => {
      r.recovery.launchCount = 4
    },
    (r) => {
      r.interrupted.opened = ['https://example.invalid']
    },
    (r) => {
      r.recovery.writes = r.interrupted.writes
    },
    (r) => {
      r.recovery.writes.at(-1).data = 'wrong\r'
    },
    (r) => {
      r.recovery.writes.at(-1).data = r.recovery.writes.at(-1).data.trimEnd()
    },
    (r) => {
      r.recovery.writes.push({ id: 'terminal', data: 'f' })
    },
    (r) => {
      r.recovery.writes.at(-1).id = 'other'
    },
  ]
  for (const change of cases) {
    const receipts = interruptionMatrix()
    change(receipts[0])
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  }
  const complete = interruptionMatrix()
  assert.throws(() => validateActiveResponseInterruptionReceipts(complete.slice(1)))
  assert.throws(() => validateActiveResponseInterruptionReceipts([...complete, complete[0]]))
})

for (const openings of [0, 3, 4, 5]) {
  test(`replays ${openings} new Pi link openings between interruption cases`, () => {
    const receipts = JSON.parse(JSON.stringify(interruptionMatrix())).reverse()
    for (const { held, interrupted, recovery } of receipts) {
      if (held.launch.contextIndex < 4) continue
      for (const stage of [held, interrupted, recovery])
        stage.opened.splice(4, 4, ...Array(openings).fill('https://example.invalid/fixture'))
    }
    const replay = () => validateActiveResponseInterruptionReceipts(receipts)
    if (openings < 4) assert.throws(replay, /opening count/)
    else assert.doesNotThrow(replay)
  })
}

test('preserves earlier link openings while refusing new interruption openings', () => {
  const receipts = interruptionMatrix()
  for (const receipt of receipts) {
    for (const name of ['held', 'interrupted', 'recovery'])
      receipt[name].opened.unshift('https://example.invalid/fixture')
  }
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
  receipts[0].recovery.opened.push('https://example.invalid/fixture')
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

for (const stage of ['held', 'interrupted']) {
  test(`rejects a recovery reply already visible in the ${stage} capture`, () => {
    const receipts = interruptionMatrix()
    receipts[0][stage].recognized.push('NATIVE fixture,', 'says hello!')
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const stage of ['held', 'interrupted', 'recovery']) {
  test('checks every Pi OCR line in reordered ' + stage + ' JSON', () => {
    const receipts = interruptionMatrix().reverse()
    const lines = receipts[0][stage].recognized
    const replay = () =>
      validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
    lines.push('Status 🧵')
    replay()
    for (const invalid of ['\uD800', '\uDC00']) {
      lines[lines.length - 1] = 'Status ' + invalid
      assert.throws(replay, /Incomplete active-response interruption evidence/)
    }
  })
}

test('recognizes painted reply text spanning native OCR lines', () => {
  const receipts = interruptionMatrix()
  receipts[0].recovery.recognized = [
    ...receipts[0].held.recognized,
    'Native fixture',
    'says hello.',
  ]
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
})

for (const field of ['path', 'theme']) {
  test(`rejects an array in the account transition ${field}`, () => {
    const receipts = ['surface', 'agents'].flatMap((path) =>
      ['light', 'dark'].map((theme) => receipt(path, theme)),
    )
    receipts[0][field] = [receipts[0][field]]
    assert.throws(() => validateAccountTransitionReceipts(receipts))
  })
}

test('accepts one complete live ownership receipt for each caller and theme', () => {
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  receipts.reverse()
  assert.equal(validateAccountTransitionReceipts(receipts), receipts)
})

for (const field of ['start', 'command']) {
  test('checks Pi process ' + field + ' text across account transitions', () => {
    const receipts = ['surface', 'agents'].flatMap((path) =>
      ['light', 'dark'].map((theme) => receipt(path, theme)),
    )
    const stages = receipts.flatMap((entry) => entry.stages)
    for (const stage of stages) stage.native[field] = 'pi-🦊-�'
    validateAccountTransitionReceipts(receipts)
    for (const invalid of ['\0', '\ud800', '\udfff']) {
      for (const stage of stages) stage.native[field] = 'pi-' + invalid + '-text'
      assert.throws(
        () => validateAccountTransitionReceipts(receipts),
        /Incomplete account transition/,
      )
    }
  })

  test('checks Pi process ' + field + ' text across interruptions', () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    const stages = [held, interrupted, recovery]
    for (const stage of stages) stage.native[field] = 'pi-🦊-�'
    validateActiveResponseInterruptionReceipts(receipts)
    for (const invalid of ['\0', '\ud800', '\udfff']) {
      for (const stage of stages) stage.native[field] = 'pi-' + invalid + '-text'
      assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
    }
  })
}

for (const [name, identity] of [
  ['self-parenting process', { pid: 321, ppid: 321 }],
  ['out-of-range pid', { pid: 0x80000000 }],
  ['out-of-range ppid', { ppid: 0x80000000 }],
  ['out-of-range pgid', { pgid: 0x80000000 }],
]) {
  test(`rejects a retained ${name} across all account presentations`, () => {
    const receipts = ['surface', 'agents'].flatMap((path) =>
      ['light', 'dark'].map((theme) => receipt(path, theme)),
    )
    for (const entry of receipts) {
      for (const stage of entry.stages) Object.assign(stage.native, identity)
      entry.ownership.nativePid = entry.stages[0].native.pid
    }
    assert.throws(
      () => validateAccountTransitionReceipts(receipts),
      /Incomplete account transition/,
    )
  })
}

for (const [field, replacement] of [
  ['pid', 124],
  ['ppid', 2],
  ['pgid', 125],
  ['start', '2'],
  ['command', 'other-pi'],
]) {
  test(`rejects a different Pi ${field} throughout one account presentation`, () => {
    const receipts = ['surface', 'agents'].flatMap((path) =>
      ['light', 'dark'].map((theme) => receipt(path, theme)),
    )
    for (const stage of receipts[2].stages) stage.native[field] = replacement
    assert.throws(
      () => validateAccountTransitionReceipts(receipts),
      /Incomplete account transition/,
    )
  })
}

test('rejects missing, duplicate, or false-pass transition evidence', () => {
  const complete = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  assert.throws(() => validateAccountTransitionReceipts(complete.slice(1)))
  assert.throws(() => validateAccountTransitionReceipts([...complete, complete[0]]))
  const mutate = (change) =>
    complete.map((item, index) =>
      index === 0
        ? { ...item, stages: item.stages.map((stage, n) => (n === 1 ? change(stage) : stage)) }
        : item,
    )
  for (const change of [
    (stage) => ({ ...stage, sessionId: undefined }),
    (stage) => ({ ...stage, terminalId: 'different-terminal' }),
    (stage) => ({ ...stage, native: { ...stage.native, ppid: undefined } }),
    (stage) => ({ ...stage, native: { ...stage.native, alive: false } }),
    (stage) => ({ ...stage, stage: 'rejected-restored-a' }),
    (stage) => ({ ...stage, account: 'isolated-native-fixture' }),
    (stage) => ({ ...stage, opened: ['https://unexpected.invalid'] }),
    (stage) => ({ ...stage, writes: ['leaked'] }),
  ])
    assert.throws(() => validateAccountTransitionReceipts(mutate(change)))
})

for (const [change, boundary, replacement] of [
  ['reset within a visit', 2, []],
  ['reordering between themes', 4, ['b', 'a']],
  ['replacement between callers', 8, ['a', 'c']],
  ['truncation at fresh activation', 15, ['a']],
]) {
  test(`rejects Pi account input history ${change}`, () => {
    const receipts = ['surface', 'agents'].flatMap((path) =>
      ['light', 'dark'].map((theme) => receipt(path, theme)),
    )
    const stages = receipts.flatMap((item) => item.stages)
    for (const [index, stage] of stages.entries()) {
      stage.writesBefore = index < boundary ? ['a', 'b'] : replacement
      stage.writes = [...stage.writesBefore]
    }
    const report = JSON.parse(JSON.stringify(receipts.reverse()))
    assert.throws(() => validateAccountTransitionReceipts(report), /history/)
  })
}

test('allows preparation focus reports outside unchanged hint input windows', () => {
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  const stages = receipts.flatMap((item) => item.stages)
  for (const [index, stage] of stages.entries()) {
    stage.writesBefore = Array(index + 1).fill('\u001b[O')
    stage.writes = [...stage.writesBefore]
  }
  const report = JSON.parse(JSON.stringify(receipts.reverse()))
  assert.doesNotThrow(() => validateAccountTransitionReceipts(report))
})

for (const [name, stageIndex, change] of [
  ['native process replacement', 1, (s) => ({ ...s, native: { ...s.native, pid: 124 } })],
  ['native process start change', 1, (s) => ({ ...s, native: { ...s.native, start: 'later' } })],
  [
    'restored-account stale opening',
    2,
    (s) => ({ ...s, opened: ['https://example.invalid/fixture'] }),
  ],
  ['restored-account key leakage', 2, (s) => ({ ...s, writes: ['a'] })],
  ['missing fresh activation', 3, (s) => ({ ...s, opened: [] })],
  ['wrong fresh URL', 3, (s) => ({ ...s, opened: ['https://unexpected.invalid'] })],
  ['duplicate fresh activation', 3, (s) => ({ ...s, opened: [...s.opened, ...s.opened] })],
  ['fresh key leakage', 3, (s) => ({ ...s, writes: ['a'] })],
]) {
  test('rejects ' + name, () => {
    const receipts = ['surface', 'agents'].flatMap((path) =>
      ['light', 'dark'].map((theme) => receipt(path, theme)),
    )
    receipts[0].stages[stageIndex] = change(receipts[0].stages[stageIndex])
    assert.throws(() => validateAccountTransitionReceipts(receipts))
  })
}

test('rejects absent OS identity across every transition', () => {
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  for (const stage of receipts[0].stages) stage.native = { alive: true }
  assert.throws(() => validateAccountTransitionReceipts(receipts))
})
