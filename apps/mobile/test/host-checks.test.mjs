import assert from 'node:assert/strict'
import { test, afterAll } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runVaultFormatCorpus } from '@holi/shared/vault-format'
import {
  moveCrashCases,
  runCommand,
  whileCommandPending,
  validateMoveCheckpoint,
  moveCheckpointState,
  validateMoveCheckpointState,
  validateReport,
  validateSharedGraph,
} from '../scripts/host-checks.mjs'

import { storageFaultPhases, storageFixturePaths } from '../app/vault-storage-check'
import { moveFixtureBytes as images } from '../app/move-fixtures'
import { stagingDirectory } from '../app/storage-staging'

const runId = '11111111-1111-1111-1111-111111111111'
const corpus = runVaultFormatCorpus((text) => new TextEncoder().encode(text))
const fixture = mkdtempSync(join(tmpdir(), 'holi-719-host-'))
afterAll(() => rmSync(fixture, { recursive: true, force: true }))
const context = {
  runId,
  launchedAt: 100,
  now: 200,
  osVersion: '26.2',
  storageRoot: join(fixture, 'Documents'),
  library: join(fixture, 'Library'),
}
const rawNames = ['Café.md', 'Cafe\u0301.md'].map((name, index) => ({
  root: `${context.storageRoot}/holi-raw-${runId}-${index}`,
  name,
  names: [name],
  aliasRejected: true,
  originalText: 'raw native fixture',
  saved: 'updated raw native fixture',
}))
const report = {
  schemaVersion: 2,
  phase: 'normal',
  rawNames,
  nativeFilenameRoots: rawNames,
  nativeFilenameSpellings: true,
  runId,
  platform: 'ios',
  foundationModels: 'available',
  foundationModelsDiagnostic: {
    runId,
    blank: {
      requestId: 'native-blank',
      event: { requestId: 'native-blank', kind: 'error', code: 'blank-prompt' },
      mainThread: true,
    },
    cancelled: {
      requestId: 'native-cancel',
      event: { requestId: 'native-cancel', kind: 'cancelled' },
      mainThread: true,
    },
  },
  osVersion: '26.2',
  startedAt: 110,
  finishedAt: 120,
  corpus,
  git: {
    schemaVersion: 1,
    runId,
    libgit2Version: '1.9.7',
    fetchedRef: 'a'.repeat(40),
    pushedHead: 'b'.repeat(40),
    clone: true,
    fetch: true,
    push: true,
    credentialChallenge: true,
    invalidTlsRejected: true,
    invalidTlsErrorCode: -17,
    invalidTlsErrorClass: 16,
    authenticationRejected: true,
    authenticationErrorCode: -16,
    authenticationErrorClass: 8,
    transportRejected: true,
    transportErrorCode: -1,
    transportErrorClass: 12,
    branchPreserved: true,
    modePreserved: true,
    binaryPreserved: true,
    nonNotePreserved: true,
    hooksDisabled: true,
    filtersDisabled: true,
    helpersDisabled: true,
    remoteConstrained: true,
    unsafeConfigRejected: true,
    queuedFetchDuringSave: true,
    queuedFetchFinalBytes: true,
    conflictingMoveFetchRejected: true,
    conflictingMoveBytesPreserved: true,
    conflictingMoveJournalPreserved: true,
    conflictingMoveRoot: join(context.storageRoot, `holi-git-move-recovery-${runId}`),
    conflictingMoveJournalName: 'move-30000000-0000-4000-8000-000000000719.json',
  },
  storage: {
    schemaVersion: 3,
    faultPhases: [...storageFaultPhases],
    faultOperations: 10,
    fixturesPreserved: [...storageFixturePaths],
    passed: 1,
    total: 1,
    failed: 0,
    concurrentFulfilled: 1,
    staleRejected: true,
    isolatedRoots: true,
    exactBytes: true,
    listingFiltered: true,
    caseAliasRejected: true,
    symlinkRejected: true,
    removedParentRejected: true,
    collisionRejected: true,
    finalBytes: 'winner A',
  },
  storageRoot: `${context.storageRoot}/holi-storage-check-${runId}`,
  prefixNamespace: (() => {
    const prefix = `${context.storageRoot}/holi-prefix-${runId}-`
    const rootA = `${prefix}${'a'.repeat((32 - (Buffer.byteLength(prefix) % 32)) % 32)}`
    const rootB = `${rootA}x`
    return {
      rootA,
      rootB,
      privateA: stagingDirectory(context.library, rootA),
      privateB: stagingDirectory(context.library, rootB),
      bytesA: 'root A saved',
      bytesB: 'root B bytes',
      malformedReadRejected: true,
      malformedListRejected: true,
      poisonName: 'move-00000000-0000-4000-8000-000000000589.json',
      poisonBytes: '{malformed B journal',
      poisonRetained: true,
    }
  })(),
}

