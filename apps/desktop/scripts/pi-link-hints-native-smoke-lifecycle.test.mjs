import assert from 'node:assert/strict'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startOwnedPty } from '../../../scripts/pi-native-tui-process.mjs'
import { createLocalModelServer } from '../../../scripts/pi-native-tui-fixture.mjs'
import { createPiVaultSmokeLifecycle } from './pi-vault-hints-native-smoke-lifecycle.mjs'
import { verifyPiLinkSmokeDrainage } from './pi-link-hints-native-smoke-lifecycle.mjs'

for (const interruption of ['SIGINT', 'SIGTERM', 'early-close']) {
  test(
    `${interruption} joins owned producer shutdown before removing profiles and listeners`,
    { timeout: 20000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'holi-link-lifecycle-test-'))
      const root = join(directory, 'profile')
      await mkdir(root)
      const nativeRoot = join(root, 'producer')
      const lifecycle = createPiVaultSmokeLifecycle({ root, shutdownMs: 1000 })
      const fixture = createLocalModelServer()
      let handle, child, producer
      try {
        await new Promise((resolve) => fixture.server.listen(0, '127.0.0.1', resolve))
        handle = await startOwnedPty({
          command: process.execPath,
          args: ['-e', 'setInterval(() => {}, 1000)'],
          cwd: root,
          env: { PATH: process.env.PATH, HOME: root, TMPDIR: root },
          stateDirectory: nativeRoot,
          timeoutMs: 10000,
        })
        await handle.waitForNativePid()
        const launch = JSON.parse(await readFile(join(nativeRoot, 'owned-pty.json'), 'utf8'))
        child = lifecycle.start(
          process.execPath,
          [
            '-e',
            `
        const server = require('node:net').createServer(socket => socket.end())
        process.on('SIGTERM', () => server.close())
        server.listen(0, '127.0.0.1', () => console.log(server.address().port))
      `,
          ],
          {
            detached: true,
            cwd: root,
            env: { PATH: process.env.PATH, HOME: root, TMPDIR: root },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        const ready = await Promise.race([
          once(child.stdout, 'data'),
          lifecycle.wait(child, 2000).then(() => null),
        ])
        assert(ready, 'owned listener did not become ready before deadline')
        const [bytes] = ready
        const inventory = {
          electronPid: child.pid,
          electronGroup: child.pid,
          listenerPorts: [fixture.server.address().port, Number(bytes.toString().trim())],
          native: { root: nativeRoot, launches: [launch] },
        }
        producer = (async () => {
          await new Promise((resolve) =>
            lifecycle.abortSignal.addEventListener('abort', resolve, { once: true }),
          )
          const receipt = await handle.close()
          fixture.server.closeAllConnections()
          await new Promise((resolve) => fixture.server.close(resolve))
          await rm(nativeRoot, { recursive: true, force: true })
          return { cleanup: { runtimeRemoved: true, serverClosed: true, processes: [receipt] } }
        })()
        if (interruption === 'early-close') {
          child.kill('SIGTERM')
          await lifecycle.wait(child, 1000)
          lifecycle.cancel(new Error('owned Electron closed early'))
        } else {
          const interrupted = lifecycle.run(() => new Promise(() => {}))
          process.kill(process.pid, interruption)
          await assert.rejects(interrupted, /interrupted/)
        }
        const native = await producer
        await assert.rejects(
          lifecycle.finish({
            verify: () =>
              verifyPiLinkSmokeDrainage({ root, native, inventory, bridgeClosed: true }),
            admit: () => assert.fail('interrupted acceptance cannot pass'),
          }),
          /interrupted|closed early/,
        )
        await assert.rejects(access(root), { code: 'ENOENT' })
        for (const pid of [
          launch.supervisorPid,
          launch.nativePid,
          launch.anchorPid,
          -launch.anchorPid,
          child.pid,
          -child.pid,
        ])
          assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
      } finally {
        if (!lifecycle.abortSignal.aborted) lifecycle.cancel(new Error('test cleanup'))
        await producer?.catch(() => {})
        await handle?.close()
        fixture.server.closeAllConnections()
        if (fixture.server.listening) await new Promise((resolve) => fixture.server.close(resolve))
        await lifecycle.finish({ verify: async () => {}, admit: async () => {} }).catch(() => {})
        lifecycle.dispose()
        await rm(directory, { recursive: true, force: true })
      }
    },
  )
}

test('live listeners and missing native drainage retain scratch instead of claiming cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-link-live-test-'))
  const fixture = createLocalModelServer()
  const lifecycle = createPiVaultSmokeLifecycle({ root })
  try {
    await new Promise((resolve) => fixture.server.listen(0, '127.0.0.1', resolve))
    const inventory = { listenerPorts: [fixture.server.address().port] }
    await assert.rejects(
      lifecycle.finish({
        verify: () => verifyPiLinkSmokeDrainage({ root, inventory, bridgeClosed: true }),
        admit: () => assert.fail('live listener cannot pass'),
      }),
      /listener retained/,
    )
    await access(root)
    inventory.native = { root: join(root, 'producer'), launches: [] }
    await assert.rejects(
      verifyPiLinkSmokeDrainage({ root, inventory, bridgeClosed: true }),
      /cleanup not confirmed/,
    )
  } finally {
    fixture.server.closeAllConnections()
    await new Promise((resolve) => fixture.server.close(resolve))
    lifecycle.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
