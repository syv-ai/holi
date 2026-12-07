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
  { evaluate, attach, beforeProof, evidence, stopError, wrongFrame } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'holi-contained-launch-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const appDir = await realpath(root)
  const expectedEntry = join(appDir, 'out/main/index.js')
  await mkdir(join(appDir, 'out/main'), { recursive: true })
  await writeFile(expectedEntry, 'throw new Error("entry must not execute")')
  const otherEntry = join(appDir, 'other.js')
  await writeFile(otherEntry, 'throw new Error("wrong entry must not execute")')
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
    frame: { url: pathToFileURL(wrongFrame ? otherEntry : expectedEntry).href },
    async evaluate(script) {
      effects.push('probe')
      if (evaluate) return evaluate(script)
      await beforeProof?.(controller)
      let request
      const proof = runInNewContext(script, {
        process: { execPath: '/fixture/electron', env: {} },
        require(name) {
          assert.equal(name, 'node:child_process')
          return {
            spawnSync(command, args) {
              assert.equal(command, '/fixture/electron')
              const [, , nonce, port, , , excludedPort] = args
              const denials = [
                { host: '127.0.0.1', port: excludedPort, allowed: false, code: 'EPERM' },
                { host: '192.0.2.1', port: 80, allowed: false, code: 'EACCES' },
              ]
              const grandchild = {
                role: 'grandchild',
                pid: child.pid + 2,
                ppid: child.pid + 1,
                denials,
              }
              const result = {
                role: 'child',
                pid: child.pid + 1,
                ppid: child.pid,
                denials,
                grandchild,
              }
              request = { nonce, port: Number(port), result }
              return { status: 0, stdout: JSON.stringify(result) }
            },
          }
        },
      })
      for (const receipt of [request.result, request.result.grandchild]) {
        await new Promise((resolve, reject) => {
          const socket = connect(request.port, '127.0.0.1', () => {
            socket.end(JSON.stringify({ ...receipt, nonce: request.nonce }))
          })
          let response = ''
          socket.on('data', (data) => (response += data))
          socket.once('error', reject)
          socket.once('end', () => {
            try {
              assert.deepEqual(JSON.parse(response), {
                nonce: request.nonce,
                role: receipt.role,
                pid: receipt.pid,
              })
              resolve()
            } catch (error) {
              reject(error)
            }
          })
        })
      }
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
        executable: '/fixture/electron',
        appDir,
        expectedEntry,
        requestedBridgePort: 49151,
        rendererPort: 49152,
        signal: controller.signal,
        ownedProcesses: {
          start() {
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
  for (const requestedBridgePort of [0, 65536, 1.5, 9222]) {
    let started = false
    await assert.rejects(
      launchContainedProductionApp({
        executable: '/fixture/electron',
        appDir: '/fixture/app',
        requestedBridgePort,
        rendererPort: 9222,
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