const contentionRoot = join(context.storageRoot, `holi-git-${runId}-operation-gate`)
mkdirSync(contentionRoot, { recursive: true })
writeFileSync(join(contentionRoot, 'gate.md'), 'after')
const recoveryRoot = report.git.conflictingMoveRoot
const journalPath = join(
  stagingDirectory(context.library, recoveryRoot),
  report.git.conflictingMoveJournalName,
)
mkdirSync(recoveryRoot, { recursive: true })
mkdirSync(stagingDirectory(context.library, recoveryRoot), { recursive: true })
writeFileSync(join(recoveryRoot, 'from.md'), 'newer user bytes')
const expectedJournal = JSON.stringify({
  schema: 2,
  root: recoveryRoot,
  operationId: '30000000-0000-4000-8000-000000000719',
  from: 'from.md',
  to: 'to.md',
  changes: [
    { path: 'from.md', before: [...Buffer.from('original bytes')], after: null },
    { path: 'to.md', before: null, after: [...Buffer.from('original bytes')] },
  ],
})
writeFileSync(journalPath, expectedJournal)

test('host rejects journal tampering and overwritten destination despite reported success', () => {
  for (const mutate of [
    (value) => {
      value.schema = 1
    },
    (value) => {
      value.operationId = runId
    },
    (value) => {
      value.changes[0].before[0] ^= 1
    },
  ]) {
    const changed = JSON.parse(expectedJournal)
    mutate(changed)
    writeFileSync(journalPath, JSON.stringify(changed))
    try {
      assert.throws(() => validateReport(report, context))
    } finally {
      writeFileSync(journalPath, expectedJournal)
    }
  }
  writeFileSync(join(recoveryRoot, 'to.md'), 'overwritten')
  try {
    assert.throws(() => validateReport(report, context))
  } finally {
    rmSync(join(recoveryRoot, 'to.md'))
  }
  rmSync(journalPath)
  try {
    assert.throws(() => validateReport(report, context))
  } finally {
    writeFileSync(journalPath, expectedJournal)
  }
})

test('host accepts only fresh complete native evidence for every bundled case', () => {
  assert.ok(corpus.total > 0)
  assert.equal(corpus.failed, 0)
  validateReport(report, context)
})

test('host rejects missing or failed existing-parent creation evidence', () => {
  for (const field of ['removedParentRejected', 'collisionRejected']) {
    for (const value of [undefined, false]) {
      const candidate = structuredClone(report)
      if (value === undefined) delete candidate.storage[field]
      else candidate.storage[field] = value
      assert.throws(() => validateReport(candidate, context))
    }
  }
})

test('host requires valid foundation model evidence but accepts SDK unavailability reasons', () => {
  for (const evidence of [undefined, 'not-a-native-reason']) {
    const candidate = { ...report, foundationModels: evidence }
    if (evidence === undefined) delete candidate.foundationModels
    assert.throws(() => validateReport(candidate, context))
  }
  for (const foundationModels of [
    'device-not-eligible',
    'apple-intelligence-not-enabled',
    'model-not-ready',
    'unknown',
  ])
    validateReport({ ...report, foundationModels }, context)
})

