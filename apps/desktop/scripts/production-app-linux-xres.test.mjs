import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { createOwnedProcesses } from './owned-processes.mjs'
import { startOwnedLinuxDisplay } from './owned-linux-display.mjs'

const helper = process.env.HOLI_XRES_HELPER
const fixture = process.env.HOLI_XRES_FIXTURE

test(
  'XRes client PID is kernel-derived and fails closed',
  {
    skip: process.platform !== 'linux' || !helper || !fixture,
    timeout: 15000,
  },
  async () => {
    const runtime = await mkdtemp(join(tmpdir(), 'holi-xres-test-'))
    const owned = createOwnedProcesses()
    let display
    try {
      display = await startOwnedLinuxDisplay({
        runtime,
        owned,
        signal: new AbortController().signal,
      })
      const env = { ...process.env, DISPLAY: display.name, XAUTHORITY: display.auth }
      const fixtureWindow = async (mode) => {
        const processRecord = owned.start(fixture, mode ? [mode] : [], { env, outputLimit: 1024 })
        const until = Date.now() + 3000
        while (!/^\d+\n/u.test(processRecord.stdout)) {
          if (processRecord.child.exitCode !== null)
            throw new Error('Xlib fixture exited before mapping')
          if (Date.now() > until) throw new Error('Xlib fixture did not map its window')
          await sleep(10)
        }
        return { processRecord, xid: processRecord.stdout.match(/^(\d+)\n/u)[1] }
      }
      for (const mode of [undefined, 'spoof']) {
        const { processRecord, xid } = await fixtureWindow(mode)
        const result = await owned.run(helper, [xid], { env, label: 'query XRes client PID' })
        assert.equal(Number(result.stdout.trim()), processRecord.child.pid)
        if (!mode)
          await assert.rejects(
            owned.run(helper, [xid], {
              env: { ...env, XAUTHORITY: join(runtime, 'missing') },
              label: 'authenticate XRes query',
            }),
          )
        await owned.stop(processRecord)
      }
      const destroyed = await fixtureWindow('destroy')
      const destroyedBy = Date.now() + 3000
      while (!destroyed.processRecord.stdout.includes('destroyed\n')) {
        assert(Date.now() < destroyedBy, 'Fixture did not destroy its window')
        await sleep(10)
      }
      await assert.rejects(
        owned.run(helper, [destroyed.xid], { env, label: 'query destroyed window' }),
      )
      await owned.stop(destroyed.processRecord)
      await assert.rejects(owned.run(helper, ['0'], { env, label: 'query invalid window' }))
    } finally {
      await owned.stopAll()
      await rm(runtime, { recursive: true, force: true })
    }
  },
)
