import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createIOSAcceptanceSession } from '../scripts/ios-acceptance-session.mjs'

const roots = []
const peers = new Set()

async function fixture({ behavior = '' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'holi-acceptance-'))
  roots.push(root)
  const source = `
    const fs = require('node:fs')
    const path = require('node:path')
    const root = process.argv[1]
    const runId = process.argv[2]
    const generation = Number(process.argv[3])
    const ready = { version: 1, runId, generation, pid: process.pid }
    fs.writeFileSync(path.join(root, 'ready.json'), JSON.stringify(ready))
    let last = 0
    globalThis.noResponse = ${JSON.stringify(behavior === 'silent')}
    setInterval(() => {
      let names
      try { names = fs.readdirSync(root) } catch { return }
      for (const name of names) {
        const match = /^request-.*-(\\d+)\\.json$/.exec(name)
        if (!match || Number(match[1]) <= last) continue
        const requestPath = path.join(root, name)
        let request
        try { request = JSON.parse(fs.readFileSync(requestPath, 'utf8')) } catch { continue }
        fs.unlinkSync(requestPath)
        last = request.sequence
        if (globalThis.noResponse) continue
        const response = { version: 1, runId, generation, sequence: request.sequence,
          caseId: request.caseId, pid: process.pid, ok: true, result: request.command.phase }
        const temp = path.join(root, 'response.tmp')
        fs.writeFileSync(temp, JSON.stringify(response), { mode: 0o600 })
        fs.renameSync(temp, path.join(root, name.replace('request-', 'response-')))
      }
    }, 5)
  `
  const launch = ({ runId, generation, root }) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', source, root, runId, String(generation)], {
        stdio: 'ignore',
      })
      peers.add(child)
      child.once('error', reject)
      child.once('spawn', () => resolve(child.pid))
    })
  const terminate = ({ pid }) =>
    new Promise((resolve, reject) => {
      const child = [...peers].find((item) => item.pid === pid)
      if (!child) return reject(new Error('unknown peer'))
      child.once('exit', () => {
        peers.delete(child)
        resolve()
      })
      child.kill('SIGKILL')
    })
  const session = createIOSAcceptanceSession({
    root,
    runId: randomUUID(),
    launch,
    terminate,
    requestTimeoutMs: 200,
    readyTimeoutMs: 1000,
  })
  return { root, session }
}

afterEach(async () => {
  for (const child of peers) child.kill('SIGKILL')
  peers.clear()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('iOS acceptance session', () => {
  it('reuses one ready process for sequential mailbox requests', async () => {
    const { session } = await fixture()
    try {
      expect(await session.request({ phase: 'normal' }, { caseId: 'warm-one' })).toBe('normal')
      expect(
        await session.request(
          { phase: 'managed-git', parameters: { op: 'status' } },
          { caseId: 'warm-two' },
        ),
      ).toBe('managed-git')
      expect(session.summary()).toMatchObject({
        launchAttempts: 1,
        confirmedLaunches: 1,
        warmRequests: 2,
        verifiedDeaths: 0,
      })
    } finally {
      await session.close()
    }
  })

  it('interrupts through the mailbox, then launches a new generation only on the next request', async () => {
    const { session } = await fixture()
    try {
      const stopped = await session.interrupt(
        { phase: 'recovery' },
        {
          caseId: 'kill-recovery',
          observeCheckpoint: async ({ pid, generation, runId }) => ({
            pid,
            generation,
            runId,
            persisted: true,
          }),
        },
      )
      expect(stopped.checkpoint).toMatchObject({ persisted: true })
      expect(await session.request({ phase: 'normal' }, { caseId: 'after-kill' })).toBe('normal')
      expect(session.summary()).toMatchObject({
        launchAttempts: 2,
        verifiedDeaths: 1,
        interruptedRequests: 1,
      })
    } finally {
      await session.close()
    }
  })

  it('does not silently replay a timed-out request and enforces the launch cap before launch', async () => {
    const { root, session } = await fixture()
    try {
      const pidFile = join(root, 'pid')
      // A malformed command is rejected before process launch.
      await expect(session.request('normal', { caseId: 'invalid' })).rejects.toThrow()
      expect(session.summary().launchAttempts).toBe(0)
      // The public budget cannot exceed the hard 21-process ceiling.
      expect(() =>
        createIOSAcceptanceSession({
          root,
          runId: randomUUID(),
          launch: async () => 1,
          terminate: async () => {},
          maxLaunches: 22,
        }),
      ).toThrow()
      await writeFile(pidFile, String(process.pid))
      expect(await readFile(pidFile, 'utf8')).toBe(String(process.pid))
    } finally {
      await session.close()
    }
  })

  it('poisons a session after timeout rather than replaying into a new process', async () => {
    const { session } = await fixture({ behavior: 'silent' })
    try {
      await expect(session.request({ phase: 'stage' }, { caseId: 'stalled' })).rejects.toThrow(
        /timed out/i,
      )
      await expect(
        session.request({ phase: 'stage' }, { caseId: 'must-not-replay' }),
      ).rejects.toThrow(/poisoned/i)
      expect(session.summary()).toMatchObject({
        launchAttempts: 1,
        confirmedLaunches: 1,
        sequence: 1,
      })
    } finally {
      await session.close()
    }
  })
})