for (const [name, mutate] of [
  [
    'wrong phase',
    (value) => {
      value.phase = 'recovery'
    },
  ],
  [
    'missing native Git proof',
    (value) => {
      delete value.git
    },
  ],
  [
    'stale native Git proof',
    (value) => {
      value.git.runId = 'old'
    },
  ],
  [
    'unverified credential challenge',
    (value) => {
      value.git.credentialChallenge = false
    },
  ],
  [
    'accepted invalid TLS',
    (value) => {
      value.git.invalidTlsRejected = false
    },
  ],
  [
    'invalid TLS reported as transport failure',
    (value) => {
      value.git.invalidTlsErrorClass = 12
    },
  ],
  [
    'wrong certificate error code',
    (value) => {
      value.git.invalidTlsErrorCode = -1
    },
  ],
  [
    'credential failure reported as transport failure',
    (value) => {
      value.git.authenticationErrorCode = -1
    },
  ],
  [
    'missing transport classification',
    (value) => {
      value.git.transportErrorClass = 'network'
    },
  ],
  [
    'transport accepted as authentication failure',
    (value) => {
      value.git.transportErrorCode = value.git.authenticationErrorCode
      value.git.transportErrorClass = value.git.authenticationErrorClass
    },
  ],
  [
    'malformed linked libgit2 version',
    (value) => {
      value.git.libgit2Version = '1.9.7; fake'
    },
  ],
  [
    'missing fault cases',
    (value) => {
      value.storage.faultOperations = 0
    },
  ],
  [
    'missing planted fixtures',
    (value) => {
      value.storage.fixturesPreserved.pop()
    },
  ],
  [
    'missing native Unicode proof',
    (value) => {
      delete value.rawNames
    },
  ],
  [
    'wrong raw root',
    (value) => {
      value.rawNames[0].root = '/outside'
    },
  ],
  [
    'Unicode spelling mismatch',
    (value) => {
      value.rawNames[0].names = ['Cafe\u0301.md']
    },
  ],
  [
    'traversal storage root',
    (value) => {
      value.storageRoot = '/sandbox/Documents/../Library/private'
    },
  ],
  [
    'symlink-like namespace root',
    (value) => {
      value.storageRoot = '/sandbox/Documents/holi-storage-check-fresh-110/../outside'
    },
  ],
  [
    'outside container storage root',
    (value) => {
      value.storageRoot = '/sandbox-other/Documents/holi-storage-check-fresh-110'
    },
  ],
  [
    'stale run',
    (value) => {
      value.runId = 'old'
    },
  ],
  [
    'old timestamp',
    (value) => {
      value.startedAt = 99
    },
  ],
  [
    'future timestamp',
    (value) => {
      value.finishedAt = 201
    },
  ],
  [
    'wrong platform',
    (value) => {
      value.platform = 'node'
    },
  ],
  [
    'wrong runtime',
    (value) => {
      value.osVersion = '27.2'
    },
  ],
  [
    'unsupported schema',
    (value) => {
      value.schemaVersion = 3
    },
  ],
  [
    'native parser error',
    (value) => {
      value.error = 'Unsupported operation'
    },
  ],
  [
    'missing report',
    (value) => {
      delete value.corpus
    },
  ],
  [
    'missing storage evidence',
    (value) => {
      delete value.storage
    },
  ],
  [
    'failed storage evidence',
    (value) => {
      value.storage.failed = 1
    },
  ],
  [
    'partial report',
    (value) => {
      value.corpus.results.pop()
    },
  ],
  [
    'failed fixture',
    (value) => {
      value.corpus.failed = 1
    },
  ],
  [
    'mismatched output',
    (value) => {
      value.corpus.results[0].actual.path = 'wrong.md'
    },
  ],
  [
    'wrong expected output',
    (value) => {
      value.corpus.results[0].expected.path = 'wrong.md'
    },
  ],
  [
    'changed fixture input',
    (value) => {
      value.corpus.results[0].input = 'wrong.md'
    },
  ],
  [
    'duplicate fixture',
    (value) => {
      value.corpus.results[1] = value.corpus.results[0]
    },
  ],
]) {
  test(`host rejects ${name}`, () => {
    const value = structuredClone(report)
    mutate(value)
    assert.throws(() => validateReport(value, context))
  })
}

