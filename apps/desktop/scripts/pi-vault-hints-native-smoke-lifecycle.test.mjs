import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { access, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validatePiVaultNavigationReceipts } from './pi-vault-hints-native-smoke-navigation.mjs'
import {
  createPiVaultSmokeLifecycle,
  verifyPiVaultSmokeDrainage,
} from './pi-vault-hints-native-smoke-lifecycle.mjs'

const manifest = process.env.HOLI_NATIVE_OWNERSHIP
function record(entry) {
  if (!manifest) return
  const ownership = JSON.parse(readFileSync(manifest, 'utf8'))
  ownership.lifecycleRegressions ??= []
  ownership.lifecycleRegressions.push(entry)
  writeFileSync(manifest, JSON.stringify(ownership, null, 2) + '\n')
}

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'holi-1366-lifecycle-test-'))
  record({ directory, worktree: process.cwd(), status: 'owned' })
  const root = join(directory, 'profile')
  const evidence = join(directory, 'evidence')
  mkdirSync(root)
  mkdirSync(evidence)
  const lifecycle = createPiVaultSmokeLifecycle({ root, shutdownMs: 500 })
  t.after(async () => {
    let drained = false
    try {
      await lifecycle
        .finish({
          verify: async () => {
            drained = true
          },
          admit: async () => {},
        })
        .catch((error) => {
          if (!lifecycle.signal || !error.message.includes('interrupted by')) throw error
        })
    } finally {
      lifecycle.dispose()
      if (drained) {
        await rm(directory, { recursive: true, force: true })
        record({ directory, status: 'removed after owned children drained' })
      } else record({ directory, status: 'retained: owned drainage not confirmed' })
    }
  })
  const start = async () => {
    const child = lifecycle.start(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { createServer } from 'node:net'
      import { writeFileSync } from 'node:fs'
      const server = createServer(socket => socket.end())
      const close = () => server.close(() => {
        writeFileSync(${JSON.stringify(join(evidence, 'native-proof.json'))}, JSON.stringify({
          contexts: [], owners: [], errors: [],
          cleanup: { ownersDrained: true, bridgeClosed: true },
        }))
      })
      process.on('SIGTERM', close)
      server.listen(0, '127.0.0.1', () => console.log(server.address().port))
    `,
      ],
      {
        detached: true,
        env: { HOME: root, TMPDIR: root, PATH: process.env.PATH },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    record({ directory, pid: child.pid, group: child.pid })
    const ready = await Promise.race([
      once(child.stdout, 'data'),
      lifecycle.wait(child, 2000).then(() => null),
    ])
    assert(ready, 'owned listener did not become ready before deadline')
    const [bytes] = ready
    const port = Number(bytes.toString().trim())
    assert(Number.isSafeInteger(port) && port > 0)
    record({ directory, pid: child.pid, listenerPort: port })
    return { child, port }
  }
  return { directory, root, evidence, lifecycle, start }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(
    `${signal} fences startup before any child can be launched`,
    { timeout: 15000 },
    async (t) => {
      const { root, lifecycle } = await fixture(t)
      const interrupted = lifecycle.run(() => new Promise(() => {}))
      process.kill(process.pid, signal)
      await assert.rejects(interrupted, /interrupted/)
      assert.throws(
        () => lifecycle.start(process.execPath, ['-e', 'process.exit(0)']),
        /interrupted/,
      )
      await assert.rejects(
        lifecycle.finish({
          verify: async () => {},
          admit: async () => assert.fail('cancelled acceptance must not run'),
        }),
        /interrupted/,
      )
      await assert.rejects(access(root), { code: 'ENOENT' })
      assert.equal(lifecycle.signal, signal)
    },
  )

  test(
    `${signal} interrupts pending orchestration and drains its exact child, group and listener`,
    { timeout: 15000 },
    async (t) => {
      const { root, evidence, lifecycle, start } = await fixture(t)
      const { child, port } = await start()
      const interrupted = lifecycle.run(() => new Promise(() => {}))
      process.kill(process.pid, signal)
      await assert.rejects(interrupted, /interrupted/)
      await assert.rejects(
        lifecycle.finish({
          verify: async () =>
            verifyPiVaultSmokeDrainage({
              root,
              evidence,
              electronPid: child.pid,
              exit: await lifecycle.wait(child, 500),
              listenerPorts: new Set([port]),
            }),
          admit: async () => assert.fail('signal must not admit a matrix pass'),
        }),
        /interrupted/,
      )
      await assert.rejects(access(root), { code: 'ENOENT' })
      assert.throws(() => process.kill(-child.pid, 0), { code: 'ESRCH' })
    },
  )
}

for (const failure of ['acceptance', 'encoder', 'validation']) {
  test(
    `${failure} failure after controlled early app closure cannot retain the drained profile`,
    { timeout: 15000 },
    async (t) => {
      const { root, evidence, lifecycle, start } = await fixture(t)
      const { child, port } = await start()
      child.kill('SIGTERM')
      const exit = await lifecycle.wait(child, 1500)
      assert.equal(exit.code, 0)
      await assert.rejects(
        lifecycle.finish({
          verify: () =>
            verifyPiVaultSmokeDrainage({
              root,
              evidence,
              electronPid: child.pid,
              exit,
              listenerPorts: new Set([port]),
            }),
          admit: async () => {
            await writeFile(join(root, 'partial-recording'), 'synthetic disposable bytes')
            if (failure === 'encoder') {
              await writeFile(
                join(root, 'recording.json'),
                JSON.stringify([
                  {
                    image: Buffer.from('not a PNG'),
                    timestamp: 0,
                  },
                ]),
              )
              const encoder = lifecycle.start(
                process.execPath,
                [
                  fileURLToPath(
                    new URL('./pi-vault-hints-native-smoke-build.mjs', import.meta.url),
                  ),
                  fileURLToPath(new URL('..', import.meta.url)),
                  root,
                  '--record',
                  evidence,
                ],
                {
                  detached: true,
                  stdio: 'ignore',
                  env: { HOME: root, TMPDIR: root, PATH: process.env.PATH },
                },
              )
              record({ directory: root, encoderPid: encoder.pid, group: encoder.pid })
              const encoded = await lifecycle.run(() => lifecycle.wait(encoder, 10000))
              assert.equal(encoded?.code, 0, 'native recording failed')
            } else if (failure === 'validation') {
              validatePiVaultNavigationReceipts({})
            } else {
              assert.fail('required native capture missing')
            }
          },
        }),
        failure === 'encoder'
          ? /native recording failed/
          : failure === 'acceptance'
            ? /required native capture missing/
            : /./,
      )
      await assert.rejects(access(root), { code: 'ENOENT' })
    },
  )
}

test(
  'signal during cleanup preserves drainage and interrupts no additional cleanup work',
  { timeout: 15000 },
  async (t) => {
    const { root, evidence, lifecycle, start } = await fixture(t)
    const { child, port } = await start()
    await assert.rejects(
      lifecycle.finish({
        verify: async () => {
          const proof = await verifyPiVaultSmokeDrainage({
            root,
            evidence,
            electronPid: child.pid,
            exit: await lifecycle.wait(child, 500),
            listenerPorts: new Set([port]),
          })
          const interrupted = lifecycle.run(() => new Promise(() => {}))
          process.kill(process.pid, 'SIGTERM')
          await assert.rejects(interrupted, /interrupted/)
          return proof
        },
        admit: async () => assert.fail('cancelled cleanup must not admit evidence'),
      }),
      /interrupted/,
    )
    await assert.rejects(access(root), { code: 'ENOENT' })
  },
)

test(
  'unknown drainage retains the profile instead of deleting possibly live owned state',
  { timeout: 15000 },
  async (t) => {
    const { root, evidence, lifecycle, start } = await fixture(t)
    const { child, port } = await start()
    await assert.rejects(
      lifecycle.finish({
        verify: async () => {
          await writeFile(
            join(evidence, 'native-proof.json'),
            JSON.stringify({
              contexts: [],
              owners: [],
              cleanup: { ownersDrained: false, bridgeClosed: true },
            }),
          )
          return verifyPiVaultSmokeDrainage({
            root,
            evidence,
            electronPid: child.pid,
            exit: await lifecycle.wait(child, 500),
            listenerPorts: new Set([port]),
          })
        },
        admit: async () => assert.fail('unknown drainage cannot admit evidence'),
      }),
      /not drained/,
    )
    await access(root)
  },
)

test(
  'signal during recording drains newly owned workers before removing the verified profile',
  { timeout: 15000 },
  async (t) => {
    const { root, lifecycle, start } = await fixture(t)
    let worker
    await assert.rejects(
      lifecycle.finish({
        verify: async () => {},
        admit: async () => {
          worker = await start()
          const interrupted = lifecycle.run(() => new Promise(() => {}))
          process.kill(process.pid, 'SIGTERM')
          await interrupted
        },
      }),
      /interrupted/,
    )
    await assert.rejects(access(root), { code: 'ENOENT' })
    assert.throws(() => process.kill(-worker.child.pid, 0), { code: 'ESRCH' })
  },
)
