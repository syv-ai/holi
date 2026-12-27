import assert from 'node:assert/strict'
import test from 'node:test'
import {
  validateAccountTransitionReceipts,
  validateActiveResponseInterruptionReceipts,
  validatePointerActivationReceipts,
  validateVaultNavigationReceipts,
} from './codex-link-hints-native-smoke-receipts.mjs'

const accountTerminal = 'codex-b051100a-7b6e-4d38-9520-123456789abc'
const otherTerminal = 'codex-12345678-1234-4234-8234-123456789abc'

const makeReceipt = (path, theme) => ({
  path,
  theme,
  action: 'account-a-b-a-fresh-activation',
  status: 'pass',
  stages: ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation'].map(
    (stage, index) => ({
      stage,
      account: [
        'isolated-native-fixture',
        'other',
        'isolated-native-fixture',
        'isolated-native-fixture',
      ][index],
      renderedAccount: [
        'isolated-native-fixture',
        'other',
        'isolated-native-fixture',
        'isolated-native-fixture',
      ][index],
      sessionId: 'p0123456789ab',
      terminalId: accountTerminal,
      native: { pid: 123, ppid: 1, pgid: 123, start: 'start', command: 'codex', alive: true },
      opened: index === 3 ? ['https://example.invalid/fixture'] : [],
      writesBefore: [],
      writes: [],
    }),
  ),
})
const matrix = () =>
  ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => makeReceipt(path, theme)),
  )

test('accepts account writes from the retained terminal in unordered reports', () => {
  const receipts = matrix().reverse()
  for (const receipt of receipts) {
    for (const stage of receipt.stages) {
      stage.terminalId = otherTerminal
      stage.writesBefore = [{ id: stage.terminalId, data: 'earlier input' }]
      stage.writes = structuredClone(stage.writesBefore)
    }
  }
  validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts)))
})

for (const [field, other] of [
  ['sessionId', 'pabcdef012345'],
  ['remote', 'fixture/codex-links-other'],
]) {
  test(`rejects consistent account input attributed to another ${field}`, () => {
    const receipts = matrix().reverse()
    const { terminalId, sessionId } = receipts[0].stages[0]
    const write = {
      id: terminalId,
      sessionId,
      remote: 'fixture/codex-links',
      data: 'earlier input',
    }
    for (const receipt of receipts) {
      for (const stage of receipt.stages) {
        stage.writesBefore = [write]
        stage.writes = [write]
      }
    }
    validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts)))
    write[field] = other
    assert.throws(() => validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts))))
  })
}

for (const id of ['', otherTerminal, ` ${accountTerminal} `]) {
  test(`rejects matching account writes with terminal ID ${JSON.stringify(id)}`, () => {
    const receipts = matrix()
    const stage = receipts[2].stages[1]
    stage.writesBefore = [
      { id: stage.terminalId, data: 'earlier input' },
      { id, data: 'other input' },
    ]
    stage.writes = structuredClone(stage.writesBefore)
    assert.throws(() => validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts))))
  })
}

for (const timing of ['initial', 'later']) {
  test('rejects navigation protocol claims in ' + timing + ' account input', () => {
    const receipts = matrix()
    const stages = receipts.flatMap((receipt) => receipt.stages)
    const input = { id: accountTerminal, data: 'reply', protocol: null }
    for (const stage of stages) {
      stage.writesBefore = [{ id: accountTerminal, data: 'prompt' }]
      if (timing === 'initial' || stage === stages.at(-1)) stage.writesBefore.push(input)
      stage.writes = [...stage.writesBefore]
    }
    receipts.reverse()
    const replay = () => validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts)))
    replay()
    for (const protocol of [{ replay: 0, kind: 'cursor-position', queryIndex: 0 }, false, 0, '']) {
      input.protocol = protocol
      assert.throws(replay, /Incomplete account transition/)
    }
  })
}

test('accepts growing account input history in reversed report order', () => {
  const receipts = matrix()
  const history = []
  for (const receipt of receipts) {
    for (const stage of receipt.stages) {
      stage.writesBefore = [...history]
      stage.writes = [...history]
      history.push({ id: stage.terminalId, data: String(history.length) })
    }
  }
  validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts.reverse())))
})

for (const [change, boundary, replacement] of [
  ['reset within a visit', 2, []],
  ['reordering between themes', 4, ['b', 'a']],
  ['replacement between callers', 8, ['a', 'c']],
  ['truncation at fresh activation', 15, ['a']],
]) {
  test(`rejects account input history ${change}`, () => {
    const receipts = matrix()
    const stages = receipts.flatMap((receipt) => receipt.stages)
    for (const [index, stage] of stages.entries()) {
      const history = index < boundary ? ['a', 'b'] : replacement
      stage.writesBefore = history.map((data) => ({ id: stage.terminalId, data }))
      stage.writes = structuredClone(stage.writesBefore)
    }
    const report = JSON.parse(JSON.stringify(receipts.reverse()))
    assert.throws(() => validateAccountTransitionReceipts(report), /history/)
  })
}

const checkAccountIdentity = (identity) => {
  const receipts = matrix()
  for (const receipt of receipts) {
    for (const stage of receipt.stages) Object.assign(stage.native, identity)
  }
  return validateAccountTransitionReceipts(receipts)
}

test('requires a possible native process even when every account stage agrees', () => {
  assert.doesNotThrow(() => checkAccountIdentity({ pid: 0x7fffffff, pgid: 0x7fffffff, ppid: 1 }))
  assert.doesNotThrow(() => checkAccountIdentity({ ppid: 0x7fffffff }))
  assert.throws(() => checkAccountIdentity({ pid: 42, ppid: 42 }), /Incomplete account transition/)
  for (const field of ['pid', 'ppid', 'pgid']) {
    assert.throws(
      () => checkAccountIdentity({ [field]: 0x80000000 }),
      /Incomplete account transition/,
    )
  }
})

for (const field of ['path', 'theme']) {
  test(`rejects an array in the account transition ${field}`, () => {
    const receipts = matrix()
    receipts[0][field] = [receipts[0][field]]
    assert.throws(() => validateAccountTransitionReceipts(receipts))
  })
}

test('accepts complete account transition evidence for the surface and theme matrix', () => {
  const receipts = matrix().reverse()
  assert.equal(validateAccountTransitionReceipts(receipts), receipts)
})

for (const [field, replacement] of Object.entries({
  sessionId: 'pabcdef012345',
  terminalId: otherTerminal,
  pid: 124,
  ppid: 2,
  pgid: 124,
  start: 'later',
  command: 'different command',
})) {
  test('rejects a different account-transition ' + field + ' across presentations', () => {
    const receipts = matrix()
    for (const stage of receipts[2].stages) {
      if (field in stage) stage[field] = replacement
      else stage.native[field] = replacement
    }
    assert.throws(
      () => validateAccountTransitionReceipts(receipts),
      /Incomplete account transition/,
    )
  })
}

for (const terminalId of [
  'other-terminal',
  ` ${accountTerminal} `,
  accountTerminal.toUpperCase(),
  'codex-b051100a-7b6e-1d38-9520-123456789abc',
  'codex-b051100a-7b6e-4d38-7520-123456789abc',
]) {
  test(`rejects a consistent non-fixture account terminal: ${terminalId}`, () => {
    const receipts = matrix()
    for (const receipt of receipts) {
      for (const stage of receipt.stages) {
        stage.terminalId = terminalId
        stage.writesBefore = stage.writes = [{ id: terminalId, data: 'input' }]
      }
    }
    assert.throws(() => validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts))))
  })
}

test('requires a nonblank string terminal ID even when all account stages agree', () => {
  for (const terminalId of [true, 42, '  ']) {
    const receipts = matrix()
    for (const receipt of receipts) {
      for (const stage of receipt.stages) stage.terminalId = terminalId
    }
    assert.throws(
      () => validateAccountTransitionReceipts(receipts),
      /Incomplete account transition/,
    )
  }
})

const pointerMatrix = (
  identity = {},
  terminalId = 'codex-b051100a-7b6e-4d38-9520-123456789abc',
  sessionId = 'p0123456789ab',
) =>
  ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => {
      const native = {
        pid: 123,
        ppid: 1,
        pgid: 123,
        start: 'start',
        command: 'codex',
        alive: true,
        ...identity,
      }
      const displayed = {
        path,
        theme,
        terminalId,
        account: 'isolated-native-fixture',
        remote: 'fixture/codex-links',
        provider: 'codex',
        sessionId,
        launchedFor: sessionId,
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
            observationsBefore: [],
            opened: modifier === 'meta' ? ['https://example.invalid/fixture'] : [],
            callbackCount: modifier === 'meta' ? 1 : 0,
            writesBefore: [{ id: terminalId, data: 'earlier native input' }],
            writes: [{ id: terminalId, data: 'earlier native input' }],
          }
        }),
      }
    }),
  )

for (const launchedFor of [null, 'pabcdef012345']) {
  test(`rejects an invalid original pointer launch owner: ${launchedFor}`, () => {
    const receipts = pointerMatrix().reverse()
    for (const receipt of receipts) delete receipt.launchedFor
    validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts)))
    receipts[2].launchedFor = launchedFor
    assert.throws(() => validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts))))
  })
}

test('rejects a terminal switch between pointer cases', () => {
  const receipts = pointerMatrix()
  const alternate = pointerMatrix({}, 'codex-12345678-1234-4234-8234-123456789abc')
  validatePointerActivationReceipts(JSON.parse(JSON.stringify(alternate.toReversed())))
  receipts[2] = alternate[2]
  assert.throws(() => validatePointerActivationReceipts(receipts))
})

test('rejects a session switch between pointer cases', () => {
  const receipts = pointerMatrix()
  receipts[1] = pointerMatrix({}, undefined, 'pabcdef123456')[1]
  assert.throws(() => validatePointerActivationReceipts(receipts))
})

for (const terminalId of [
  'other-terminal',
  ' codex-b051100a-7b6e-4d38-9520-123456789abc ',
  'codex-b051100a-7b6e-1d38-9520-123456789abc',
  'codex-b051100a-7b6e-4d38-7520-123456789abc',
]) {
  test(`rejects a consistent non-fixture pointer terminal: ${terminalId}`, () => {
    const receipts = pointerMatrix({}, terminalId)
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

test('limits each serialized account write to 65536 UTF-16 code units', () => {
  const receipts = matrix().reverse()
  const stage = receipts[0].stages.at(-1)
  const paste = { id: stage.terminalId, data: '😀'.repeat(32768) }
  stage.writesBefore = stage.writes = [{ id: stage.terminalId, data: 'earlier input' }, paste]
  validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts)))
  paste.data += 'x'
  assert.throws(() => validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts))))
})

test('limits each serialized pointer write to 65536 UTF-16 code units', () => {
  const receipts = pointerMatrix().reverse()
  const { terminalId, sessionId, remote, activations } = receipts[0]
  const paste = { id: terminalId, sessionId, remote, data: '😀'.repeat(32768) }
  for (const activation of activations) {
    activation.writesBefore.push(paste)
    activation.writes.push(paste)
  }
  validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts)))
  paste.data += 'x'
  assert.throws(() => validatePointerActivationReceipts(JSON.parse(JSON.stringify(receipts))))
})