test('host rejects absent, incomplete or nonportable shared graph evidence', () => {
  const graph = {
    schemaVersion: 2,
    resources: [
      '@lezer/common',
      '@lezer/highlight',
      '@lezer/markdown',
      'entities/decode',
      'entities/decode-codepoint',
      'entities/decode-data-html',
      'entities/decode-data-xml',
      'fast-diff',
      'markdown-body.ts',
      'markdown-move-links.ts',
      'mobile-git-path-policy.ts',
      'mobile-path-safety.ts',
      'mobile-working-copy.ts',
      'path-safety.ts',
      'vault-format.ts',
      'vault-format.v1.json',
      'wiki-links.ts',
    ],
    edges: [
      { from: 'markdown-body.ts', request: 'fast-diff', to: 'fast-diff' },
      { from: 'markdown-move-links.ts', request: 'entities/decode', to: 'entities/decode' },
      { from: 'markdown-move-links.ts', request: './wiki-links', to: 'wiki-links.ts' },
      {
        from: 'entities/decode',
        request: './decode-codepoint.js',
        to: 'entities/decode-codepoint',
      },
      {
        from: 'entities/decode',
        request: './generated/decode-data-html.js',
        to: 'entities/decode-data-html',
      },
      {
        from: 'entities/decode',
        request: './generated/decode-data-xml.js',
        to: 'entities/decode-data-xml',
      },
      { from: 'markdown-move-links.ts', request: '@lezer/markdown', to: '@lezer/markdown' },
      { from: '@lezer/markdown', request: '@lezer/common', to: '@lezer/common' },
      { from: '@lezer/markdown', request: '@lezer/highlight', to: '@lezer/highlight' },
      { from: '@lezer/highlight', request: '@lezer/common', to: '@lezer/common' },
      { from: 'mobile-path-safety.ts', request: './path-safety', to: 'path-safety.ts' },
      {
        from: 'mobile-path-safety.ts',
        request: './mobile-git-path-policy',
        to: 'mobile-git-path-policy.ts',
      },
      {
        from: 'mobile-path-safety.ts',
        request: './mobile-working-copy',
        to: 'mobile-working-copy.ts',
      },
      { from: 'mobile-git-path-policy.ts', request: './path-safety', to: 'path-safety.ts' },
      { from: 'vault-format.ts', request: './path-safety', to: 'path-safety.ts' },
      { from: 'vault-format.ts', request: './vault-format.v1.json', to: 'vault-format.v1.json' },
    ],
  }
  validateSharedGraph(graph)
  for (const patch of [
    { schemaVersion: 1 },
    { resources: [] },
    { edges: [] },
    { resources: [...graph.resources, 'path-safety-node.ts'] },
    { edges: [...graph.edges, { from: 'vault-format.ts', request: 'node:fs', to: 'polyfill.js' }] },
  ])
    assert.throws(() => validateSharedGraph({ ...graph, ...patch }))
})

