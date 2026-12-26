import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { launchContainedProductionApp } from './contained-production-app.mjs'

const nativeGate = { skip: process.platform !== 'darwin', timeout: 5000 }

async function launchFixture(
  t,
  {
    evaluate,
    attach,
    beforeProof,
    evidence,
    stopError,
    wrongFrame,
    bootstrap,
    moveError,
    transition,
    probeFailure,
    receiptResetError,
    applicationOutput,
    corruptProbe,
    corruptReceipt,
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'holi-contained-launch-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const appDir = await realpath(root)
  const fixtureProfile = join(appDir, 'profile')
  await mkdir(fixtureProfile)
  const expectedEntry = join(appDir, 'out/main/index.js')
  await mkdir(join(appDir, 'out/main'), { recursive: true })
  await writeFile(expectedEntry, 'throw new Error("entry must not execute")')
  const otherEntry = join(appDir, 'other.js')
  await writeFile(otherEntry, 'throw new Error("wrong entry must not execute")')
  const executable = join(appDir, 'Electron.app/Contents/MacOS/Electron')
  const asar = join(appDir, 'Electron.app/Contents/Resources/default_app.asar')
  await mkdir(join(appDir, 'Electron.app/Contents/MacOS'), { recursive: true })
  await mkdir(join(appDir, 'Electron.app/Contents/Resources'), { recursive: true })
  await writeFile(executable, 'fixture executable')
  await writeFile(asar, 'fixture archive')
  const effects = []
  const child = new EventEmitter()
  Object.assign(child, {
    pid: 987654,
    exitCode: null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
  let finishExit
  const app = { child, output: '', exited: new Promise((resolve) => (finishExit = resolve)) }
  const inspector = {
    frame: {
      url:
        wrongFrame === 'blank'
          ? ''
          : pathToFileURL(
              wrongFrame === 'foreign-bootstrap'
                ? join(appDir, 'Foreign.app/Contents/Resources/default_app.asar/main.js')
                : wrongFrame
                  ? otherEntry
                  : bootstrap
                    ? join(asar, 'main.js')
                    : expectedEntry,
            ).href,
    },
    async moveToEntry(url) {
      effects.push('bootstrap')
      assert.equal(url, pathToFileURL(expectedEntry).href)
      await transition?.(controller)
      if (moveError) throw moveError
      inspector.frame = { url: pathToFileURL(expectedEntry).href }
    },
    async evaluate(script) {
      effects.push('probe')
      if (evaluate) return evaluate(script)
      await beforeProof?.(controller)
      let request
      const bindings = {
        process: { execPath: '/fixture/electron', env: {} },
        require(name) {
          assert.equal(name, 'node:child_process')
          return {
            spawnSync(command, args) {
              assert.equal(command, '/fixture/electron')
              if (probeFailure) return probeFailure
              const [, , nonce, port, , , excludedPort] = args
              const denials = [
                { host: '127.0.0.1', port: excludedPort, allowed: false, code: 'EPERM' },
                { host: '192.0.2.1', port: 80, allowed: false, code: 'EACCES' },
              ]
              const grandchild = {
                role: 'grandchild',
                pid: child.pid + 2,
                ppid: child.pid + 1,
                denials: structuredClone(denials),
              }
              const result = {
                role: 'child',
                pid: child.pid + 1,
                ppid: child.pid,
                denials,
                grandchild,
              }
              request = { nonce, port: Number(port), result }
              const probeResult = structuredClone(result)
              corruptProbe?.(probeResult)
              return { status: 0, stdout: JSON.stringify(probeResult) }
            },
          }
        },
      }
      if (bootstrap) {
        const require = bindings.require
        bindings.Module = { createRequire: () => require }
        delete bindings.require
      }
      const proof = runInNewContext(script, bindings)
      if (proof?.probeFailure) return proof
      if (receiptResetError) {
        await new Promise((resolve, reject) => {
          const socket = connect(request.port, '127.0.0.1', () => {
            socket.write('{"nonce":', (error) => {
              if (error) socket.destroy(error)
              else socket.resetAndDestroy()
            })
          })
          t.after(() => socket.destroy())
          socket.setTimeout(1000, () => socket.destroy(new Error('receipt reset timed out')))
          socket.once('error', reject)
          socket.once('close', resolve)
        })
      }
      for (const receipt of [request.result, request.result.grandchild]) {
        const reportedReceipt = structuredClone(receipt)
        corruptReceipt?.(reportedReceipt, receipt.role)
        await new Promise((resolve, reject) => {
          const socket = connect(request.port, '127.0.0.1', () => {
            socket.end(JSON.stringify({ ...reportedReceipt, nonce: request.nonce }))
          })
          t.after(() => socket.destroy())
          socket.setTimeout(1000, () => socket.destroy(new Error('receipt exchange timed out')))
          let response = ''
          socket.on('data', (data) => (response += data))
          socket.once('error', reject)
          socket.once('end', () => {
            try {
              assert.deepEqual(JSON.parse(response), {
                nonce: request.nonce,
                role: receipt.role,
                pid: reportedReceipt.pid,
              })
              resolve()
            } catch (error) {
              reject(error)
            }
          })
        })
      }
      if (receiptResetError) throw receiptResetError
      return proof
    },
    async resume() {
      effects.push('entry')
    },
    async close() {
      effects.push('inspector-close')
    },
  }
  const controller = new AbortController()
  return {
    effects,
    controller,
    launch: () =>
      launchContainedProductionApp({
        executable,
        appDir,
        expectedEntry,
        fixtureEnv: { HOLI_DEMO_PROFILE: fixtureProfile },
        requestedBridgePort: 49151,
        rendererPort: 49152,
        signal: controller.signal,
        ownedProcesses: {
          start(command, args, options) {
            assert.equal(command, '/usr/bin/sandbox-exec')
            assert.ok(args.includes(`--user-data-dir=${fixtureProfile}`))
            assert.ok(args.indexOf(`--user-data-dir=${fixtureProfile}`) < args.indexOf(appDir))
            assert.equal(options.env.HOLI_DEMO_PROFILE, fixtureProfile)
            effects.push('start')
            return app
          },
          async stop(record) {
            assert.equal(record, app)
            effects.push('stop')
            if (stopError) throw stopError
            child.exitCode = 0
            for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy()
            child.emit('exit', 0, null)
            child.emit('close', 0, null)
            finishExit({ code: 0, signal: null })
            effects.push('drained')
          },
        },
        async connectInspector(record) {
          assert.equal(record, app)
          if (applicationOutput) {
            child.stdout.write(applicationOutput.stdout)
            child.stderr.write(applicationOutput.stderr)
          }
          await attach?.(controller)
          return inspector
        },
        async evidence(proof) {
          effects.push('persist')
          await evidence?.(proof, controller)
        },
      }),
  }
}

function assertStoppedBeforeDetach(effects) {
  assert.equal(effects.includes('entry'), false)
  assert.ok(effects.includes('stop'))
  assert.ok(effects.includes('drained'))
  assert.ok(effects.includes('inspector-close'))
  assert.ok(effects.indexOf('drained') < effects.indexOf('inspector-close'))
}

test('refuses invalid ports before creating a production process', async () => {
  for (const options of [
    { requestedBridgePort: 0, rendererPort: 9222 },
    { requestedBridgePort: 65536, rendererPort: 9222 },
    { requestedBridgePort: 1.5, rendererPort: 9222 },
    { requestedBridgePort: 9222, rendererPort: 9222 },
    { requestedBridgePort: 9221, rendererPort: 9222, additionalAllowedPorts: [0] },
    { requestedBridgePort: 9221, rendererPort: 9222, additionalAllowedPorts: [9221] },
  ]) {
    let started = false
    await assert.rejects(
      launchContainedProductionApp({
        executable: '/fixture/electron',
        appDir: '/fixture/app',
        ...options,
        ownedProcesses: {
          start() {
            started = true
          },
        },
      }),
      /invalid launch options/,
    )
    assert.equal(started, false)
  }
})

test(
  'refuses a different actual paused entry and drains its owner before detaching',
  nativeGate,
  async (t) => {
    const fixture = await launchFixture(t, { wrongFrame: true })
    await assert.rejects(fixture.launch())
    assert.equal(fixture.effects.includes('probe'), false)
    assert.equal(fixture.effects.includes('persist'), false)
    assertStoppedBeforeDetach(fixture.effects)
  },
)

for (const source of ['probe', 'receipt']) {
  for (const role of ['child', 'grandchild']) {
    for (const corruption of ['duplicate', 'wrong host', 'wrong port']) {
      test(
        `refuses ${source} ${role} ${corruption} denials before resume and drains`,
        nativeGate,
        async (t) => {
          const corrupt = (item) => {
            const denial = item.denials[0]
            item.denials[1] =
              corruption === 'duplicate'
                ? { ...denial }
                : corruption === 'wrong host'
                  ? { ...denial, host: '198.51.100.1' }
                  : { ...item.denials[1], port: 81 }
          }
          const fixture = await launchFixture(t, {
            ...(source === 'probe'
              ? {
                  corruptProbe(result) {
                    corrupt(role === 'child' ? result : result.grandchild)
                  },
                }
              : {
                  corruptReceipt(receipt, receiptRole) {
                    if (receiptRole === role) corrupt(receipt)
                  },
                }),
          })
          await assert.rejects(fixture.launch(), /containment proof invalid/)
          assert.equal(fixture.effects.includes('persist'), false)
          assertStoppedBeforeDetach(fixture.effects)
        },
      )
    }
  }
}

test(
  'refuses reused or unsafe descendant identities even when both reports agree',
  nativeGate,
  async (t) => {
    for (const invalidPid of [0, Number.MAX_SAFE_INTEGER + 1, null]) {
      const fixture = await launchFixture(t, {
        corruptProbe(result) {
          result.grandchild.pid = invalidPid ?? result.pid
        },
        corruptReceipt(receipt, role) {
          if (role === 'grandchild') receipt.pid = invalidPid ?? receipt.ppid
        },
      })
      await assert.rejects(fixture.launch(), /containment proof invalid/)
      assert.equal(fixture.effects.includes('persist'), false)
      assertStoppedBeforeDetach(fixture.effects)
    }
  },
)

test(
  'refuses conflicting policy codes for the same descendant and destination',
  nativeGate,
  async (t) => {
    const fixture = await launchFixture(t, {
      corruptProbe(result) {
        result.grandchild.denials[0].code = 'EACCES'
      },
    })
    await assert.rejects(fixture.launch(), /containment proof invalid/)
    assert.equal(fixture.effects.includes('persist'), false)
    assertStoppedBeforeDetach(fixture.effects)
  },
)

test('resumes the entry only after a correlated proof is persisted', nativeGate, async (t) => {
  let saved
  const fixture = await launchFixture(t, {
    evidence(proof) {
      saved = proof
    },
  })
  const running = await fixture.launch()
  try {
    assert.equal(saved, running.proof)
    assert.equal(saved.observations.length, 2)
    assert.equal(fixture.effects.filter((effect) => effect === 'entry').length, 1)
    assert.ok(fixture.effects.indexOf('persist') < fixture.effects.indexOf('entry'))
  } finally {
    await running.stop()
    await running.inspector.close()
  }
})

for (const stage of ['attachment', 'before proof', 'before resume']) {
  test(`cancellation during ${stage} cannot execute the entry`, nativeGate, async (t) => {
    const fixture = await launchFixture(
      t,
      stage === 'attachment'
        ? {
            attach(controller) {
              controller.abort(new Error('cancelled'))
            },
          }
        : stage === 'before proof'
          ? {
              beforeProof(controller) {
                controller.abort(new Error('cancelled'))
              },
            }
          : {
              evidence(proof, controller) {
                controller.abort(new Error('cancelled'))
              },
            },
    )
    await assert.rejects(fixture.launch())
    assertStoppedBeforeDetach(fixture.effects)
  })
}

test(
  'malformed probe results refuse immediately without waiting for receipts',
  nativeGate,
  async (t) => {
    const fixture = await launchFixture(t, { evaluate: async () => ({ role: 'child' }) })
    const started = Date.now()
    await assert.rejects(fixture.launch())
    assert.ok(Date.now() - started < 1500)
    assert.equal(fixture.effects.includes('persist'), false)
    assertStoppedBeforeDetach(fixture.effects)
  },
)

test(
  'probe failure preserves the original error and failed cleanup without detaching an undrained owner',
  nativeGate,
  async (t) => {
    const probeError = new Error('simulated native probe failure')
    const stopError = new Error('owner pipes remain open')
    const fixture = await launchFixture(t, {
      evaluate: async () => {
        throw probeError
      },
      stopError,
    })
    await assert.rejects(fixture.launch(), (error) => {
      assert.equal(error, probeError)
      assert.deepEqual(error.cleanupErrors, [stopError])
      return true
    })
    assert.ok(fixture.effects.includes('stop'))
    assert.equal(fixture.effects.includes('entry'), false)
    assert.equal(fixture.effects.includes('inspector-close'), false)
  },
)

test(
  'a reset receipt connection cannot escape probe failure cleanup or resume the entry',
  nativeGate,
  async (t) => {
    const probeError = new Error('probe evaluation failed after receipt reset')
    const fixture = await launchFixture(t, { receiptResetError: probeError })
    await assert.rejects(fixture.launch(), (error) => error === probeError)
    assert.equal(fixture.effects.includes('persist'), false)
    assertStoppedBeforeDetach(fixture.effects)
  },
)

test('failed proof persistence prevents entry execution', nativeGate, async (t) => {
  const persistenceError = new Error('evidence unavailable')
  const fixture = await launchFixture(t, {
    evidence() {
      throw persistenceError
    },
  })
  await assert.rejects(fixture.launch(), (error) => error === persistenceError)
  assertStoppedBeforeDetach(fixture.effects)
})

test(
  'persists bootstrap proof before transition and verified production proof before startup',
  nativeGate,
  async (t) => {
    const proofs = []
    const fixture = await launchFixture(t, {
      bootstrap: true,
      evidence(proof) {
        proofs.push(proof)
      },
    })
    const running = await fixture.launch()
    try {
      assert.deepEqual(
        proofs.map((proof) => proof.phase),
        ['paused-bootstrap', 'paused-production'],
      )
      assert.equal(proofs[0].verifiedEntry, undefined)
      assert.equal(proofs[1].verifiedEntry, proofs[0].expectedEntry)
      assert.equal(proofs[1], running.proof)
      assert.match(proofs[1].bootstrap.asarHash, /^[a-f0-9]{64}$/)
      assert.match(proofs[1].bootstrap.policyHash, /^[a-f0-9]{64}$/)
      assert.equal(proofs[1].process.pid, proofs[0].process.pid)
      assert.deepEqual(proofs[1].observations, proofs[0].observations)
      const persisted = fixture.effects.flatMap((effect, index) =>
        effect === 'persist' ? [index] : [],
      )
      assert.ok(persisted[0] < fixture.effects.indexOf('bootstrap'))
      assert.ok(fixture.effects.indexOf('bootstrap') < persisted[1])
      assert.ok(persisted[1] < fixture.effects.indexOf('entry'))
    } finally {
      await running.stop()
      await running.inspector.close()
    }
  },
)

for (const stage of ['bootstrap persistence', 'transition', 'production persistence']) {
  test(`cancellation at ${stage} stops before production startup`, nativeGate, async (t) => {
    const fixture = await launchFixture(t, {
      bootstrap: true,
      evidence(proof, controller) {
        if (
          (stage === 'bootstrap persistence' && proof.phase === 'paused-bootstrap') ||
          (stage === 'production persistence' && proof.phase === 'paused-production')
        )
          controller.abort(new Error('cancelled'))
      },
      transition(controller) {
        if (stage === 'transition') controller.abort(new Error('cancelled'))
      },
    })
    await assert.rejects(fixture.launch())
    assertStoppedBeforeDetach(fixture.effects)
    if (stage === 'bootstrap persistence')
      assert.equal(fixture.effects.includes('bootstrap'), false)
  })
}

test('failed bootstrap proof never resumes bootstrap', nativeGate, async (t) => {
  const fixture = await launchFixture(t, {
    bootstrap: true,
    evaluate: async () => ({ role: 'child' }),
  })
  await assert.rejects(fixture.launch())
  assert.equal(fixture.effects.includes('bootstrap'), false)
  assertStoppedBeforeDetach(fixture.effects)
})

test(
  'failed entry transition drains the owner before inspector disposal',
  nativeGate,
  async (t) => {
    const moveError = new Error('production breakpoint unavailable')
    const fixture = await launchFixture(t, { bootstrap: true, moveError })
    await assert.rejects(fixture.launch(), (error) => error === moveError)
    assertStoppedBeforeDetach(fixture.effects)
  },
)

for (const wrongFrame of ['blank', 'foreign-bootstrap']) {
  test(`${wrongFrame} identity fails before the descendant probe`, nativeGate, async (t) => {
    const fixture = await launchFixture(t, { wrongFrame })
    await assert.rejects(fixture.launch())
    assert.equal(fixture.effects.includes('probe'), false)
    assertStoppedBeforeDetach(fixture.effects)
  })
}

for (const phase of ['paused-bootstrap', 'paused-production']) {
  test(`failed ${phase} persistence prevents production startup`, nativeGate, async (t) => {
    const persistenceError = new Error('evidence unavailable')
    const fixture = await launchFixture(t, {
      bootstrap: true,
      evidence(proof) {
        if (proof.phase === phase) throw persistenceError
      },
    })
    await assert.rejects(fixture.launch(), (error) => error === persistenceError)
    assertStoppedBeforeDetach(fixture.effects)
    if (phase === 'paused-bootstrap') assert.equal(fixture.effects.includes('bootstrap'), false)
  })
}

test('refuses missing, relative, nonexistent and non-directory profiles before launch', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'holi-contained-profile-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'file')
  await writeFile(file, 'synthetic fixture')
  for (const profile of [
    undefined,
    '',
    'relative/profile',
    join(root, 'missing'),
    file,
    root + '\0',
  ]) {
    let started = false
    await assert.rejects(
      launchContainedProductionApp({
        executable: '/fixture/electron',
        appDir: '/fixture/app',
        fixtureEnv: profile === undefined ? {} : { HOLI_DEMO_PROFILE: profile },
        requestedBridgePort: 49151,
        rendererPort: 49152,
        ownedProcesses: {
          start() {
            started = true
          },
        },
      }),
      /HOLI_DEMO_PROFILE/,
    )
    assert.equal(started, false)
  }
})

test(
  'probe process failure retains bounded status and owned application output',
  nativeGate,
  async (t) => {
    const fixture = await launchFixture(t, {
      probeFailure: {
        status: null,
        error: { code: 'ETIMEDOUT' },
        stdout: '',
        stderr: 'not controlled JSON',
      },
      applicationOutput: {
        stdout: 'x'.repeat(40000) + 'synthetic stdout end',
        stderr: 'synthetic stderr',
      },
    })
    await assert.rejects(fixture.launch(), (error) => {
      assert.equal(error.details.probe.status, null)
      assert.equal(error.details.probe.errorCode, 'ETIMEDOUT')
      assert.equal(error.details.probe.diagnostics, null)
      assert.equal(error.applicationOutput.stdout.truncated, true)
      assert.ok(error.applicationOutput.stdout.tail.length <= 32768)
      assert.ok(error.applicationOutput.stdout.tail.endsWith('synthetic stdout end'))
      assert.equal(error.applicationOutput.stderr.tail, 'synthetic stderr')
      assert.equal(error.applicationOutput.stderr.truncated, false)
      return true
    })
    assertStoppedBeforeDetach(fixture.effects)
  },
)