for (const change of ['truncate', 'replace', 'reorder', 'redirect']) {
  test(`rejects a pointer history change across presentations: ${change}`, () => {
    const receipts = pointerMatrix()
    const history = ['first', 'second', 'third'].map((data) => ({
      id: receipts[0].terminalId,
      data,
    }))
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
    if (change === 'replace') writes[0].data = 'other input'
    if (change === 'reorder') writes.reverse()
    if (change === 'redirect') writes[0].id = 'another-terminal'
    for (const activation of receipts[0].activations) {
      activation.writesBefore = writes
      activation.writes = structuredClone(writes)
    }
    assert.throws(() => validatePointerActivationReceipts(receipts))
  })
}

for (const [field, value] of [
  ['id', ''],
  ['id', 'other-terminal'],
  ['sessionId', 'pabcdef012345'],
  ['remote', 'fixture/other'],
]) {
  test(`rejects consistent pointer write ownership mismatch: ${field}=${value}`, () => {
    const receipts = pointerMatrix().reverse()
    const { terminalId, sessionId, remote } = receipts[0]
    const write = {
      id: terminalId,
      data: 'more input',
      sessionId,
      remote,
      presentationEpoch: 1,
      applied: true,
      protocol: null,
    }
    for (const receipt of receipts) {
      for (const activation of receipt.activations) {
        activation.writesBefore.push(write)
        activation.writes.push(write)
      }
    }
    validatePointerActivationReceipts(receipts)
    write[field] = value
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

for (const change of ['insert', 'remove', 'replace', 'redirect']) {
  test(`rejects a pointer history change between clicks: ${change}`, () => {
    const receipts = pointerMatrix().reverse()
    const cmd = receipts[2].activations[1]
    const writes = cmd.writesBefore
    if (change === 'insert') writes.push({ id: receipts[2].terminalId, data: 'extra input' })
    if (change === 'remove') writes.pop()
    if (change === 'replace') writes[0].data = 'different input'
    if (change === 'redirect') writes[0].id = 'other-terminal'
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

test('accepts passive and Cmd-click receipts across the displayed surface matrix', () => {
  const receipts = pointerMatrix().reverse()
  assert.equal(validatePointerActivationReceipts(receipts), receipts)
})

test('rejects incomplete or unsafe pointer activation evidence', () => {
  const invalid = [
    (r) => r.splice(0, 1),
    (r) => r.push(structuredClone(r[0])),
    (r) => (r[0].activations[0].trusted = false),
    (r) => (r[0].activations[1].modifier = 'shift'),
    (r) => (r[0].activations[0].button = 2),
    (r) => (r[0].activations[1].x = -1),
    (r) => (r[0].activations[1].callbackCount = 0),
    (r) => (r[0].activations[1].callbackCount = 2),
    (r) => (r[0].activations[1].opened = []),
    (r) => (r[0].activations[0].opened = ['https://example.invalid/fixture']),
    (r) => (r[0].activations[0].writes = [{ id: r[0].terminalId, data: 'leak' }]),
    (r) => (r[1].native.pid = 124),
    (r) => (r[0].native.alive = false),
    (r) => delete r[0].activations[0].bounds,
    (r) => (r[0].activations[0].bounds.right = NaN),
    (r) => (r[0].activations[0].bounds.right = 20),
    (r) => (r[0].activations[0].y = 301),
    (r) => (r[0].activations[0].target.x = 130),
    (r) => (r[0].activations[0].terminalId = 'another-terminal'),
    (r) => (r[0].activations[0].displayedAfter.remote = 'another/vault'),
    (r) => (r[0].activations[0].displayedBefore.account = 'another-account'),
    (r) => r[0].activations[0].nativeAfter.pid++,
    (r) => {
      r[0].activations[0].nativeBefore.pid++
      r[0].activations[0].nativeAfter.pid++
    },
    (r) => (r[0].activations[0].observations = []),
    (r) => (r[0].activations[0].observations[0].trusted = false),
    (r) => r[0].activations[0].observations.push({ ...r[0].activations[0].observations[0] }),
    (r) => (r[0].activations[0].writesBefore = r[0].activations[0].writes = [null]),
    (r) => (r[0].activations[1].metaKey = false),
    (r) => (r[0].activations[0].ctrlKey = true),
    (r) => (r[0].activations[1].opened = ['https://wrong.invalid']),
    (r) => r[0].activations[1].opened.push('https://example.invalid/fixture'),
  ]
  for (const mutate of invalid) {
    const receipts = pointerMatrix()
    mutate(receipts)
    assert.throws(() => validatePointerActivationReceipts(receipts))
  }
})

test('rejects missing stages, changed ownership, writes, account, or URL evidence', () => {
  const invalid = [
    (r) => {
      r.stages.pop()
    },
    (r) => {
      r.stages[1].sessionId = 'different'
    },
    (r) => {
      r.stages[1].terminalId = otherTerminal
    },
    (r) => {
      r.stages[1].native.pid = 124
    },
    (r) => {
      r.stages[1].renderedAccount = 'isolated-native-fixture'
    },
    (r) => {
      r.stages[1].writes = [{ id: r.stages[1].terminalId, data: 'leak' }]
    },
    (r) => {
      r.stages[3].opened = []
    },
    (r) => {
      r.stages[3].opened.push('https://unexpected.invalid')
    },
  ]
  for (const mutate of invalid) {
    const receipts = matrix()
    mutate(receipts[0])
    assert.throws(() => validateAccountTransitionReceipts(receipts))
  }
  assert.throws(() => validateAccountTransitionReceipts(matrix().slice(1)))
})

const interruptionReceipt = (
  path,
  theme,
  contextIndex,
  previous,
  terminalId = `codex-b051100a-7b6e-4d38-9520-${String(contextIndex).padStart(12, '0')}`,
) => {
  const owner = {
    account: 'isolated-native-fixture',
    remote: 'fixture/codex-links',
    provider: 'codex',
    sessionId: `pabcdef${String(contextIndex).padStart(6, '0')}`,
    terminalId,
  }
  const threadId = `native-thread-${contextIndex}`
  const pid = 123 + contextIndex
  const native = { pid, ppid: 1, pgid: pid, start: 'same-time', command: 'codex', alive: true }
  const launch = {
    pid,
    contextIndex,
    argv: [
      '-f',
      `/owned/${contextIndex}/policy.sb`,
      '/bin/codex',
      '--no-daemon',
      '-c',
      'notify=["sh","-c","case \\"${HOLI_AGENT_SESSION:-}\\" in p*) ;; *) exit 0 ;; esac; case \\"$HOLI_AGENT_SESSION\\" in *[!0-9a-fp]*) exit 0 ;; esac; holi_dir=\\"${HOLI_AGENT_VAULT_ROOT:-}\\"; [ -n \\"$holi_dir\\" ] && [ -f \\"$holi_dir/.holi/vault\\" ] || exit 0; holi_env=\\"$holi_dir/.holi/state/bridge.local.env\\"; HOLI_BRIDGE_PORT=$(grep \'^HOLI_BRIDGE_PORT=\' \\"$holi_env\\" 2>/dev/null | head -n 1 | cut -d= -f2-); HOLI_BRIDGE_TOKEN=$(grep \'^HOLI_BRIDGE_TOKEN=\' \\"$holi_env\\" 2>/dev/null | head -n 1 | cut -d= -f2-); case \\"$HOLI_BRIDGE_PORT$HOLI_BRIDGE_TOKEN\\" in *[!0-9a-f]*) exit 0 ;; esac; if [ -n \\"$HOLI_BRIDGE_PORT\\" ] && [ -n \\"$HOLI_BRIDGE_TOKEN\\" ]; then printf \'%s\' \\"$1\\" | curl -s -m 2 -o /dev/null -H \'content-type: application/json\' --data-binary @- \\"http://127.0.0.1:$HOLI_BRIDGE_PORT/codex/turn-end?t=$HOLI_BRIDGE_TOKEN&session=$HOLI_AGENT_SESSION&generation=$HOLI_AGENT_GENERATION\\" >/dev/null 2>&1; fi; true","holi-notify"]',
      '-c',
      'tui.notifications=["approval-requested"]',
      '--',
      'Reply with a short fixture acknowledgement.',
    ],
  }
  const baseline = [...(previous?.writes ?? []), { id: terminalId, data: 'prompt' }]
  const interruptedWrites = [...baseline, { id: terminalId, data: '\u001b' }]
  const stage = (stream, requestCount, writes, recognized) => ({
    owner: structuredClone(owner),
    native: structuredClone(native),
    launch: structuredClone(launch),
    launchCount: contextIndex + 1,
    stream: { ...stream, requestIndex: stream.ordinal === 1 ? 1 : 3, threadId },
    turnRequestCount: requestCount,
    requestCount: requestCount + 1,
    requests: [
      { index: 1, source: 'user', threadId },
      { index: 2, source: 'thread_title', threadId: 'title-thread' },
      ...(requestCount === 2 ? [{ index: 3, source: 'user', threadId }] : []),
    ],
    opened: ['https://example.invalid/fixture'],
    writes: structuredClone(writes),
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
      ['Conversation interrupted — use /feedback if something went wrong.'],
    ),
    recovery: {
      ...stage(
        { ordinal: 2, started: true, closed: true, completed: true },
        2,
        [...interruptedWrites, { id: terminalId, data: `Recovery ${path}-${theme}\r` }],
        ['https://example.invalid/fixture', 'Allow this tool? Yes No. command example'],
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
      terminalId,
    },
  }
}

const interruptionMatrix = () => {
  const receipts = []
  for (const path of ['surface', 'agents']) {
    for (const theme of ['light', 'dark']) {
      receipts.push(interruptionReceipt(path, theme, receipts.length, receipts.at(-1)?.recovery))
    }
  }
  return receipts
}

for (const field of ['start', 'command']) {
  for (const [scenario, check] of [
    ['account', checkAccountIdentity],
    ['pointer', (identity) => validatePointerActivationReceipts(pointerMatrix(identity))],
    ['navigation', (identity) => validateVaultNavigationReceipts(navigationEvidence(identity))],
    [
      'interruption',
      (identity) => {
        const receipts = interruptionMatrix()
        const { held, interrupted, recovery } = receipts[0]
        for (const stage of [held, interrupted, recovery]) Object.assign(stage.native, identity)
        validateActiveResponseInterruptionReceipts(receipts)
      },
    ],
  ]) {
    test('checks native process ' + field + ' text during ' + scenario, () => {
      check({ [field]: 'codex-🦊-�' })
      for (const invalid of ['\0', '\ud800', '\udfff']) {
        assert.throws(() => check({ [field]: 'codex-' + invalid + '-text' }))
      }
    })
  }
}

for (const field of ['writes', 'opened']) {
  for (const change of ['truncate', 'replace']) {
    test(`rejects Codex cases that ${change} earlier ${field} history`, () => {
      const receipts = interruptionMatrix()
      const { held, interrupted, recovery } = receipts[3]
      for (const stage of [held, interrupted, recovery]) {
        if (change === 'truncate') stage[field].splice(0, receipts[2].recovery[field].length)
        else if (field === 'writes') stage.writes[0].data = 'changed'
        else stage.opened[0] = 'https://other.invalid'
      }
      assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
    })
  }
}

test('rejects a non-fixture URL repeated throughout Codex interruption history', () => {
  const receipts = interruptionMatrix()
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery])
      stage.opened[0] = 'https://example.invalid/fixture?other'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

test('bounds historical Codex interruption writes in UTF-16 code units', () => {
  const receipts = interruptionMatrix()
  const limit = '🦊'.repeat(32768)
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery]) stage.writes[0].data = limit
  assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery]) stage.writes[0].data = limit + 'x'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

for (const [field, invalid] of [
  ['sessionId', [42, 'not-a-session', ['p0123456789ab']]],
  ['remote', ['fixture/codex-links-other', null]],
]) {
  test('checks earlier terminal ' + field + ' in Codex interruption replay', () => {
    const receipts = interruptionMatrix().reverse()
    const prior = { id: 'codex-b051100a-7b6e-4d38-9520-000000000099', data: 'prior input' }
    for (const { held, interrupted, recovery } of receipts)
      for (const stage of [held, interrupted, recovery]) stage.writes.unshift(prior)
    const replay = () =>
      validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
    replay()
    Object.assign(prior, { sessionId: 'p0123456789ab', remote: 'fixture/codex-links' })
    replay()
    for (const value of invalid) {
      prior[field] = value
      assert.throws(replay, /Incomplete/)
    }
  })
}

test('binds each Codex interruption presentation epoch to one terminal in reordered JSON', () => {
  const receipts = interruptionMatrix().reverse()
  const earlier = { id: accountTerminal, data: 'earlier', presentationEpoch: 7 }
  for (const { held, interrupted, recovery } of receipts) {
    for (const stage of [held, interrupted, recovery]) {
      stage.writes.unshift(
        earlier,
        { ...earlier, data: 'repeat' },
        { ...earlier, presentationEpoch: 11 },
      )
    }
  }
  const last = receipts[0].recovery.writes.at(-1)
  const replay = () =>
    validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
  replay()
  last.presentationEpoch = 19
  replay()
  last.presentationEpoch = 11
  assert.throws(replay, /presentation epoch owner/)
})

for (const source of ['recorded owner', 'history only']) {
  test('binds Codex interruption writes to one session per terminal: ' + source, () => {
    const receipts = interruptionMatrix()
    const { terminalId, sessionId } = receipts[0].held.owner
    const id = source === 'recorded owner' ? terminalId : accountTerminal
    const late = { id, data: 'later input', sessionId }
    const { held, interrupted, recovery } = receipts[3]
    for (const stage of [held, interrupted, recovery]) {
      const earlier = source === 'history only' ? [{ id, data: 'earlier input', sessionId }] : []
      stage.writes.splice(
        receipts[2].recovery.writes.length,
        0,
        ...earlier,
        { id, data: 'compact' },
        late,
      )
    }
    const reversed = receipts.reverse()
    const replay = () =>
      validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(reversed)))
    replay()
    late.sessionId = reversed[2].held.owner.sessionId
    assert.throws(replay, /session/)
  })
}

test('rejects a non-fixture terminal throughout Codex interruption write history', () => {
  const receipts = interruptionMatrix()
  for (const { held, interrupted, recovery } of receipts)
    for (const stage of [held, interrupted, recovery]) stage.writes[0].id = 'not-a-terminal'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

for (const [field, other] of [
  ['sessionId', 'pabcdef012345'],
  ['remote', 'fixture/codex-links-other'],
]) {
  test(`rejects a conflicting ${field} in cumulative Codex interruption writes`, () => {
    const receipts = interruptionMatrix().reverse()
    const { terminalId, sessionId, remote } = receipts.at(-1).held.owner
    const writes = receipts.flatMap(({ held, interrupted, recovery }) =>
      [...held.writes, ...interrupted.writes, ...recovery.writes].filter(
        (write) => write.id === terminalId,
      ),
    )
    for (const write of writes) Object.assign(write, { sessionId, remote })
    validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
    for (const write of writes) write[field] = other
    assert.throws(
      () => validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts))),
      /Incomplete/,
    )
  })
}

for (const mode of ['account', 'interruption']) {
  test(
    'checks Codex presentation order across compact writes in reordered ' + mode + ' JSON',
    () => {
      const first = { id: accountTerminal, data: 'first', presentationEpoch: 7 }
      const last = { ...first, data: 'last', applied: false }
      const history = [first, { id: accountTerminal, data: 'compact' }, last]
      const account = mode === 'account'
      const receipts = (account ? matrix() : interruptionMatrix()).reverse()
      if (account) {
        for (const stage of receipts[0].stages) stage.writesBefore = stage.writes = history
      } else {
        for (const { held, interrupted, recovery } of receipts) {
          for (const stage of [held, interrupted, recovery]) stage.writes.unshift(...history)
        }
      }
      const validate = account
        ? validateAccountTransitionReceipts
        : validateActiveResponseInterruptionReceipts
      const replay = () => validate(JSON.parse(JSON.stringify(receipts)))
      replay()
      last.presentationEpoch = 19
      replay()
      last.presentationEpoch = 6
      assert.throws(replay, /presentation epoch/)
    },
  )
}

for (const [field, valid, invalid] of [
  ['applied', [false, true], [null, 0, 'false']],
  ['presentationEpoch', [1, Number.MAX_SAFE_INTEGER], [null, 0, -1, 1.5, '1', 2 ** 53]],
]) {
  test('checks historical ' + field + ' in Codex account replay', () => {
    const receipts = matrix().reverse()
    const input = { id: accountTerminal, data: 'later input' }
    for (const stage of receipts[0].stages) {
      stage.writesBefore = [{ id: accountTerminal, data: 'prompt' }, input]
      stage.writes = [...stage.writesBefore]
    }
    const replay = (value) => {
      input[field] = value
      validateAccountTransitionReceipts(JSON.parse(JSON.stringify(receipts)))
    }
    for (const value of valid) replay(value)
    for (const value of invalid) assert.throws(() => replay(value), /Incomplete account/)
  })

  test('checks historical ' + field + ' in Codex interruption replay', () => {
    const receipts = interruptionMatrix().reverse()
    const replay = (value) => {
      for (const { held, interrupted, recovery } of receipts) {
        for (const stage of [held, interrupted, recovery]) stage.writes[0][field] = value
      }
      validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
    }
    for (const value of valid) replay(value)
    for (const value of invalid) assert.throws(() => replay(value), /Incomplete/)
  })
}

for (const stage of ['held', 'interrupted', 'recovery']) {
  test('rejects navigation protocol claims in ' + stage + ' Codex interruption writes', () => {
    const receipts = interruptionMatrix().reverse()
    const index = receipts.at(-1)[stage].writes.length - 1
    const writes = receipts.flatMap(({ held, interrupted, recovery }) =>
      [held, interrupted, recovery].map((snapshot) => snapshot.writes[index]).filter(Boolean),
    )
    const replay = () =>
      validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
    for (const write of writes) write.protocol = null
    replay()
    for (const protocol of [{ replay: 0, kind: 'cursor-position', queryIndex: 0 }, false, 0, '']) {
      for (const write of writes) write.protocol = protocol
      assert.throws(replay, /Incomplete/)
    }
  })
}

for (const part of ['Escape', 'prompt', 'Enter']) {
  test('rejects unapplied ' + part + ' during Codex interruption replay', () => {
    const receipts = interruptionMatrix().reverse()
    const { held, interrupted, recovery } = receipts[0]
    const replay = () =>
      validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
    const { id } = recovery.writes.pop()
    recovery.writes.push({ id, data: recovery.prompt }, { id, data: '\r' })
    for (const stage of [held, interrupted, recovery])
      stage.writes[held.writes.length - 1].applied = false
    const writes = {
      Escape: [interrupted.writes.at(-1), recovery.writes.at(-3)],
      prompt: [recovery.writes.at(-2)],
      Enter: [recovery.writes.at(-1)],
    }
    for (const write of writes[part]) write.applied = true
    replay()
    for (const invalid of [false, null, 'true', 1]) {
      for (const write of writes[part]) write.applied = invalid
      assert.throws(replay, /Incomplete/)
    }
  })
}

test('accepts complete active-response interruption and recovery matrix', () => {
  const receipts = interruptionMatrix().reverse()
  assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
})

for (const id of [
  'terminal-3',
  'pi-b051100a-7b6e-4d38-9520-123456789abc',
  'codex-B051100A-7B6E-4D38-9520-123456789ABC',
  'codex-b051100a-7b6e-1d38-9520-123456789abc',
  'codex-b051100a-7b6e-4d38-7520-123456789abc',
]) {
  test('rejects impossible Codex interruption terminal ' + id, () => {
    const receipts = interruptionMatrix()
    receipts[3] = interruptionReceipt('agents', 'dark', 3, receipts[2].recovery, id)
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

for (const id of [
  'session-3',
  'qabcdef012345',
  'pABCDEF012345',
  'pabcdef01234g',
  'pabcdef01234',
  'pabcdef0123456',
  ' pabcdef012345 ',
]) {
  test('rejects impossible Codex interruption session ' + id, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[3]
    for (const stage of [held, interrupted, recovery]) stage.owner.sessionId = id
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

for (const padded of [false, true]) {
  test(`rejects a ${padded ? 'padded' : 'matching'} session ID reused across fresh Codex interruption cases`, () => {
    const receipts = interruptionMatrix()
    const id = receipts[0].held.owner.sessionId
    const { held, interrupted, recovery } = receipts[3]
    for (const stage of [held, interrupted, recovery]) {
      stage.owner.sessionId = padded ? ` ${id} ` : id
    }
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })

  test(`rejects a ${padded ? 'padded' : 'matching'} terminal ID reused across fresh Codex interruption cases`, () => {
    const receipts = interruptionMatrix()
    const id = receipts[0].held.owner.terminalId
    receipts[3] = interruptionReceipt(
      'agents',
      'dark',
      3,
      receipts[2].recovery,
      padded ? ` ${id} ` : id,
    )
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

for (const source of ['user', 'thread_title']) {
  test('checks native Codex thread text in reordered JSON for ' + source, () => {
    const receipts = interruptionMatrix().reverse()
    const { held, interrupted, recovery } = receipts[0]
    const replay = (threadId) => {
      for (const stage of [held, interrupted, recovery]) {
        if (source === 'user') stage.stream.threadId = threadId
        for (const request of stage.requests) {
          if (request.source === source) request.threadId = threadId
        }
      }
      validateActiveResponseInterruptionReceipts(JSON.parse(JSON.stringify(receipts)))
    }
    replay('thread-🧵')
    for (const invalid of ['thread\0id', 'thread-\uD800', '\uDC00-id']) {
      assert.throws(() => replay(invalid), /Incomplete active-response interruption evidence/)
    }
  })
}

test('rejects a user thread reused across fresh Codex interruption cases', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[3]
  for (const stage of [held, interrupted, recovery]) {
    stage.stream.threadId = receipts[0].held.stream.threadId
    for (const request of stage.requests) {
      if (request.source === 'user') request.threadId = stage.stream.threadId
    }
  }
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

test('accepts reordered Codex interruption cases after earlier launches and resumes', () => {
  const receipts = interruptionMatrix().reverse()
  for (const { held, interrupted, recovery } of receipts) {
    for (const stage of [held, interrupted, recovery]) {
      stage.launch.contextIndex += 2
      stage.launchCount += 3
    }
  }
  assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
})

test('bounds Codex interruption launch counts by the native PID array length limit', () => {
  for (const lastCount of [2 ** 32 - 1, 2 ** 32]) {
    const receipts = interruptionMatrix().reverse()
    for (const { held, interrupted, recovery } of receipts) {
      for (const stage of [held, interrupted, recovery]) {
        stage.launch.contextIndex += 1
        stage.launchCount += lastCount - receipts.length
      }
    }
    if (lastCount === 2 ** 32) {
      assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
    } else {
      assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
    }
  }
})

for (const [reason, contexts, counts] of [
  ['one launch for four cases', [0, 1, 2, 3], [1, 1, 1, 1]],
  ['fewer launches than contexts', [2, 3, 4, 5], [2, 3, 4, 5]],
  ['a resume before the first context', [0, 1, 2, 3], [2, 3, 4, 5]],
  ['a skipped launch', [0, 1, 2, 3], [1, 2, 4, 5]],
  ['a missing case', [0, 1, 3, 4], [1, 2, 4, 5]],
  ['reversed launch associations', [2, 3, 4, 5], [5, 4, 6, 7]],
]) {
  test(`rejects Codex interruption evidence with ${reason}`, () => {
    const receipts = interruptionMatrix()
    for (const [i, { held, interrupted, recovery }] of receipts.entries()) {
      for (const stage of [held, interrupted, recovery]) {
        stage.launch.contextIndex = contexts[i]
        stage.launchCount = counts[i]
      }
    }
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

test('accepts a recycled Codex PID with a later start across interruption cases', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[3]
  for (const stage of [held, interrupted, recovery]) {
    stage.native = { ...receipts[0].held.native, start: 'later' }
    stage.launch.pid = stage.native.pid
  }
  assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
})

for (const padding of ['', ' ']) {
  test(`rejects a reused Codex process generation ${padding ? 'with' : 'without'} start padding`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[3]
    for (const stage of [held, interrupted, recovery]) {
      stage.native = { ...receipts[0].held.native }
      stage.native.start += padding
      stage.launch.pid = stage.native.pid
    }
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

for (const policy of [
  '/policy.sb',
  '/unique//policy.sb',
  '/new/../unique/policy.sb',
  '/unique/./policy.sb',
]) {
  test(`rejects an impossible Codex sandbox policy even without reuse: ${policy}`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[3]
    for (const { launch } of [held, interrupted, recovery]) launch.argv[1] = policy
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const collision of ['context index', 'sandbox policy', 'aliased sandbox policy']) {
  test(`rejects a reused Codex ${collision} across interruption cases`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[3]
    for (const { launch } of [held, interrupted, recovery]) {
      if (collision === 'context index') launch.contextIndex = receipts[0].held.launch.contextIndex
      else if (collision === 'sandbox policy') launch.argv[1] = receipts[0].held.launch.argv[1]
      else launch.argv[1] = '/owned//0/./policy.sb'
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
  test(`rejects stable native Codex ${field} ${value} during interruption`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery]) {
      stage.native[field] = value
      stage.launch.pid = stage.native.pid
    }
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

test('rejects a stale held screen after transport cancellation', () => {
  const receipts = interruptionMatrix()
  receipts[0].interrupted.recognized = receipts[0].held.recognized
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

test('rejects an unrelated interruption message', () => {
  const receipts = interruptionMatrix()
  receipts[0].interrupted.recognized = ['Connection interrupted']
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
})

for (const launchCount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
  test(`rejects a stable invalid native launch count: ${launchCount}`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery]) stage.launchCount = launchCount
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const [name, index, removed, ...options] of [
  ['approval bypass', 8, 0, '--yolo'],
  ['sandbox override', 8, 0, '--sandbox', 'danger-full-access'],
  ['replaced notification command', 5, 1, 'notify=["sh","-c","true","holi-notify"]'],
  ['replaced notification policy', 7, 1, 'approval_policy="never"'],
  ['missing prompt separator', 8, 1],
  ['replaced prompt', 9, 1, 'another task'],
  ['extra argument after prompt', 10, 0, 'extra'],
]) {
  test(`rejects a stable Codex launch with ${name}`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery])
      stage.launch.argv.splice(index, removed, ...options)
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

for (const executable of ['/codex', '/opt//codex', '/opt/bin/../codex', '/opt/./codex']) {
  test(`rejects an impossible Codex executable shared by all cases: ${executable}`, () => {
    const receipts = interruptionMatrix()
    for (const { held, interrupted, recovery } of receipts)
      for (const stage of [held, interrupted, recovery]) stage.launch.argv[2] = executable
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

test('rejects a different Codex executable even when all stages of a case agree', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[3]
  for (const stage of [held, interrupted, recovery]) stage.launch.argv[2] = '/other/codex'
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

for (const [index, path] of [
  [1, 'policy'],
  [2, 'executable'],
]) {
  test('requires lossless Codex ' + path + ' paths across all stages', () => {
    for (const prefix of ['/truncated\0', '/high\ud800', '/low\udc00', '/�🌍']) {
      const receipts = interruptionMatrix()
      for (const { held, interrupted, recovery } of receipts)
        for (const stage of [held, interrupted, recovery])
          stage.launch.argv[index] = prefix + stage.launch.argv[index]
      if (prefix === '/�🌍') validateActiveResponseInterruptionReceipts(receipts)
      else assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
    }
  })
}

for (const argv of [
  ['codex', '--version'],
  ['-f', '/owned/other.sb', '/bin/codex', '--no-daemon'],
  ['-f', '/owned/policy.sb', '/bin/other', '--no-daemon'],
  ['-p', '/owned/policy.sb', '/bin/codex', '--no-daemon'],
  ['-f', '', '/bin/codex', '--no-daemon'],
  ['-f', '/owned/policy.sb', ' ', '--no-daemon'],
  ['-f', '/owned/policy.sb', '/bin/codex', '--model', '--no-daemon'],
]) {
  test(`rejects a stable invalid sandbox launch: ${argv.join(' ')}`, () => {
    const receipts = interruptionMatrix()
    const { held, interrupted, recovery } = receipts[0]
    for (const stage of [held, interrupted, recovery]) stage.launch.argv.splice(0, 4, ...argv)
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /Incomplete/)
  })
}

test('rejects interruption evidence that could mistake completion or stale recovery for success', () => {
  const cases = [
    (r) => {
      r.interrupted.stream.threadId = 'different-thread'
    },
    (r) => {
      r.recovery.stream.requestIndex = 2
    },
    (r) => {
      r.held.requests[1].source = 'user'
    },
    (r) => {
      r.interrupted.requests[0].threadId = 'replacement-thread'
    },
    (r) => {
      r.held.requestCount = 1
    },
    (r) => {
      r.recovery.requests = []
    },
    (r) => {
      r.interrupted.stream.closed = false
    },
    (r) => {
      r.interrupted.turnRequestCount = 2
    },
    (r) => {
      r.recovery.stream.ordinal = 1
    },
    (r) => {
      r.held.recognized = ['stale ready screen']
    },
    (r) => {
      r.recovery.writes = structuredClone(r.interrupted.writes)
    },
    (r) => {
      r.recovery.writes.at(-1).data = 'wrong prompt\r'
    },
    (r) => {
      r.escape.code = 'KeyF'
    },
    (r) => {
      delete r.held.native.start
    },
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
      r.recovery.launch.argv[5] = 'other'
    },
    (r) => {
      r.recovery.launchCount = 2
    },
    (r) => {
      r.interrupted.opened = ['https://example.invalid']
    },
    (r) => {
      r.recovery.writes.push({ id: 'other', data: '\u001b' })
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

test('rejects a link opened between Codex interruption cases in reordered JSON', () => {
  const receipts = JSON.parse(JSON.stringify(interruptionMatrix())).reverse()
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
  for (const { held, interrupted, recovery } of receipts.slice(0, 2))
    for (const stage of [held, interrupted, recovery])
      stage.opened.push('https://example.invalid/fixture')
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts), /history: opened/)
})

test('refuses a link opening during interruption with no earlier openings', () => {
  const receipts = interruptionMatrix()
  for (const receipt of receipts) {
    for (const name of ['held', 'interrupted', 'recovery']) receipt[name].opened = []
  }
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
  receipts[0].recovery.opened.push('https://example.invalid/fixture')
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

test('allows earlier transcript lines to remain visible but not a replayed final screen', () => {
  const receipts = interruptionMatrix()
  const { held, interrupted, recovery } = receipts[0]
  interrupted.recognized.unshift(...held.recognized)
  recovery.recognized.unshift(...interrupted.recognized)
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
  held.recognized = interrupted.recognized = recovery.recognized
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

for (const [stage, premature] of [
  ['held', ['Conversation', 'INTERRUPTED.']],
  ['held', ['Allow this tool? Yes No.', 'command example']],
  ['interrupted', ['Allow this tool? Yes No.', 'command example']],
]) {
  test(`rejects premature ${premature[0]} text in the ${stage} snapshot`, () => {
    const receipts = interruptionMatrix()
    receipts[0][stage].recognized.push(...premature)
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  })
}

test('recognizes painted reply text despite native URL punctuation misrecognition', () => {
  const receipts = interruptionMatrix()
  receipts[0].recovery.recognized = [
    'https:L/example.invalid/fixture',
    'Allow this tool? Yes No. command example',
  ]
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
})

for (const stage of ['held', 'interrupted', 'recovery']) {
  test('checks every Codex OCR line in reordered ' + stage + ' JSON', () => {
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
  receipts[0].recovery.recognized = ['Allow this tool? Yes No.', 'command example']
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
})

const navigationEvidence = (identity = {}) => {
  const owners = ['fixture/codex-links', 'fixture/codex-links-other'].map((remote, index) => ({
    remote,
    sessionId: index === 0 ? 'pabcdef012345' : 'p123456abcdef',
    terminalId: `codex-12345678-1234-4234-8234-123456789ab${index}`,
    registered: true,
    physicalIds: [
      {
        remote,
        sessionId: index === 0 ? 'pabcdef012345' : 'p123456abcdef',
        terminalId: `codex-12345678-1234-4234-8234-123456789ab${index}`,
        generation: `generation-${index}`,
        nativePid: 123 + index,
        receipt: null,
      },
    ],
    native: {
      pid: 123 + index,
      ppid: 1,
      pgid: 123 + index,
      start: `start-${index}`,
      command: 'codex',
      alive: true,
    },
    writes: [],
    ready: true,
  }))
  Object.assign(owners[0].native, identity)
  owners[0].physicalIds[0].nativePid = owners[0].native.pid
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => ({
      path,
      theme,
      action: 'vault-a-b-a-fresh-activation',
      status: 'pass',
      stages: [
        'initial-a',
        'rejected-b',
        'rejected-restored-a',
        'rejected-after-fresh-discovery',
        'fresh-activation',
      ].map((stage, index) => {
        const owner = owners[index === 1 ? 1 : 0]
        return {
          stage,
          owners: structuredClone(owners),
          presentation: {
            epoch: 10 + Math.min(index, 2),
            remote: owner.remote,
            sessionId: owner.sessionId,
            terminalId: owner.terminalId,
            account: 'isolated-native-fixture',
            path,
            theme,
            visible: true,
          },
          mainPresentation: {
            epoch: 20 + Math.min(index, 2),
            remote: owner.remote,
            sessionId: owner.sessionId,
            terminalId: owner.terminalId,
            live: true,
          },
          displayedTerminalId: owner.terminalId,
          selectedSessionId: owner.sessionId,
          staleAccepted: index === 0 ? null : false,
          freshDiscovered: index >= 3,
          freshUrl: index >= 3 ? 'https://example.invalid/fixture' : null,
          opened: index === 4 ? ['https://example.invalid/fixture'] : [],
          writesBefore: [],
          writes: [],
        }
      }),
    })),
  )
  for (const receipt of receipts) {
    const a = owners[0]
    const binding = (epoch, attachmentEpoch) => ({
      remote: a.remote,
      sessionId: a.sessionId,
      terminalId: a.terminalId,
      epoch,
      leaseId: `presentation-${epoch}`,
      attachmentEpoch,
      live: true,
    })
    const capturedOwner = {
      remote: a.remote,
      sessionId: a.sessionId,
      terminalId: a.terminalId,
      physicalIds: structuredClone(a.physicalIds),
      epoch: 20,
      leaseId: 'presentation-20',
      attachmentEpoch: 3,
    }
    receipt.delayedAttachment = {
      id: 'held-20',
      ...capturedOwner,
      captured: { order: 4, at: 104 },
      released: { order: 11, at: 111 },
      disposed: { order: 12, at: 112 },
      leaseLiveAtCapture: true,
      releaseReason: 'restored',
      leaseLiveAtRelease: false,
      staleRefused: true,
      detached: true,
      currentBefore: binding(22, 2),
      currentAfter: binding(22, 2),
    }
    receipt.recovery = {
      before: {
        binding: binding(22, 2),
        token: '8:1:1:1:2:https://example.invalid/fixture',
        revision: 8,
        nativeBytes: 100,
        deliveryOrder: 0,
      },
      probe: {
        ...binding(22, 2),
        order: 13,
        at: 113,
        input: 'f',
        applied: true,
        outputBefore: 100,
        deliveryBefore: 0,
        provenance: 'owned-native-editor-redraw',
      },
      after: {
        binding: binding(22, 2),
        token: '10:1:1:1:2:https://example.invalid/fixture',
        revision: 10,
        nativeBytes: 120,
        deliveryOrder: 14,
      },
      deliveries: [{ ...binding(22, 2), order: 14, at: 114, bytes: 20, nativeBytes: 120 }],
      rendererDeliveries: [
        {
          order: 14,
          remote: a.remote,
          terminalId: a.terminalId,
          displayedTerminalId: a.terminalId,
          selectedSessionId: a.sessionId,
          rendererEpoch: 12,
          bytes: 20,
          beforeToken: '8:1:1:1:2:https://example.invalid/fixture',
          invalidatedDuringDispatch: true,
          afterToken: '10:1:1:1:2:https://example.invalid/fixture',
        },
      ],
    }
    for (const [index, stage] of receipt.stages.entries()) {
      stage.mainPresentation.leaseId = `presentation-${stage.mainPresentation.epoch}`
      stage.mainPresentation.attachmentEpoch = 2
      stage.commit = {
        order: index === 0 ? 1 : index === 1 ? 5 : 8,
        at: index === 0 ? 101 : index === 1 ? 105 : 108,
        rendererEpoch: stage.presentation.epoch,
        ...stage.mainPresentation,
      }
      const actionOrder = [2, 6, 9, 15, 17][index]
      stage.actionBefore = {
        ...stage.mainPresentation,
        order: actionOrder,
        at: 100 + actionOrder,
        writes: [],
      }
      stage.actionAfter = {
        ...stage.mainPresentation,
        order: actionOrder + 1,
        at: 101 + actionOrder,
        writes: [],
      }
      stage.ownersBefore = structuredClone(stage.owners)
      stage.navigationWrites = []
      stage.protocolReplays = []
    }
  }
  for (const [receiptIndex, receipt] of receipts.entries()) {
    const advance = (value) => {
      if (!value || typeof value !== 'object') return
      for (const [key, field] of Object.entries(value)) {
        if (
          ['order', 'at', 'deliveryOrder', 'deliveryBefore'].includes(key) &&
          typeof field === 'number'
        )
          value[key] += receiptIndex * 20
        else if (['epoch', 'rendererEpoch'].includes(key) && typeof field === 'number')
          value[key] += receiptIndex * 3
        else if (key === 'leaseId')
          value[key] = `presentation-${Number(field.split('-')[1]) + receiptIndex * 3}`
        else advance(field)
      }
    }
    advance(receipt)
    receipt.delayedAttachment.id = `held-${receipt.delayedAttachment.epoch}`
  }
  return {
    receipts,
    writesAtAdmission: [],
    cleanup: {
      electronClosed: true,
      bridgeClosed: true,
      listenersAbsent: true,
      rootRemoved: true,
      owners: owners.map(({ remote, sessionId, terminalId, physicalIds }) => ({
        remote,
        sessionId,
        terminalId,
        physicalIds,
        drained: true,
        processesAbsent: true,
        groupAbsent: true,
        profileRemoved: true,
      })),
    },
  }
}

test('admits retained native vault navigation only with committed intermediate owners and complete cleanup', () => {
  const evidence = navigationEvidence()
  assert.equal(validateVaultNavigationReceipts(evidence), evidence)
})

test('rejects navigation that skips B or restores a different physical owner or stale authority', () => {
  const mutations = [
    (e) => e.receipts.pop(),
    (e) => e.receipts.push(structuredClone(e.receipts[0])),
    (e) => e.receipts[0].stages.splice(1, 1),
    (e) =>
      (e.receipts[0].stages[1].presentation.epoch = e.receipts[0].stages[0].presentation.epoch),
    (e) =>
      (e.receipts[0].stages[2].presentation.epoch = e.receipts[0].stages[0].presentation.epoch),
    (e) => (e.receipts[0].stages[1].mainPresentation.remote = 'fixture/codex-links'),
    (e) =>
      (e.receipts[0].stages[1].displayedTerminalId = e.receipts[0].stages[0].displayedTerminalId),
    (e) => (e.receipts[0].stages[1].selectedSessionId = e.receipts[0].stages[0].selectedSessionId),
    (e) => e.receipts[0].stages[1].owners.reverse(),
    (e) => {
      const owners = e.receipts[0].stages[1].owners
      ;[owners[0].physicalIds, owners[1].physicalIds] = [
        owners[1].physicalIds,
        owners[0].physicalIds,
      ]
    },
    (e) => e.receipts[0].stages[2].owners[0].physicalIds[0].nativePid++,
    (e) => (e.receipts[0].stages[1].owners[0].registered = false),
    (e) => (e.receipts[0].stages[1].owners[1].ready = false),
    (e) => (e.receipts[0].stages[3].staleAccepted = true),
    (e) => (e.receipts[0].stages[4].staleAccepted = true),
    (e) => (e.receipts[0].stages[3].freshDiscovered = false),
    (e) => e.receipts[0].stages[4].opened.push('https://example.invalid/fixture'),
    (e) => e.receipts[0].stages[1].opened.push('https://example.invalid/fixture'),
    (e) => (e.receipts[0].stages[4].freshUrl = 'https://wrong.invalid'),
    (e) => e.receipts[0].stages[2].writes.push({ id: 'terminal', data: 'leak' }),
    (e) => e.receipts[0].stages[2].owners[1].writes.push({ id: 'terminal', data: 'leak' }),
    (e) => (e.receipts[1].stages[0].owners[0].native.start = 'reused-pid'),
    (e) => delete e.cleanup,
    (e) => e.cleanup.owners.pop(),
    (e) => (e.cleanup.owners[0].drained = false),
    (e) => (e.cleanup.owners[1].processesAbsent = false),
    (e) => (e.cleanup.owners[0].groupAbsent = false),
    (e) => (e.cleanup.owners[1].profileRemoved = false),
    (e) => (e.cleanup.owners[1].physicalIds[0].generation = 'replacement'),
    (e) => (e.cleanup.listenersAbsent = false),
    (e) => (e.cleanup.rootRemoved = false),
    (e) => (e.cleanup.electronClosed = false),
    (e) => (e.cleanup.bridgeClosed = false),
  ]
  for (const mutate of mutations) {
    const evidence = navigationEvidence()
    mutate(evidence)
    assert.throws(() => validateVaultNavigationReceipts(evidence))
  }
})

test('existing receipts accept actual random session identities rather than a legacy fixture constant', () => {
  const accounts = matrix()
  for (const receipt of accounts)
    for (const stage of receipt.stages) stage.sessionId = 'pabcdef012345'
  assert.doesNotThrow(() => validateAccountTransitionReceipts(accounts))
  const pointers = pointerMatrix({}, undefined, 'pabcdef012345')
  assert.doesNotThrow(() => validatePointerActivationReceipts(pointers))
})

const navigationCancellation = (identity) => {
  const evidence = navigationEvidence(identity)
  evidence.cancelled = true
  evidence.owners = structuredClone(evidence.receipts[0].stages[0].owners)
  evidence.readiness = evidence.receipts[0].stages.slice(0, 2).map((stage) => ({
    ready: true,
    presentation: stage.presentation,
    mainPresentation: stage.mainPresentation,
    displayedTerminalId: stage.displayedTerminalId,
    selectedSessionId: stage.selectedSessionId,
  }))
  evidence.receipts = []
  return evidence
}

for (const [scenario, report] of [
  ['navigation', navigationEvidence],
  ['native-ready cancellation', navigationCancellation],
]) {
  for (const [name, identity] of [
    ['self-parenting process', { pid: 321, ppid: 321 }],
    ['out-of-range pid', { pid: 0x80000000 }],
    ['out-of-range ppid', { ppid: 0x80000000 }],
    ['out-of-range pgid', { pgid: 0x80000000 }],
  ]) {
    test(`rejects a retained ${name} during ${scenario}`, () => {
      const evidence = report(identity)
      assert.throws(
        () => validateVaultNavigationReceipts(evidence),
        /Missing distinct retained native owners/,
      )
    })
  }
}

for (const scenario of ['navigation', 'cancellation']) {
  test(`requires physical identity arrays for retained owners during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const snapshots = report.receipts.flatMap(({ stages }) =>
      stages.flatMap(({ owners, ownersBefore }) => [owners, ownersBefore]),
    )
    const physical = report.cleanup.owners[1].physicalIds[0]
    for (const invalid of [{ 0: physical, length: 1 }, [null]]) {
      for (const pair of [report.cleanup.owners, ...snapshots, report.owners].filter(Boolean)) {
        pair[1].physicalIds = invalid
      }
      assert.throws(
        () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report))),
        /Missing distinct retained native owners/,
      )
    }
  })
}

test('requires complete recovery hint tokens but allows wrapped links', () => {
  const report = navigationEvidence()
  const { before, after, rendererDeliveries } = report.receipts[0].recovery
  const [observation] = rendererDeliveries
  for (const [target, field] of [
    [before, 'token'],
    [after, 'token'],
    [observation, 'beforeToken'],
    [observation, 'afterToken'],
  ]) {
    const revision = target[field].split(':')[0]
    const token = (prefix) => prefix + ':https://example.invalid/fixture'
    for (const prefix of [
      revision + ':other:1:1:1:2',
      '0' + revision + ':1:1:1:2',
      revision + ':1:0:1:2',
      revision + ':2:1:1:2',
      revision + ':1:3:1:2',
      revision + ':1:1:1:9007199254740992',
    ]) {
      target[field] = token(prefix)
      assert.throws(
        () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report))),
        /Missing delayed native attachment or renderer recovery evidence/,
      )
    }
    target[field] = token(revision + ':1:75:2:5')
  }
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
})

test('rejects recovery delivery orders already used by other events', () => {
  const report = navigationEvidence()
  const [previous, current] = report.receipts
  const { before, probe } = current.recovery
  for (const event of [
    previous.stages[3].actionBefore,
    previous.stages[4].actionAfter,
    current.stages[2].commit,
    current.delayedAttachment.disposed,
  ]) {
    before.deliveryOrder = probe.deliveryBefore = event.order
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report))),
      /Missing delayed native attachment or renderer recovery evidence/,
    )
  }
})

test('keeps the last recovery delivery order across visits', () => {
  const report = navigationEvidence()
  const [first, next] = report.receipts.map((receipt) => receipt.recovery)
  first.before.deliveryOrder = first.probe.deliveryBefore = 0
  next.before.deliveryOrder = next.probe.deliveryBefore = first.after.deliveryOrder
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  next.before.deliveryOrder = next.probe.deliveryBefore = first.after.deliveryOrder - 1
  assert.throws(
    () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report))),
    /Missing delayed native attachment or renderer recovery evidence/,
  )
})

test('requires chronological recovery through fresh activation and the next visit', () => {
  const report = navigationEvidence()
  const [first, next] = report.receipts
  const { recovery, stages } = first
  const [delivery] = recovery.deliveries
  next.stages[0].commit.at = stages[4].actionAfter.at
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  for (const [event, at] of [
    [delivery, undefined],
    [delivery, recovery.probe.at - 1],
    [delivery, delivery.at + 0.5],
    [stages[3].actionBefore, delivery.at - 1],
    [stages[4].actionBefore, stages[3].actionAfter.at - 1],
    [next.stages[0].commit, stages[4].actionAfter.at - 1],
  ]) {
    const original = event.at
    event.at = at
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report))),
      /Missing delayed native attachment or renderer recovery evidence/,
    )
    event.at = original
  }
})

for (const cancelled of [false, true]) {
  test(`checks each retained owner write on ${cancelled ? 'cancellation' : 'completion'}`, () => {
    const report = cancelled ? navigationCancellation() : navigationEvidence()
    if (!cancelled) report.owners = structuredClone(report.receipts[0].stages[0].owners)
    const [owner, other] = report.owners
    const write = {
      id: owner.terminalId,
      remote: owner.remote,
      sessionId: owner.sessionId,
      data: 'x'.repeat(65536),
    }
    owner.writes = [write]
    validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
    for (const invalid of [
      null,
      { ...write, id: other.terminalId },
      { ...write, remote: other.remote },
      { ...write, sessionId: other.sessionId },
      { ...write, data: 1 },
      { ...write, data: write.data + 'x' },
    ]) {
      owner.writes = [write, invalid]
      assert.throws(
        () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report))),
        /retained native owners/,
      )
    }
  })
}

test('requires a boolean cancellation flag when supplied', () => {
  const report = navigationEvidence()
  report.cancelled = false
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  for (const cancelled of ['true', 'false', 1, 0, null, {}, []]) {
    report.cancelled = cancelled
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report))),
      /cancellation flag/,
    )
  }
})

test('checks recorded attachment liveness without requiring it in older reports', () => {
  const report = navigationEvidence()
  const validate = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  validate()
  for (const { delayedAttachment } of report.receipts) {
    for (const live of [false, null, 0, 1, 'true', 'false']) {
      delayedAttachment.live = live
      assert.throws(validate, /Missing delayed native attachment or renderer recovery evidence/)
    }
    delayedAttachment.live = true
    validate()
  }
})

test('requires the next safe attachment epoch for a delayed attachment', () => {
  const report = navigationEvidence()
  const { stages, delayedAttachment } = report.receipts[0]
  const { mainPresentation, commit, actionBefore, actionAfter } = stages[0]
  const validate = (initial, delayed) => {
    for (const binding of [mainPresentation, commit, actionBefore, actionAfter]) {
      binding.attachmentEpoch = initial
    }
    delayedAttachment.attachmentEpoch = delayed
    validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  }
  const max = Number.MAX_SAFE_INTEGER
  const missing = /Missing delayed native attachment or renderer recovery evidence/
  validate(max - 1, max)
  assert.throws(() => validate(max - 2, max), missing)
  assert.throws(() => validate(max, max + 1), missing)
})

test('binds each delayed attachment ID to the original presentation', () => {
  const report = navigationEvidence()
  const validate = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  validate()
  for (const { delayedAttachment, stages } of report.receipts) {
    const original = delayedAttachment.id
    for (const id of [
      `held-${stages[2].mainPresentation.epoch}`,
      `held-0${delayedAttachment.epoch}`,
      'foreign',
    ]) {
      delayedAttachment.id = id
      assert.throws(validate, /Missing delayed native attachment or renderer recovery evidence/)
    }
    delayedAttachment.id = original
  }
})

test('accounts for every native recovery delivery after the redraw probe', () => {
  const report = navigationEvidence()
  const { recovery, stages } = report.receipts.at(-1)
  const [first] = recovery.deliveries
  first.bytes = 8
  first.nativeBytes = recovery.before.nativeBytes + first.bytes
  recovery.rendererDeliveries[0].bytes = first.bytes
  for (const bytes of [5, 7]) {
    recovery.deliveries.push({
      ...first,
      order: ++recovery.after.deliveryOrder,
      bytes,
      nativeBytes: recovery.deliveries.at(-1).nativeBytes + bytes,
    })
  }
  const last = recovery.deliveries.at(-1)
  recovery.rendererDeliveries.push({
    ...recovery.rendererDeliveries[0],
    order: last.order,
    bytes: last.bytes,
    invalidatedDuringDispatch: false,
    afterToken: null,
  })
  for (const stage of stages.slice(3)) {
    stage.actionBefore.order += 2
    stage.actionAfter.order += 2
  }
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  const [initial, overlapping] = recovery.rendererDeliveries
  const token = (revision) => recovery.before.token.replace(/^[0-9]+/, String(revision))
  initial.beforeToken = overlapping.beforeToken = token(9)
  overlapping.afterToken = token(9)
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  overlapping.afterToken = null
  overlapping.invalidatedDuringDispatch = true
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  overlapping.invalidatedDuringDispatch = false
  for (const corrupt of [
    (r) => (r.before.deliveryOrder = r.probe.deliveryBefore = r.probe.order),
    (r) => (r.before.deliveryOrder = r.probe.deliveryBefore = r.after.deliveryOrder),
    (r) => r.deliveries[1].at--,
    (r) => r.deliveries[0].nativeBytes++,
    (r) => r.deliveries[1].bytes++,
    (r) => r.after.nativeBytes++,
    (r) => (r.rendererDeliveries[1].beforeToken = token(8)),
    (r) => (r.rendererDeliveries[1].beforeToken = token(11)),
    (r) => (r.rendererDeliveries[1].afterToken = token(8)),
    (r) => (r.rendererDeliveries[1].afterToken = token(11)),
    (r) => {
      r.rendererDeliveries[1].invalidatedDuringDispatch = true
      r.rendererDeliveries[1].afterToken = token(9)
    },
    (r) => {
      r.rendererDeliveries[0].beforeToken = token(7)
      r.rendererDeliveries[1].invalidatedDuringDispatch = true
      r.rendererDeliveries[1].afterToken = token(10)
    },
    (r) => (r.rendererDeliveries[1].beforeToken = null),
    (r) => (r.rendererDeliveries[1].beforeToken = 'invalid'),
    (r) => (r.rendererDeliveries[1].invalidatedDuringDispatch = 'yes'),
    (r) => (r.rendererDeliveries[1].afterToken = 42),
    (r) => delete r.rendererDeliveries[1].afterToken,
    (r) => r.rendererDeliveries.reverse(),
    (r) => r.rendererDeliveries.push(r.rendererDeliveries.at(-1)),
  ]) {
    const invalid = structuredClone(report)
    corrupt(invalid.receipts.at(-1).recovery)
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(invalid))),
      /Missing delayed native attachment or renderer recovery evidence/,
    )
  }
})

test('requires complete retained owner snapshots before navigation and each action', () => {
  const report = navigationEvidence()
  const first = report.receipts[0].stages[0]
  const last = report.receipts.at(-1).stages.at(-1)
  const validate = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  report.owners = structuredClone(first.owners)
  validate()
  report.owners[0].native.start += ' changed'
  assert.throws(
    validate,
    /Incomplete committed vault navigation evidence|Missing distinct retained native owners/,
  )
  report.owners = first.owners.toReversed()
  assert.throws(validate, /Missing distinct retained native owners/)
  report.owners = first.owners
  for (const before of [[...last.owners, last.owners[0]], { ...last.owners }]) {
    last.ownersBefore = before
    assert.throws(validate, /Incomplete committed vault navigation evidence/)
  }
})

test('binds readiness to the path and theme observed for each renderer visit', () => {
  const report = navigationEvidence()
  report.readiness = navigationCancellation().readiness
  const validate = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  validate()
  for (const receipt of report.receipts) {
    if (receipt.path === 'surface' && receipt.theme === 'light') continue
    report.readiness[1].presentation.epoch = receipt.stages[1].presentation.epoch
    assert.throws(validate, /Incomplete committed vault navigation evidence for readiness/)
  }
})

test('binds readiness to the terminal observed for each renderer visit', () => {
  const report = navigationEvidence()
  report.readiness = navigationCancellation().readiness
  const [a, b] = report.readiness
  const [initial, away, restored] = report.receipts[0].stages
  const validate = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(report)))
  a.presentation.epoch = initial.presentation.epoch - 1
  b.presentation.epoch = away.presentation.epoch
  validate()
  for (const stage of [initial, restored]) {
    b.presentation.epoch = stage.presentation.epoch
    assert.throws(validate, /Incomplete committed vault navigation evidence for readiness/)
  }
  b.presentation.epoch = restored.mainPresentation.epoch
  validate()
})

for (const scenario of ['restored presentation', 'readiness', 'cancellation']) {
  test(`requires native attachment and lease evidence for ${scenario}`, () => {
    const report = scenario === 'cancellation' ? navigationCancellation() : navigationEvidence()
    if (scenario === 'readiness') report.readiness = navigationCancellation().readiness
    const restored = report.receipts[0]?.stages[2].mainPresentation
    const withBinding = (fields) => {
      const copy = JSON.parse(JSON.stringify(report), (_, value) =>
        scenario === 'restored presentation' && value?.leaseId === restored.leaseId
          ? { ...value, ...fields }
          : value,
      )
      if (copy.readiness) Object.assign(copy.readiness[1].mainPresentation, fields)
      return JSON.parse(JSON.stringify(copy))
    }
    validateVaultNavigationReceipts(withBinding({ attachmentEpoch: 3 }))
    for (const fields of [
      { attachmentEpoch: 0 },
      { attachmentEpoch: -1 },
      { attachmentEpoch: 1.5 },
      { attachmentEpoch: '2' },
      { attachmentEpoch: Number.MAX_SAFE_INTEGER + 1 },
      { attachmentEpoch: undefined },
      { leaseId: 'presentation-999' },
      { leaseId: undefined },
    ]) {
      assert.throws(
        () => validateVaultNavigationReceipts(withBinding(fields)),
        /Incomplete committed vault navigation evidence|Cancellation did not observe/,
      )
    }
  })
}

test('admits native-ready cancellation only after both exact owners were committed and fully drained', () => {
  const evidence = navigationCancellation()
  assert.equal(validateVaultNavigationReceipts(evidence), evidence)
  for (const mutate of [
    (e) => e.readiness.pop(),
    (e) => (e.readiness[1].ready = false),
    (e) => (e.readiness[1].presentation.remote = 'fixture/codex-links'),
    (e) => (e.readiness[1].presentation.epoch = e.readiness[0].presentation.epoch),
    (e) => (e.readiness[1].mainPresentation.live = false),
    (e) => (e.owners[0].ready = false),
    (e) => (e.cleanup.owners[1].drained = false),
    (e) => (e.cleanup.rootRemoved = false),
  ]) {
    const incomplete = navigationCancellation()
    mutate(incomplete)
    assert.throws(() => validateVaultNavigationReceipts(incomplete))
  }
})

test('requires held old-a native completion after committed b and restored a with renderer output recovery', () => {
  for (const mutate of [
    (r) => delete r.delayedAttachment,
    (r) => (r.delayedAttachment.terminalId = r.stages[1].displayedTerminalId),
    (r) => (r.delayedAttachment.physicalIds[0].generation = 'substituted'),
    (r) => (r.delayedAttachment.leaseId = 'presentation-22'),
    (r) => (r.delayedAttachment.epoch = 22),
    (r) => (r.delayedAttachment.captured.order = r.stages[1].commit.order),
    (r) => (r.delayedAttachment.released.order = r.stages[2].commit.order),
    (r) => (r.delayedAttachment.released.at = 99),
    (r) => (r.delayedAttachment.disposed.order = r.delayedAttachment.released.order),
    (r) => (r.delayedAttachment.leaseLiveAtCapture = false),
    (r) => (r.delayedAttachment.leaseLiveAtRelease = true),
    (r) => (r.delayedAttachment.staleRefused = false),
    (r) => (r.delayedAttachment.detached = false),
    (r) => r.delayedAttachment.currentAfter.attachmentEpoch++,
    (r) => delete r.recovery,
    (r) => (r.recovery.probe.provenance = 'synthetic'),
    (r) => (r.recovery.probe.terminalId = r.stages[1].displayedTerminalId),
    (r) => (r.recovery.probe.applied = false),
    (r) => (r.recovery.probe.order = r.delayedAttachment.released.order),
    (r) => (r.recovery.after.revision = r.recovery.before.revision),
    (r) => (r.recovery.after.token = r.recovery.before.token),
    (r) => (r.recovery.after.nativeBytes = r.recovery.before.nativeBytes),
    (r) => r.recovery.after.binding.attachmentEpoch++,
    (r) => (r.recovery.deliveries = []),
    (r) => delete r.recovery.rendererDeliveries,
    (r) => (r.recovery.rendererDeliveries = []),
    (r) => r.recovery.rendererDeliveries[0].order--,
    (r) => r.recovery.rendererDeliveries[0].rendererEpoch--,
    (r) => r.recovery.rendererDeliveries[0].bytes++,
    (r) => (r.recovery.rendererDeliveries[0].displayedTerminalId = r.stages[1].displayedTerminalId),
    (r) => (r.recovery.rendererDeliveries[0].invalidatedDuringDispatch = false),
    (r) =>
      (r.recovery.rendererDeliveries[0].afterToken = r.recovery.rendererDeliveries[0].beforeToken),
    (r) => (r.recovery.rendererDeliveries[0].beforeToken = null),
    (r) => (r.recovery.deliveries[0].epoch = 20),
    (r) => (r.recovery.deliveries[0].order = r.recovery.probe.order),
    (r) => delete r.stages[1].ownersBefore,
    (r) => delete r.stages[1].actionBefore,
    (r) => (r.stages[1].actionBefore.order = r.stages[1].commit.order),
    (r) => (r.stages[1].actionAfter.order = r.stages[1].actionBefore.order),
    (r) => (r.stages[1].actionBefore.terminalId = r.stages[0].displayedTerminalId),
    (r) => r.stages[1].actionAfter.writes.push({ id: 'hidden-b', data: 'leak' }),
    (r) => r.stages[2].ownersBefore[1].writes.push({ id: 'hidden-b', data: 'leak' }),
  ]) {
    const evidence = navigationEvidence()
    mutate(evidence.receipts[0])
    assert.throws(() => validateVaultNavigationReceipts(evidence))
  }
})

test('accepts evidenced native remount replies but rejects arbitrary text and wrong-owner protocol writes', () => {
  const evidence = navigationEvidence()
  const receipt = evidence.receipts[0]
  const stage = receipt.stages[1]
  const owner = stage.owners[1]
  const replay = {
    remote: owner.remote,
    sessionId: owner.sessionId,
    terminalId: owner.terminalId,
    epoch: stage.mainPresentation.epoch,
    attachmentEpoch: 2,
    leaseId: `presentation-${stage.mainPresentation.epoch}`,
    live: true,
    outputBytes: 100,
    focusMode: '\x1b[?1004h',
    queries: [{ query: '\x1b[6n', reply: '\x1b[1;1R' }],
  }
  const replays = [replay, { ...replay, outputBytes: 110 }, { ...replay }]
  const writes = ['\x1b[O', '\x1b[1;1R'].map((data, index) => ({
    id: owner.terminalId,
    remote: owner.remote,
    sessionId: owner.sessionId,
    presentationEpoch: replay.epoch,
    applied: true,
    data,
    protocol: {
      replay: index === 0 ? 0 : 2,
      kind: index === 0 ? 'focus-out' : 'cursor-position',
      queryIndex: index === 0 ? null : 0,
    },
  }))
  stage.navigationWrites = structuredClone(writes)
  for (const following of receipt.stages.slice(1)) {
    following.writesBefore = structuredClone(writes)
    following.writes = structuredClone(writes)
    following.actionBefore.writes = structuredClone(writes)
    following.actionAfter.writes = structuredClone(writes)
    following.ownersBefore[1].writes = structuredClone(writes)
    following.owners[1].writes = structuredClone(writes)
    following.protocolReplays = [...replays]
  }
  for (const later of evidence.receipts.slice(1)) {
    for (const following of later.stages) {
      following.writesBefore = structuredClone(writes)
      following.writes = structuredClone(writes)
      following.actionBefore.writes = structuredClone(writes)
      following.actionAfter.writes = structuredClone(writes)
      following.ownersBefore[1].writes = structuredClone(writes)
      following.owners[1].writes = structuredClone(writes)
      following.protocolReplays = [...replays]
    }
  }
  for (const following of evidence.receipts.flatMap((row) => row.stages).slice(2)) {
    following.protocolReplays.push({ ...replay, outputBytes: 120 }, { ...replay, outputBytes: 140 })
  }
  const serialized = JSON.stringify(evidence)
  validateVaultNavigationReceipts(JSON.parse(serialized))
  for (const [focus, cursor] of [
    [0, 0],
    [2, 0],
  ]) {
    const invalid = JSON.parse(serialized, (key, value) =>
      key === 'protocol' && value
        ? { ...value, replay: value.kind === 'focus-out' ? focus : cursor }
        : value,
    )
    assert.throws(
      () => validateVaultNavigationReceipts(invalid),
      /Incomplete committed vault navigation evidence/,
    )
  }
  const [cursor] = replay.queries
  const secondQuery = (firstReply, consumed) =>
    JSON.parse(serialized, (key, value) => {
      if (key === 'queries') return [{ ...cursor, reply: firstReply }, cursor]
      if (value?.protocol?.kind === 'cursor-position') value.protocol.queryIndex = 1
      if (consumed && value?.protocol?.kind === 'focus-out') {
        value.data = firstReply
        value.protocol = { replay: 0, kind: 'cursor-position', queryIndex: 0 }
      }
      return value
    })
  validateVaultNavigationReceipts(secondQuery('\x1b[2;2R', false))
  for (const reply of ['\x1b[0;9R', '\x1b[1;0R', '\x1b[01;9R', '\x1b[1;09R']) {
    assert.throws(
      () => validateVaultNavigationReceipts(secondQuery(reply, false)),
      /Incomplete committed vault navigation evidence/,
    )
  }
  validateVaultNavigationReceipts(secondQuery('\x1b[24;80R', true))
  for (const reply of ['\x1b[9007199254740992;1R', '\x1b[1;9007199254740993R']) {
    for (const consumed of [false, true]) {
      assert.throws(
        () => validateVaultNavigationReceipts(secondQuery(reply, consumed)),
        /Incomplete committed vault navigation evidence/,
      )
    }
  }
  validateVaultNavigationReceipts(secondQuery(cursor.reply, true))
  assert.throws(
    () => validateVaultNavigationReceipts(secondQuery(cursor.reply, false)),
    /Incomplete committed vault navigation evidence/,
  )
  const withUnusedReplay = (fields) => {
    const report = JSON.parse(serialized)
    report.receipts
      .at(-1)
      .stages.at(-1)
      .protocolReplays.push({ ...replay, ...fields })
    return JSON.parse(JSON.stringify(report))
  }
  for (const [minimum, fields] of [
    [4, { focusMode: null }],
    [8, { queries: [] }],
    [12, {}],
    [16, { queries: [cursor, cursor] }],
  ]) {
    validateVaultNavigationReceipts(withUnusedReplay({ ...fields, outputBytes: minimum }))
    assert.throws(
      () =>
        validateVaultNavigationReceipts(withUnusedReplay({ ...fields, outputBytes: minimum - 1 })),
      /Incomplete committed vault navigation evidence/,
    )
  }
  const moved = { ...cursor, reply: '\x1b[1;2R' }
  for (const fields of [
    { outputBytes: 4, focusMode: null, queries: [moved] },
    { outputBytes: 12, queries: [moved] },
    { outputBytes: 16, queries: [cursor, moved] },
    { outputBytes: 16, queries: [moved, moved] },
    { outputBytes: 17, queries: [moved, cursor] },
    { outputBytes: 9, focusMode: null, queries: [moved, cursor] },
  ]) {
    assert.throws(
      () => validateVaultNavigationReceipts(withUnusedReplay(fields)),
      /Incomplete committed vault navigation evidence/,
    )
    validateVaultNavigationReceipts(
      withUnusedReplay({ ...fields, outputBytes: fields.outputBytes + 1 }),
    )
  }
  validateVaultNavigationReceipts(withUnusedReplay({ queries: [] }))
  validateVaultNavigationReceipts(withUnusedReplay({ queries: [cursor, cursor] }))
  validateVaultNavigationReceipts(
    withUnusedReplay({ queries: [], live: false, outputBytes: 0, focusMode: null }),
  )
  const earlier = receipt.stages[0].mainPresentation
  validateVaultNavigationReceipts(withUnusedReplay({ ...earlier, live: false, queries: [] }))
  validateVaultNavigationReceipts(withUnusedReplay({ attachmentEpoch: replay.attachmentEpoch + 1 }))
  const { readiness } = navigationCancellation()
  for (const [index, stage] of readiness.entries()) {
    stage.mainPresentation.epoch = index + 1
    stage.mainPresentation.leaseId = 'presentation-' + (index + 1)
  }
  const readyReport = withUnusedReplay({ epoch: 2, leaseId: 'presentation-2' })
  readyReport.readiness = readiness
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(readyReport)))
  const conflict = withUnusedReplay({ epoch: 1, leaseId: 'presentation-1' })
  conflict.readiness = readiness
  assert.throws(
    () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(conflict))),
    /Incomplete committed vault navigation evidence/,
  )
  const rendererEpoch = receipt.stages[0].presentation.epoch
  validateVaultNavigationReceipts(
    withUnusedReplay({ epoch: rendererEpoch, leaseId: `presentation-${rendererEpoch}` }),
  )
  for (const laterStage of [0, 1]) {
    const replayFirst = JSON.parse(serialized)
    const later = replayFirst.receipts[1].stages[laterStage].mainPresentation
    for (const stage of replayFirst.receipts.flatMap((row) => row.stages).slice(2)) {
      stage.protocolReplays.push({ ...replay, epoch: later.epoch, leaseId: later.leaseId })
    }
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(replayFirst))),
      /Incomplete committed vault navigation evidence/,
    )
  }
  const otherOwner = {
    remote: earlier.remote,
    sessionId: earlier.sessionId,
    terminalId: earlier.terminalId,
  }
  for (const fields of [
    {
      epoch: earlier.epoch,
      leaseId: earlier.leaseId,
      attachmentEpoch: earlier.attachmentEpoch + 1,
    },
    otherOwner,
    { ...otherOwner, attachmentEpoch: replay.attachmentEpoch + 1 },
    { remote: earlier.remote },
    { sessionId: earlier.sessionId },
    { terminalId: earlier.terminalId },
    { epoch: 0, leaseId: 'presentation-0' },
    { epoch: 1.5, leaseId: 'presentation-1.5' },
    { attachmentEpoch: 0 },
    { attachmentEpoch: Number.MAX_SAFE_INTEGER + 1 },
    { leaseId: earlier.leaseId },
    { leaseId: undefined },
    { live: 'false' },
    { outputBytes: 0, queries: [] },
    { outputBytes: 0, focusMode: null },
    { outputBytes: 0 },
    { outputBytes: -1 },
    { outputBytes: 1.5 },
    { outputBytes: Number.MAX_SAFE_INTEGER + 1 },
    { focusMode: 'off' },
    { focusMode: undefined },
    { queries: { 0: cursor } },
    { queries: [cursor, { ...cursor, query: 'other' }] },
    { queries: [cursor, { ...cursor, reply: [cursor.reply] }] },
    { queries: [cursor, { ...cursor, reply: 'other' }] },
  ]) {
    const invalid = withUnusedReplay(fields)
    assert.throws(
      () => validateVaultNavigationReceipts(invalid),
      /Incomplete committed vault navigation evidence/,
    )
  }
  for (const mutate of [
    (e) => e.receipts[1].stages[0].protocolReplays[0].outputBytes++,
    (e) => e.receipts[0].stages[3].protocolReplays.pop(),
    (e) => {
      const replays = e.receipts[1].stages[0].protocolReplays
      replays.push(replays.splice(3, 1)[0])
    },
  ]) {
    const invalid = JSON.parse(serialized)
    mutate(invalid)
    assert.throws(() => validateVaultNavigationReceipts(invalid))
  }
  for (const mutate of [
    (e) => (e.receipts[0].stages[1].protocolReplays = []),
    (e) => (e.receipts[0].stages[1].protocolReplays[0].focusMode = '\x1b[?1004l'),
    (e) => (e.receipts[0].stages[1].protocolReplays[2].queries = []),
    (e) => (e.receipts[0].stages[1].protocolReplays[0].live = false),
    (e) => (e.receipts[0].stages[1].protocolReplays[0].leaseId = 'presentation-20'),
    (e) =>
      (e.receipts[0].stages[1].protocolReplays[0].terminalId =
        e.receipts[0].stages[0].displayedTerminalId),
    (e) => (e.receipts[0].stages[1].navigationWrites[0].data = 'arbitrary text'),
    (e) => (e.receipts[0].stages[1].navigationWrites[1].data = '\x1b[9;9R'),
    (e) => e.receipts[0].stages[1].navigationWrites[0].presentationEpoch--,
    (e) =>
      (e.receipts[0].stages[1].navigationWrites[0].id =
        e.receipts[0].stages[0].displayedTerminalId),
  ]) {
    const invalid = structuredClone(evidence)
    mutate(invalid)
    assert.throws(() => validateVaultNavigationReceipts(invalid))
  }
})

const earlierTerminal = 'codex-12345678-1234-4234-8234-123456789abc'

const setAdmissionHistory = (evidence, history) => {
  evidence.writesAtAdmission = history
  for (const receipt of evidence.receipts) {
    for (const stage of receipt.stages) {
      stage.writesBefore = stage.writes = history
      stage.actionBefore.writes = stage.actionAfter.writes = history
    }
  }
}

for (const scenario of ['navigation', 'cancellation']) {
  test('checks historical presentation order at admission for ' + scenario, () => {
    const validate = (presentationEpoch) => {
      const evidence = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
      setAdmissionHistory(evidence, [
        { id: earlierTerminal, data: 'first', presentationEpoch: 4 },
        { id: earlierTerminal, data: 'input' },
        { id: earlierTerminal, data: 'last', presentationEpoch },
      ])
      validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
    }
    validate(4)
    validate(7)
    assert.throws(() => validate(3), /Missing immutable pre-navigation input history/)
  })

  test('checks historical replay order at admission for ' + scenario, () => {
    const validate = (replay) => {
      const evidence = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
      setAdmissionHistory(evidence, [
        {
          id: earlierTerminal,
          data: '\x1b[3;9R',
          protocol: { kind: 'cursor-position', replay: 4, queryIndex: 0 },
        },
        { id: earlierTerminal, data: 'input' },
        { id: earlierTerminal, data: 'more', protocol: null },
        {
          id: earlierTerminal,
          data: '\x1b[O',
          protocol: { kind: 'focus-out', replay, queryIndex: null },
        },
      ])
      validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
    }
    validate(7)
    for (const replay of [4, 3]) {
      assert.throws(() => validate(replay), /Missing immutable pre-navigation input history/)
    }
  })

  test('checks historical write metadata at admission for ' + scenario, () => {
    const evidence = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const replay = (fields) => {
      setAdmissionHistory(evidence, [{ id: earlierTerminal, data: 'input', ...fields }])
      validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
    }
    replay({})
    replay({ protocol: null })
    const focus = { kind: 'focus-out', replay: 0, queryIndex: null }
    const cursor = { kind: 'cursor-position', replay: 99, queryIndex: 0 }
    const reply = '\x1b[3;9R'
    replay({ protocol: focus, data: '\x1b[O' })
    replay({ protocol: cursor, data: reply })
    for (const fields of [
      { protocol: false },
      { protocol: {} },
      { protocol: focus },
      { protocol: { ...focus, queryIndex: 0 }, data: '\x1b[O' },
      { protocol: { ...cursor, kind: 'other' }, data: reply },
      { protocol: cursor },
      { protocol: cursor, data: '\x1b[03;9R' },
      { protocol: cursor, data: '\x1b[1;9007199254740992R' },
    ]) {
      assert.throws(() => replay(fields), /Missing immutable pre-navigation input history/)
    }
    for (const index of [-1, 0.5, '0', null, Number.MAX_SAFE_INTEGER + 1]) {
      for (const protocol of [
        { ...cursor, replay: index },
        { ...cursor, queryIndex: index },
      ]) {
        assert.throws(
          () => replay({ protocol, data: reply }),
          /Missing immutable pre-navigation input history/,
        )
      }
    }
    replay({ presentationEpoch: 1 })
    replay({ applied: false })
    replay({ presentationEpoch: Number.MAX_SAFE_INTEGER, applied: true })
    for (const presentationEpoch of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      assert.throws(
        () => replay({ presentationEpoch }),
        /Missing immutable pre-navigation input history/,
      )
    }
    for (const applied of [0, 'false', null]) {
      assert.throws(() => replay({ applied }), /Missing immutable pre-navigation input history/)
    }
  })

  test('checks historical vault remotes at admission for ' + scenario, () => {
    const evidence = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const owners = evidence.owners ?? evidence.receipts[0].stages[0].owners
    const write = { id: earlierTerminal, data: 'input' }
    setAdmissionHistory(evidence, [write])
    const replay = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
    for (const owner of owners) {
      write.remote = owner.remote
      replay()
    }
    for (const remote of ['native-fixture/pi-links', null, [owners[0].remote]]) {
      write.remote = remote
      assert.throws(replay, /Missing immutable pre-navigation input history/)
    }
  })

  test('checks historical session IDs at admission for ' + scenario, () => {
    const evidence = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const current = (evidence.owners ?? evidence.receipts[0].stages[0].owners)[0].sessionId
    const write = { id: earlierTerminal, sessionId: 'p0123456789ab', data: 'input' }
    setAdmissionHistory(evidence, [write])
    const replay = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
    replay()
    for (const sessionId of [[current], current, null, 42, 'p0123456789AB', 'p0123456789a']) {
      write.sessionId = sessionId
      assert.throws(replay, /Missing immutable pre-navigation input history/)
    }
  })

  test('checks historical terminal IDs at admission for ' + scenario, () => {
    const evidence = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const write = { id: earlierTerminal, data: 'input' }
    setAdmissionHistory(evidence, [write])
    const replay = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
    replay()
    for (const id of [
      'invalid',
      'pi-abcdef012345:codex-12345678-1234-4234-8234-123456789abc',
      [earlierTerminal],
    ]) {
      write.id = id
      assert.throws(replay, /Missing immutable pre-navigation input history/)
    }
  })
}

test('limits each serialized pre-navigation write to 65536 UTF-16 code units', () => {
  const evidence = navigationEvidence()
  const earlier = { id: earlierTerminal, sessionId: 'p0123456789ab', data: 'input' }
  const paste = { ...earlier, data: '😀'.repeat(32768) }
  setAdmissionHistory(evidence, [earlier, paste])
  validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
  paste.data += 'x'
  assert.throws(() => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence))))
})

test('preserves earlier acceptance inputs as an immutable prefix without classifying them as navigation', () => {
  const evidence = navigationEvidence()
  const history = [
    {
      id: earlierTerminal,
      data: 'native acceptance input',
      sessionId: 'p0123456789ab',
      remote: 'fixture/codex-links',
      presentationEpoch: 1,
      applied: true,
      protocol: null,
    },
  ]
  evidence.writesAtAdmission = structuredClone(history)
  for (const receipt of evidence.receipts) {
    for (const stage of receipt.stages) {
      stage.writesBefore = structuredClone(history)
      stage.writes = structuredClone(history)
      stage.actionBefore.writes = structuredClone(history)
      stage.actionAfter.writes = structuredClone(history)
    }
  }
  assert.doesNotThrow(() => validateVaultNavigationReceipts(evidence))
  for (const mutate of [
    (e) => delete e.writesAtAdmission,
    (e) => (e.receipts[0].stages[1].writesBefore[0].data = 'changed history'),
    (e) => (e.writesAtAdmission[0].sessionId = e.receipts[0].stages[0].owners[0].sessionId),
  ]) {
    const invalid = structuredClone(evidence)
    mutate(invalid)
    assert.throws(() => validateVaultNavigationReceipts(invalid))
  }
})