test('pending-command observation skips completed commands and drains started diagnostics', async () => {
  let observed = false
  assert.equal(
    await whileCommandPending(
      Promise.resolve('done'),
      () => {
        observed = true
      },
      20,
    ),
    'done',
  )
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(observed, false)

  let finishCommand
  let finishObservation
  const command = new Promise((resolve) => {
    finishCommand = resolve
  })
  const drained = new Promise((resolve) => {
    finishObservation = resolve
  })
  let started
  const result = whileCommandPending(
    command,
    () => {
      started = true
      return drained
    },
    1,
  )
  while (!started) await new Promise((resolve) => setTimeout(resolve, 1))
  finishCommand('launched')
  let settled = false
  result.then(() => {
    settled = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false)
  finishObservation()
  assert.equal(await result, 'launched')
})

test('pending-command settlement aborts and drains owned diagnostic processes', async () => {
  let finishCommand
  let observationStarted
  const started = new Promise((resolve) => {
    observationStarted = resolve
  })
  const command = new Promise((resolve) => {
    finishCommand = resolve
  })
  const result = whileCommandPending(
    command,
    (signal) => {
      observationStarted()
      return runCommand(
        process.execPath,
        ['-e', 'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000)'],
        { signal },
      )
    },
    1,
  )
  await started
  finishCommand('original result')
  assert.equal(await result, 'original result')
})

test('pending-command observation preserves command failure when diagnostics fail', async () => {
  const failure = new Error('launch failed')
  let rejectCommand
  let started
  const command = new Promise((_, reject) => {
    rejectCommand = reject
  })
  const result = whileCommandPending(
    command,
    async () => {
      started = true
      throw new Error('diagnostic failed')
    },
    1,
  )
  while (!started) await new Promise((resolve) => setTimeout(resolve, 1))
  rejectCommand(failure)
  await assert.rejects(result, (error) => error === failure)
})

test('native move crash matrix covers every durable event and rejects forged checkpoint evidence', () => {
  const cases = moveCrashCases()
  assert.equal(cases.length, 13)
  assert.deepEqual(
    cases.filter(({ interruption }) => interruption === 'os-death').map(({ id }) => id),
    ['journal-after', 'file-after-from.md', 'cleanup-before-journal', 'recovery-file-before-to'],
  )
  assert.equal(cases.filter(({ interruption }) => interruption === 'warm').length, 9)
  assert.deepEqual(
    cases.map(({ ordinal, phase, path }) => [ordinal, phase, path]),
    [
      [0, 'journal-before', null],
      [1, 'journal-after', null],
      ...['from.md', 'to.md', 'back-a.md', 'back-b.md'].flatMap((path, index) => [
        [2 + index * 2, 'file-before', path],
        [3 + index * 2, 'file-after', path],
      ]),
      [10, 'cleanup-before', 'journal'],
      [11, 'cleanup-after', 'journal'],
      [12, 'recovery-file-before', 'to.md'],
    ],
  )
  assert.deepEqual(
    cases.map(({ phase, direction }) => `${phase}:${direction}`),
    [
      'journal-before:before',
      'journal-after:after',
      ...Array.from({ length: 4 }, () => ['file-before:before', 'file-after:after']).flat(),
      'cleanup-before:before',
      'cleanup-after:after',
      'recovery-file-before:before',
    ],
  )
  const caseInfo = cases[10]
  const marker = {
    schemaVersion: 1,
    runId,
    ordinal: caseInfo.ordinal,
    phase: caseInfo.phase,
    direction: caseInfo.direction,
    path: 'move-22222222-2222-4222-8222-222222222222.json',
    root: '/sandbox/Documents/holi-move-run-10',
    privatePath: '/sandbox/Library/HoliVaultStorage/test-root',
    pid: 42,
    startedAt: 110,
    readyAt: 120,
    operationId: '22222222-2222-4222-8222-222222222222',
  }
  const fixture = mkdtempSync(join(tmpdir(), 'holi-719-host-'))
  afterAll(() => rmSync(fixture, { recursive: true, force: true }))
  const context = {
    runId,
    caseInfo,
    pid: 42,
    launchedAt: 100,
    now: 130,
    root: marker.root,
    privatePath: marker.privatePath,
  }
  assert.equal(validateMoveCheckpoint(marker, context), marker)
  for (const patch of [
    { pid: 43 },
    { operationId: 'not-an-id' },
    { root: '/outside' },
    { privatePath: '/outside' },
    { readyAt: 99 },
    { phase: 'file-after' },
    { path: '../outside' },
  ])
    assert.throws(() => validateMoveCheckpoint({ ...marker, ...patch }, context))
  const journalBefore = cases[0]
  assert.throws(() =>
    validateMoveCheckpoint(
      { ...marker, ordinal: 0, phase: journalBefore.phase, direction: journalBefore.direction },
      { ...context, caseInfo: journalBefore },
    ),
  )
})

test('host command failures and timeouts cannot pass', async () => {
  assert.equal(await runCommand(process.execPath, ['-e', 'process.stdout.write("ok")']), 'ok')
  assert.equal(
    await runCommand(process.execPath, [
      '-e',
      'process.stderr.write("warning"); process.stdout.write("{\\"ok\\":true}")',
    ]),
    '{"ok":true}',
  )
  await assert.rejects(runCommand(process.execPath, ['-e', 'process.exit(7)']), /Exit 7/)
  await assert.rejects(
    runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 50 }),
    /Timed out/,
  )
  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(Object.assign(new Error('workflow deadline'), { timedOut: true })),
    50,
  )
  try {
    await assert.rejects(
      runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        signal: deadline.signal,
      }),
      (error) => error.timedOut === true,
    )
  } finally {
    clearTimeout(timer)
  }
  const expired = new AbortController()
  expired.abort(Object.assign(new Error('workflow deadline'), { timedOut: true }))
  await assert.rejects(
    runCommand(process.execPath, ['-e', 'process.exit(0)'], { signal: expired.signal }),
    (error) => error.timedOut === true,
  )
})

