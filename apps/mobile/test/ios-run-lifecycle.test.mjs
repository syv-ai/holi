import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { getEventListeners, once } from 'node:events'
import { access, mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { runManagedIOSScenarios } from '../scripts/managed-ios-scenarios.mjs'

// A host adapter models only simctl's launch/terminate contract. The launched
// process and the unrelated sentinel are real disposable Node children.
test('cancellation drains its launched app and preserves the whole-run failure', async () => {
  const base = await mkdtemp(join(tmpdir(), 'holi-ios-cancel-'))
  const artifacts = join(base, 'artifacts')
  const container = join(base, 'container')
  await mkdir(artifacts)
  await mkdir(join(container, 'Documents'), { recursive: true })
  const controller = new AbortController()
  const children = new Set()
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  })
  children.add(sentinel)
  let launched
  const command = async (_file, args, options = {}) => {
    if (controller.signal.aborted && !Object.hasOwn(options, 'signal'))
      throw controller.signal.reason
    if (args[1] === 'keychain') return ''
    if (args[1] === 'launch') {
      launched = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
      })
      children.add(launched)
      await once(launched, 'spawn')
      controller.abort(new Error('cancel managed run'))
      return `ai.syv.holi.compatibility: ${launched.pid}`
    }
    if (args[1] === 'terminate') {
      if (launched && launched.exitCode === null && launched.signalCode === null) {
        launched.kill('SIGTERM')
        await once(launched, 'exit')
      }
      return ''
    }
    throw new Error(`Unexpected simulator command: ${args.join(' ')}`)
  }
  const cleanupCommand = (file, args, options = {}) =>
    command(file, args, { ...options, signal: undefined })
  try {
    await assert.rejects(
      runManagedIOSScenarios({
        simulator: 'disposable-simulator',
        container,
        bundleId: 'ai.syv.holi.compatibility',
        artifacts,
        runId: 'cancellation-fixture',
        command,
        cleanupCommand,
        signal: controller.signal,
      }),
      /cancel managed run/,
    )
    assert.ok(launched)
    assert.ok(
      launched.exitCode !== null || launched.signalCode !== null,
      'owned launched child was not reaped',
    )
    assert.equal(sentinel.exitCode, null, 'unrelated process was terminated')
    assert.deepEqual(getEventListeners(controller.signal, 'abort'), [])
    const failure = JSON.parse(await readFile(join(artifacts, 'managed-failure.json'), 'utf8'))
    assert.equal(failure.error.message, 'Error: cancel managed run')
    assert.equal(await exists(join(artifacts, 'managed-proof.json')), false)
    const cleanup = JSON.parse(await readFile(join(artifacts, 'managed-cleanup.json'), 'utf8'))
    assert.deepEqual(
      cleanup.resources.map(({ resource, status }) => [resource, status]),
      [
        ['managed-app', 'confirmed'],
        ['git-fixture', 'confirmed'],
        ['request-file', 'confirmed'],
      ],
    )
  } finally {
    const exits = [...children].map((child) =>
      child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve()
        : once(child, 'exit'),
    )
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.all(exits)
    await rm(base, { recursive: true, force: true })
  }
})

test('work deadline keeps its outcome while independent cleanup drains the owned child', async () => {
  const base = await mkdtemp(join(tmpdir(), 'holi-ios-deadline-'))
  const artifacts = join(base, 'artifacts')
  const container = join(base, 'container')
  await mkdir(artifacts)
  await mkdir(join(container, 'Documents'), { recursive: true })
  const deadline = Object.assign(new Error('work deadline expired'), { timedOut: true })
  const controller = new AbortController()
  const children = new Set()
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  })
  children.add(sentinel)
  let launched
  const command = async (_file, args) => {
    if (args[1] === 'keychain') return ''
    if (args[1] === 'launch') {
      launched = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
      })
      children.add(launched)
      await once(launched, 'spawn')
      controller.abort(deadline)
      return `ai.syv.holi.compatibility: ${launched.pid}`
    }
    throw deadline
  }
  const cleanupCommand = async (_file, args) => {
    assert.deepEqual(args.slice(1, 2), ['terminate'])
    if (launched && launched.exitCode === null && launched.signalCode === null) {
      launched.kill('SIGTERM')
      await once(launched, 'exit')
    }
    return ''
  }
  try {
    await assert.rejects(
      runManagedIOSScenarios({
        simulator: 'disposable-simulator',
        container,
        bundleId: 'ai.syv.holi.compatibility',
        artifacts,
        runId: 'deadline-fixture',
        command,
        cleanupCommand,
        signal: controller.signal,
      }),
      (error) => error === deadline,
    )
    assert.ok(launched)
    assert.ok(launched.exitCode !== null || launched.signalCode !== null)
    assert.equal(sentinel.exitCode, null, 'unrelated process was terminated')
    const cleanup = JSON.parse(await readFile(join(artifacts, 'managed-cleanup.json'), 'utf8'))
    assert.equal(cleanup.resources[0].resource, 'managed-app')
    assert.equal(cleanup.resources[0].status, 'confirmed')
  } finally {
    const exits = [...children].map((child) =>
      child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve()
        : once(child, 'exit'),
    )
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.all(exits)
    await rm(base, { recursive: true, force: true })
  }
})

async function exists(path) {
  try {
    await access(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
