import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validatePiVaultNavigationReceipts as validateVaultNavigationReceipts } from './pi-vault-hints-native-smoke-navigation.mjs'

const isolationSwitches = [
  '--no-tools',
  '--no-extensions',
  '--no-skills',
  '--no-prompt-templates',
  '--no-context-files',
  '--no-mcp',
]

const navigationEvidence = () => {
  const owners = ['native-fixture/pi-links', 'native-fixture/pi-links-other'].map(
    (remote, index) => ({
      remote,
      sessionId: index === 0 ? 'pabcdef012345' : 'p123456abcdef',
      terminalId: `pi-0123456789ab:codex-12345678-1234-4234-8234-123456789ab${index}`,
      registered: true,
      physicalIds: [
        {
          remote,
          sessionId: index === 0 ? 'pabcdef012345' : 'p123456abcdef',
          terminalId: `pi-0123456789ab:codex-12345678-1234-4234-8234-123456789ab${index}`,
          stateDirectory: `/owned/pi-${index}/pty-state-1`,
          argv: [
            '--model',
            'openai/fixture-model',
            '--models',
            'openai/fixture-model,openai/fixture-model-two',
            ...isolationSwitches,
            '--session-dir',
            `/owned/pi-${index}/sessions`,
            '--session-id',
            `12345678-1234-4234-8234-123456789ab${index}`,
          ],
          failure: null,
          nativePid: 123 + index,
          receipt: null,
        },
      ],
      native: {
        pid: 123 + index,
        ppid: 1,
        pgid: 123 + index,
        start: `start-${index}`,
        command: 'pi',
        alive: true,
      },
      writes: [],
      ready: true,
      pi: {
        conversationId: `12345678-1234-4234-8234-123456789ab${index}`,
        trustDenied: true,
        modelCompleted: true,
        containment: [
          {
            nativePid: 300 + index,
            stateDirectory: `/owned/pi-${index}/probe-state-1`,
            receipt: { drained: true },
            failure: null,
          },
        ],
      },
    }),
  )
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
            provider: 'pi',
            caller: path,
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
    (e) => (e.receipts[0].stages[1].mainPresentation.remote = 'native-fixture/pi-links'),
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
    (e) => (e.cleanup.owners[1].physicalIds[0].stateDirectory = 'replacement'),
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

const navigationCancellation = () => {
  const evidence = navigationEvidence()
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

for (const scenario of ['navigation', 'cancellation']) {
  test(`requires UUIDv4 Pi terminal IDs during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const [, second] = report.owners ?? report.receipts[0].stages[0].owners
    const validate = (uuid) => {
      const id = 'pi-0123456789ab:codex-' + uuid
      const serialized = JSON.stringify(report).replaceAll(second.terminalId, id)
      validateVaultNavigationReceipts(JSON.parse(serialized))
    }
    for (const variant of ['8', '9', 'a', 'B']) {
      validate('abcdef01-2345-4678-' + variant + 'ABC-def012345678')
    }
    for (const invalid of [
      'abcdef01-2345-1678-8abc-def012345678',
      'abcdef01-2345-4678-cabc-def012345678',
    ]) {
      assert.throws(() => validate(invalid), /Missing distinct retained native owners/, invalid)
    }
  })

  test(`requires distinct UUIDv4 Pi conversations during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const [first, second] = report.owners ?? report.receipts[0].stages[0].owners
    const validate = (conversationId) => {
      const serialized = JSON.stringify(report, (_, value) =>
        value === second.pi.conversationId ? conversationId : value,
      )
      validateVaultNavigationReceipts(JSON.parse(serialized))
    }
    validate('abcdef01-2345-4678-Babc-def012345678')
    for (const invalid of [
      first.pi.conversationId,
      first.pi.conversationId.toUpperCase(),
      'abcdef01-2345-1678-8abc-def012345678',
      'abcdef01-2345-4678-cabc-def012345678',
    ]) {
      assert.throws(() => validate(invalid), /Missing distinct retained native owners/, invalid)
    }
  })

  for (const [label, flag, expected, wrong] of [
    [
      'model list',
      '--models',
      'openai/fixture-model,openai/fixture-model-two',
      'openai/fixture-model',
    ],
    ['session directory', '--session-dir', '/owned/pi-1/sessions', '/owned/pi-0/sessions'],
  ]) {
    test(`requires exactly one effective fixture Pi ${label} during ${scenario}`, () => {
      const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
      const [, second] = report.owners ?? report.receipts[0].stages[0].owners
      const pair = [flag, expected]
      const validate = (...suffix) => {
        const serialized = JSON.stringify(report, (key, value) => {
          if (key !== 'argv' || !value.includes(second.pi.conversationId)) return value
          const index = value.indexOf(flag)
          return [...value.slice(0, index), ...value.slice(index + 2), ...suffix]
        })
        validateVaultNavigationReceipts(JSON.parse(serialized))
      }
      validate('--name', flag, ...pair, '--', flag)
      for (const suffix of [
        [],
        [flag],
        [flag, wrong],
        [...pair, ...pair],
        [flag, wrong, ...pair],
        ['--name', ...pair],
        ['--', ...pair],
      ]) {
        assert.throws(() => validate(...suffix), /Missing distinct retained native owners/)
      }
    })
  }

  for (const flag of isolationSwitches) {
    test(`requires an effective Pi isolation switch ${flag} during ${scenario}`, () => {
      const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
      const validate = (...suffix) => {
        const serialized = JSON.stringify(report, (key, value) =>
          key === 'argv' ? [...value.filter((arg) => arg !== flag), ...suffix] : value,
        )
        validateVaultNavigationReceipts(JSON.parse(serialized))
      }
      validate(flag)
      for (const suffix of [[], ['--name', flag], ['--', flag]]) {
        assert.throws(() => validate(...suffix), /Missing distinct retained native owners/)
      }
    })
  }

  for (const [problem, extra] of [
    ['non-string argument', [null]],
    ['NUL in an option value', ['--name', 'before\0after']],
    ['NUL after the terminator', ['--', 'text\0']],
    ['duplicate model', ['--model', 'openai/fixture-model-two']],
    ['duplicate session', ['--session-id', '12345678-1234-4234-8234-123456789aff']],
    ...[
      ['--no-session'],
      ['--session', 'somewhere'],
      ['--fork', 'somewhere'],
      ['--resume'],
      ['-r'],
      ['--continue'],
      ['-c'],
    ].map((extra) => [`conflicting ${extra[0]} selector`, extra]),
  ]) {
    test(`rejects a ${problem} in Pi launch arguments during ${scenario}`, () => {
      const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
      const serialized = JSON.stringify(report, (key, value) =>
        key === 'argv' ? [...value, ...extra] : value,
      )
      assert.throws(
        () => validateVaultNavigationReceipts(JSON.parse(serialized)),
        /Missing distinct retained native owners/,
      )
    })
  }

  test(`rejects a required Pi launch option consumed as a value during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const serialized = JSON.stringify(report, (key, value) => {
      if (key !== 'argv') return value
      const sessionOption = value.indexOf('--session-id')
      return [...value.slice(0, sessionOption), '--name', ...value.slice(sessionOption)]
    })
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(serialized)),
      /Missing distinct retained native owners/,
    )
  })

  test(`rejects required Pi launch options after the terminator during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const serialized = JSON.stringify(report, (key, value) =>
      key === 'argv' ? ['--', ...value] : value,
    )
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(serialized)),
      /Missing distinct retained native owners/,
    )
  })

  test(`allows Pi launch option values and positional text during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const serialized = JSON.stringify(report, (key, value) =>
      key === 'argv'
        ? [...value, '--name', '--resume', 'ordinary text', '--', '--no-session', '', 'literal\\0']
        : value,
    )
    validateVaultNavigationReceipts(JSON.parse(serialized))
  })

  for (const [problem, directory] of [
    ['shared', 'pi-0'],
    ['parent traversal in', 'other/../pi-1'],
    ['dot segments in', './pi-1'],
    ['empty segments in', '/pi-1'],
    ['embedded NUL in', 'pi-\0'],
  ]) {
    test(`rejects ${problem} Pi state directories during ${scenario}`, () => {
      const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
      const serialized = JSON.stringify(report, (key, value) =>
        key === 'stateDirectory' || value === '/owned/pi-1/sessions'
          ? value.replace('/pi-1/', '/' + directory + '/')
          : value,
      )
      assert.throws(
        () => validateVaultNavigationReceipts(JSON.parse(serialized)),
        /Missing distinct retained native owners/,
      )
    })
  }

  test(`requires a sibling probe directory during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    const serialized = JSON.stringify(report, (key, value) =>
      key === 'stateDirectory' || (typeof value === 'string' && value.endsWith('/sessions'))
        ? '/pty-state-1-root' + value
        : value,
    )
    validateVaultNavigationReceipts(JSON.parse(serialized))
    const wrongParent = JSON.stringify(JSON.parse(serialized), (key, value) =>
      key === 'stateDirectory' && value.endsWith('/probe-state-1')
        ? value
            .replace('/pty-state-1-root', '/probe-state-1-root')
            .replace(/probe-state-1$/, 'pty-state-1')
        : value,
    )
    assert.throws(
      () => validateVaultNavigationReceipts(JSON.parse(wrongParent)),
      /Missing distinct retained native owners/,
    )
  })

  test(`requires a containment probe array during ${scenario}`, () => {
    const report = scenario === 'navigation' ? navigationEvidence() : navigationCancellation()
    for (const invalid of [
      ([probe]) => ({ 0: probe, length: 1 }),
      () => undefined,
      () => null,
      () => [null],
      ([probe]) => [probe, probe],
    ]) {
      const serialized = JSON.stringify(report, (key, value) =>
        key === 'containment' ? invalid(value) : value,
      )
      assert.throws(
        () => validateVaultNavigationReceipts(JSON.parse(serialized)),
        /Missing distinct retained native owners/,
      )
    }
  })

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
    (e) => (e.readiness[1].presentation.remote = 'native-fixture/pi-links'),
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
    (r) => (r.delayedAttachment.physicalIds[0].stateDirectory = 'substituted'),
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
    leaseId: replay.leaseId,
    attachmentEpoch: replay.attachmentEpoch,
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
    (e) => e.receipts[0].stages[1].writes[0].attachmentEpoch++,
    (e) => (e.receipts[0].stages[1].writes[0].leaseId = 'retired'),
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