test.skipIf(process.platform === 'win32')(
  'does not confirm build drainage while an escaped worker still holds the pipes',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'holi770-drain-'))
    const lease = join(root, 'worker-lease')
    const stopped = join(root, 'worker-stopped')
    const abort = new AbortController()
    let ready = false
    try {
      writeFileSync(lease, '')
      const worker = `
        const { existsSync, writeFileSync } = require('node:fs');
        if (!existsSync(${JSON.stringify(lease)})) process.exit(0);
        const timer = setInterval(() => {
          if (!existsSync(${JSON.stringify(lease)})) {
            clearInterval(timer);
            writeFileSync(${JSON.stringify(stopped)}, '');
          }
        }, 20);
        setTimeout(() => process.exit(0), 5000).unref();
        console.log('escaped worker ready');
      `
      const leader = `
        require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(worker)}], {
          detached: true, stdio: ['ignore', 'inherit', 'inherit'],
        }).unref();
        setInterval(() => {}, 1000);
      `
      await assert.rejects(
        runCommand(process.execPath, ['-e', leader], {
          signal: abort.signal,
          timeout: 2000,
          killGrace: 200,
          drainProcessGroup: true,
          onOutput(data) {
            if (data.toString().includes('escaped worker ready')) {
              ready = true
              abort.abort()
            }
          },
        }),
        (error) => ready && error.drainUnconfirmed === true,
      )
    } finally {
      abort.abort()
      rmSync(lease, { force: true })
      try {
        if (ready) {
          for (let i = 0; i < 50 && !existsSync(stopped); i++) await sleep(20)
          assert.ok(existsSync(stopped), 'escaped worker did not acknowledge lease release')
        }
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  },
)

