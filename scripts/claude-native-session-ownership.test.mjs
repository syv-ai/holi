import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createNativeSessionOwnership } from './claude-native-session-ownership.mjs'
import { startModelServer } from './claude-native-model.mjs'
import { startOwnedPty } from './pi-native-tui-process.mjs'

const sessionId = 'c146ed78-933c-4206-919e-24ed2f7b672b'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function terminalFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'holi-1168-ownership-test-'))
  let owner, terminal, observation, captured, model
  let bytes = Buffer.alloc(0)
  t.after(async () => {
    await owner?.teardown()
    await terminal?.close()
    if (model) {
      const closed = once(model.server, 'close')
      model.server.close()
      model.server.closeAllConnections()
      await closed
    }
    await rm(root, { recursive: true, force: true })
  })
  model = await startModelServer({
    onIdentity(value) {
      observation = value
      captured = owner.capture(value)
    },
  })
  const hook = fileURLToPath(new URL('./claude-native-identity-hook.mjs', import.meta.url))
  const source = `
    const {spawn}=require('node:child_process');
    process.stdin.on('data',()=>{
      const child=spawn(process.execPath,[${JSON.stringify(hook)},${JSON.stringify('http://127.0.0.1:' + model.port + '/fixture/identity')}],{env:{...process.env,CLAUDE_PID:String(process.pid)},stdio:['pipe','ignore','inherit']});
      child.stdin.end(JSON.stringify({hook_event_name:'SessionStart',session_id:${JSON.stringify(sessionId)},cwd:${JSON.stringify(root)},source:'startup'}));
    });
    process.stdout.write('ready');
  `
  terminal = await startOwnedPty({
    command: process.execPath,
    args: ['-e', source],
    cwd: root,
    env: { PATH: '/usr/bin:/bin', HOME: root },
    stateDirectory: join(root, 'pty'),
    timeoutMs: 10000,
    terminalSize: { columns: 120, rows: 40 },
  })
  let readListing = async () => {
    const journal = JSON.parse(await readFile(join(root, 'pty/owned-pty.json'), 'utf8'))
    return [{ kind: 'interactive', pid: journal.nativePid, cwd: root, sessionId }]
  }
  owner = createNativeSessionOwnership({
    journalPath: join(root, 'pty/owned-pty.json'),
    vault: root,
    output: () => bytes,
    exited: () => Boolean(terminal.nativeExit || terminal.failure),
    listing: () => readListing(),
  })
  while (!terminal.output.toString().includes('ready')) {
    if (terminal.failure) throw terminal.failure
    await delay(5)
  }
  await terminal.write('h')
  for (let count = 0; !captured; count++) {
    if (model.handlerError) throw model.handlerError
    if (count > 300) throw new Error('Constructed terminal hook was not captured')
    await delay(5)
  }
  return {
    owner,
    observation,
    mismatchListing() {
      const original = readListing
      readListing = async () =>
        (await original()).map((row) => ({ ...row, sessionId: 'another-native-session' }))
    },
    repaint() {
      bytes = Buffer.concat([bytes, Buffer.from('replaced screen')])
    },
    deferListing() {
      let release
      const result = readListing()
      const gate = new Promise((resolve) => {
        release = resolve
      })
      readListing = async () => {
        await gate
        return result
      }
      return release
    },
  }
}

test('physical hook and listing association expires on replaced output and failed navigation', async () => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let cleanup
    let failure
    try {
      const fixture = await terminalFixture({
        after(callback) {
          cleanup = callback
        },
      })
      const { owner } = fixture
      const accepted = await owner.observe('initial')
      assert.equal(accepted.currentSession?.sessionId, sessionId)
      fixture.repaint()
      assert.equal(owner.snapshot().currentSession, null)
      assert.equal((await owner.observe('settled-repaint')).currentSession?.sessionId, sessionId)
      await assert.rejects(
        owner.navigate(async () => {
          throw new Error('native navigation refused')
        }),
      )
      assert.equal((await owner.observe('failed-navigation')).currentSession, null)
      const retired = await owner.teardown()
      assert.equal(retired.currentSession, null)
      assert.ok(retired.checkpoints.some((entry) => entry.sessionId === sessionId))
    } catch (error) {
      failure = error
    }
    await cleanup?.()
    if (!failure) return
    if (attempt === 3 || !/^PTY process exceeded \d+ms deadline$/.test(failure.message))
      throw failure
    console.error(`Retrying native ownership test after attempt ${attempt} failed`, failure)
  }
})

for (const retirement of ['repaint', 'navigation', 'close', 'teardown']) {
  test(`queued listing cannot restore ownership after ${retirement}`, async (t) => {
    const fixture = await terminalFixture(t)
    const { owner } = fixture
    assert.equal((await owner.observe('initial')).currentSession?.sessionId, sessionId)
    const release = fixture.deferListing()
    const pending = owner.observe('queued')
    let teardown
    try {
      if (retirement === 'repaint') fixture.repaint()
      if (retirement === 'navigation') await owner.navigate(async () => {})
      if (retirement === 'close') owner.close()
      if (retirement === 'teardown') teardown = owner.teardown()
    } finally {
      release()
    }
    assert.equal((await pending).currentSession, null)
    await teardown
    assert.equal(owner.snapshot().currentSession, null)
  })
}

test('a hook from another physical client cannot replace the owned terminal identity', async (t) => {
  const { owner, observation } = await terminalFixture(t)
  assert.throws(() => owner.capture({ ...observation, hookPid: process.pid }))
  assert.throws(() => owner.capture({ ...observation, claudePid: String(process.pid) }))
})

test('native listing must independently agree with the physical hook identity', async (t) => {
  const fixture = await terminalFixture(t)
  assert.equal((await fixture.owner.observe('initial')).currentSession?.sessionId, sessionId)
  fixture.mismatchListing()
  assert.equal((await fixture.owner.observe('mismatched-listing')).currentSession, null)
})

test('ownership stays unavailable throughout an asynchronous navigation', async (t) => {
  const fixture = await terminalFixture(t)
  assert.equal((await fixture.owner.observe('initial')).currentSession?.sessionId, sessionId)
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const navigation = fixture.owner.navigate(() => gate)
  try {
    assert.equal(fixture.owner.snapshot().currentSession, null)
    assert.equal((await fixture.owner.observe('pending-navigation')).currentSession, null)
  } finally {
    release()
    await navigation
  }
  assert.equal(fixture.owner.snapshot().currentSession, null)
})