const earlierTerminal = 'pi-abcdef012345:codex-12345678-1234-4234-8234-123456789abc'

const setAdmissionHistory = (evidence, history) => {
  evidence.writesAtAdmission = history
  for (const receipt of evidence.receipts) {
    for (const stage of receipt.stages) {
      stage.writesBefore = stage.writes = history
      stage.actionBefore.writes = stage.actionAfter.writes = history
    }
  }
}

test('rejects a recovery delivery that reuses a Pi write order', () => {
  const evidence = JSON.parse(JSON.stringify(navigationEvidence()), (key, value) =>
    ['order', 'deliveryOrder', 'deliveryBefore'].includes(key) && value > 0 ? value + 1 : value,
  )
  const write = { id: earlierTerminal, data: 'input', order: 1, at: 100 }
  setAdmissionHistory(evidence, [write])
  const validate = () => validateVaultNavigationReceipts(JSON.parse(JSON.stringify(evidence)))
  validate()
  const { before, probe } = evidence.receipts[0].recovery
  before.deliveryOrder = probe.deliveryBefore = write.order
  assert.throws(validate, /delivery order/)
})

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
    replay({ leaseId: 'presentation-1' })
    replay({ attachmentEpoch: 1 })
    replay({
      presentationEpoch: Number.MAX_SAFE_INTEGER,
      leaseId: 'presentation-9007199254740991',
      attachmentEpoch: Number.MAX_SAFE_INTEGER,
    })
    for (const fields of [
      { presentationEpoch: 1, leaseId: 'presentation-9' },
      { leaseId: null },
      { leaseId: ['presentation-1'] },
      { leaseId: 'retired-1' },
      { leaseId: 'presentation-0' },
      { leaseId: 'presentation-01' },
      { leaseId: 'presentation-9007199254740992' },
    ]) {
      assert.throws(() => replay(fields), /Missing immutable pre-navigation input history/)
    }
    replay({ presentationEpoch: Number.MAX_SAFE_INTEGER, applied: true })
    for (const epoch of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      assert.throws(
        () => replay({ attachmentEpoch: epoch }),
        /Missing immutable pre-navigation input history/,
      )
      assert.throws(
        () => replay({ presentationEpoch: epoch }),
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
    for (const remote of ['fixture/codex-links', null, [owners[0].remote]]) {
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
      'codex-12345678-1234-4234-8234-123456789abc',
      [earlierTerminal],
      earlierTerminal.replace('-4234-', '-1234-'),
      earlierTerminal.replace('-8234-', '-c234-'),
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
      remote: 'native-fixture/pi-links',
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

test('requires Pi host conversation and containment evidence without inventing codex generations', () => {
  for (const mutate of [
    (e) => {
      e.receipts[0].stages[0].owners[0].physicalIds[0].argv = ['--model', 'openai/fixture-model']
    },
    (e) => {
      e.receipts[0].stages[0].owners[0].pi.conversationId = 'different'
    },
    (e) => {
      e.receipts[0].stages[0].owners[0].pi.containment = []
    },
    (e) => {
      e.receipts[0].stages[0].owners[0].pi.containment[0].receipt.drained = false
    },
    (e) => {
      e.receipts[0].stages[0].owners[0].pi.trustDenied = false
    },
    (e) => {
      e.receipts[0].stages[0].owners[1].pi.modelCompleted = false
    },
    (e) => {
      e.receipts[0].stages[1] = structuredClone(e.receipts[0].stages[0])
    },
    (e) => {
      e.receipts[0].stages[1].presentation.provider = 'codex'
    },
    (e) => {
      e.receipts[0].stages[1].presentation.caller = 'other'
    },
    (e) => {
      e.receipts[0].stages[4].opened = []
    },
    (e) => {
      e.receipts[0].stages[4].opened = ['https://wrong.invalid']
    },
    (e) => {
      e.receipts[0].stages[2].owners[0].writes.push({ id: 'hidden-a', data: 'leak' })
    },
  ]) {
    const evidence = navigationEvidence()
    mutate(evidence)
    assert.throws(() => validateVaultNavigationReceipts(evidence))
  }
})