test('native move checkpoint states reject interchangeable pre/post evidence', () => {
  const operationId = '22222222-2222-4222-8222-222222222222'
  const root = '/sandbox/Documents/holi-move-run'
  const values = (expected) =>
    Object.fromEntries(
      Object.entries(expected).map(([path, text]) => [
        path,
        text === null ? null : Buffer.from(text),
      ]),
    )
  const journal = {
    schema: 4,
    root,
    operationId,
    from: 'from.md',
    to: 'to.md',
    changes: [
      { path: 'from.md', before: [...new TextEncoder().encode(images.source)], after: null },
      { path: 'to.md', before: null, after: [...new TextEncoder().encode(images.moved)] },
      {
        path: 'back-a.md',
        before: [...new TextEncoder().encode(images.backA)],
        after: [...new TextEncoder().encode(images.movedA)],
      },
      {
        path: 'back-b.md',
        before: [...new TextEncoder().encode(images.backB)],
        after: [...new TextEncoder().encode(images.movedB)],
      },
    ],
  }
  for (const caseInfo of moveCrashCases()) {
    const state = moveCheckpointState(caseInfo, operationId, images, root)
    const evidence = {
      caseInfo,
      operationId,
      files: values(state.files),
      journal: state.journal ? journal : null,
    }
    validateMoveCheckpointState(state, evidence)
    if (caseInfo.phase === 'journal-before' || caseInfo.phase === 'cleanup-after') {
      assert.throws(() => validateMoveCheckpointState(state, { ...evidence, journal }))
    } else {
      assert.throws(() => validateMoveCheckpointState(state, { ...evidence, journal: null }))
    }
    if (caseInfo.phase.startsWith('file-')) {
      const alternate = caseInfo.phase === 'file-before' ? 'file-after' : 'file-before'
      const swapped = moveCheckpointState(
        { ...caseInfo, phase: alternate },
        operationId,
        images,
        root,
      )
      assert.throws(() =>
        validateMoveCheckpointState(state, { ...evidence, files: values(swapped.files) }),
      )
    }
    if (caseInfo.phase === 'file-after' && caseInfo.path === 'from.md') {
      const wrongPrefix = {
        ...evidence,
        files: values({ ...state.files, 'from.md': `prefix${images.source}` }),
      }
      assert.throws(() => validateMoveCheckpointState(state, wrongPrefix))
    }
    if (caseInfo.phase === 'journal-after') {
      const wrongImage = structuredClone(journal)
      wrongImage.changes[0].before[0] ^= 1
      assert.throws(() => validateMoveCheckpointState(state, { ...evidence, journal: wrongImage }))
    }
  }
  const recovery = moveCheckpointState(moveCrashCases()[12], operationId, images, root)
  assert.deepEqual(recovery.files, {
    'from.md': null,
    'to.md': null,
    'back-a.md': images.backA,
    'back-b.md': images.backB,
  })
})

test('host rejects absent, mismatched, malformed or off-main native prompt diagnostic evidence', () => {
  for (const mutate of [
    (value) => {
      delete value.foundationModelsDiagnostic
    },
    (value) => {
      value.foundationModelsDiagnostic.runId = 'other-run'
    },
    (value) => {
      delete value.foundationModelsDiagnostic.blank
    },
    (value) => {
      value.foundationModelsDiagnostic.blank.mainThread = false
    },
    (value) => {
      value.foundationModelsDiagnostic.cancelled.mainThread = 'true'
    },
    (value) => {
      value.foundationModelsDiagnostic.blank.requestId = ''
    },
    (value) => {
      value.foundationModelsDiagnostic.blank.event.requestId = 'unrelated'
    },
    (value) => {
      value.foundationModelsDiagnostic.blank.event.code = 'unavailable'
    },
    (value) => {
      value.foundationModelsDiagnostic.cancelled.event.kind = 'complete'
    },
    (value) => {
      value.foundationModelsDiagnostic.cancelled.requestId =
        value.foundationModelsDiagnostic.blank.requestId
      value.foundationModelsDiagnostic.cancelled.event.requestId =
        value.foundationModelsDiagnostic.blank.requestId
    },
  ]) {
    const candidate = structuredClone(report)
    mutate(candidate)
    assert.throws(() => validateReport(candidate, context))
  }
})
