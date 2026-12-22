import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import { readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

export function createPiVaultSmokeLifecycle({ root, shutdownMs = 8000 }) {
  const controller = new AbortController()
  const children = new Map()
  let signal
  const interrupt = (name) => {
    signal ??= name
    controller.abort(new Error('Native acceptance interrupted by ' + signal))
  }
  const handlers = ['SIGINT', 'SIGTERM'].map((name) => {
    const handler = () => interrupt(name)
    process.on(name, handler)
    return [name, handler]
  })
  const check = () => controller.signal.throwIfAborted()
  const run = async (operation) => {
    check()
    let rejectAbort
    const aborted = new Promise((_, reject) => {
      rejectAbort = () => reject(controller.signal.reason)
      controller.signal.addEventListener('abort', rejectAbort, { once: true })
    })
    try {
      return await Promise.race([operation(), aborted])
    } finally {
      controller.signal.removeEventListener('abort', rejectAbort)
    }
  }
  const start = (command, args, options = {}) => {
    check()
    const child = spawn(command, args, options)
    const state = { child, group: options.detached ? child.pid : null, result: null }
    state.exited = new Promise((resolve) => {
      child.once('error', (error) => {
        state.error = error
      })
      child.once('close', (code, signal) => {
        state.result = { code, signal }
        resolve(state.result)
      })
    })
    children.set(child, state)
    return child
  }
  const wait = async (child, ms) => {
    const state = children.get(child)
    if (!state) throw new Error('Unowned native smoke child')
    let timer
    try {
      return await Promise.race([
        state.exited,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), ms)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  const stop = async (child, { grace = true } = {}) => {
    const state = children.get(child)
    if (!state) throw new Error('Unowned native smoke child')
    const groupAbsent = () => {
      if (!state.group) return true
      try {
        process.kill(-state.group, 0)
        return false
      } catch (error) {
        return error.code === 'ESRCH'
      }
    }
    const kill = (signal) => {
      try {
        if (state.group) process.kill(-state.group, signal)
        else if (!state.result) child.kill(signal)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    let result = state.result ?? (grace ? await wait(child, shutdownMs) : null)
    let forced = false
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      if (result && groupAbsent()) break
      forced ||= signal === 'SIGKILL'
      kill(signal)
      const deadline = Date.now() + shutdownMs
      result = await wait(child, shutdownMs)
      while (result && !groupAbsent() && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
    if (!result || !groupAbsent())
      throw new Error('Owned native smoke process or group did not drain')
    state.forced ||= forced
    return { ...result, forced: Boolean(state.forced) }
  }
  const finish = async ({ verify, admit }) => {
    let drained = false
    let forced = false
    try {
      for (const child of children.keys()) {
        const result = await stop(child, { grace: false })
        forced ||= result.forced
      }
      await verify()
      drained = true
      check()
      if (forced) throw new Error('Owned native smoke child required forced shutdown')
      return await admit()
    } finally {
      for (const child of children.keys()) {
        const result = await stop(child, { grace: false })
        forced ||= result.forced
      }
      if (drained) {
        await rm(root, { recursive: true, force: true })
        const removed = await realpath(root).then(
          () => false,
          (error) => error.code === 'ENOENT',
        )
        if (!removed) throw new Error('Owned native smoke root was not removed')
      }
      if (forced) throw new Error('Owned native smoke child required forced shutdown')
    }
  }
  return {
    check,
    abortSignal: controller.signal,
    cancel(error) {
      controller.abort(error)
    },
    run,
    start,
    wait,
    stop,
    finish,
    get signal() {
      return signal
    },
    dispose() {
      for (const [name, handler] of handlers) process.removeListener(name, handler)
    },
  }
}

export async function verifyPiVaultSmokeDrainage({
  root,
  evidence,
  electronPid,
  exit,
  listenerPorts,
  navigation,
}) {
  const absent = (pid) => {
    if (!Number.isSafeInteger(pid) || Math.abs(pid) <= 1) return false
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return error.code === 'ESRCH'
    }
  }
  const pathAbsent = async (path) => {
    if (typeof path !== 'string' || !path.startsWith(root + '/')) return false
    return realpath(path).then(
      () => false,
      (error) => error.code === 'ENOENT',
    )
  }
  const listenerAbsent = (port) =>
    new Promise((resolve) => {
      const connection = createConnection({ host: '127.0.0.1', port })
      const finish = (absent) => {
        connection.destroy()
        resolve(absent)
      }
      connection.setTimeout(1000, () => finish(false))
      connection.once('connect', () => finish(false))
      connection.once('error', (error) => finish(error.code === 'ECONNREFUSED'))
    })
  const native = JSON.parse(await readFile(join(evidence, 'native-proof.json'), 'utf8'))
  const profiles = await Promise.all(
    native.contexts.map((context) => pathAbsent(context.directory)),
  )
  const receiptAbsent = (receipt) =>
    receipt?.drained === true &&
    !receipt.failure &&
    ['supervisorPid', 'nativePid', 'anchorPid'].every((key) => absent(receipt[key]))
  const processesAbsent = (context) =>
    context.snapshot.native.every(({ receipt }) => receiptAbsent(receipt))
  const groupsAbsent = (context) =>
    context.snapshot.native.every(({ receipt }) => absent(-receipt?.anchorPid))
  const listenersAbsent = (await Promise.all([...listenerPorts].map(listenerAbsent))).every(Boolean)
  const ownerProfiles = await Promise.all(native.owners.map((owner) => pathAbsent(owner.directory)))
  const launches = native.launches ?? []
  const launchesAbsent = launches.every(
    (launch) => receiptAbsent(launch.receipt) && absent(-launch.receipt.anchorPid),
  )
  const nativePidsAbsent = (native.nativePids ?? []).every(
    (pid) =>
      absent(pid) &&
      launches.some((launch) => launch.pid === pid && launch.receipt?.nativePid === pid),
  )
  const drained =
    launchesAbsent &&
    nativePidsAbsent &&
    native.cleanup.ownersDrained &&
    native.cleanup.bridgeClosed &&
    native.owners.every(
      (owner, index) => owner.removed && owner.nativeDrained && ownerProfiles[index],
    ) &&
    native.contexts.every(
      (context, index) =>
        context.removed && profiles[index] && processesAbsent(context) && groupsAbsent(context),
    )
  assert(drained, 'retained Pi processes, groups or profiles not drained')
  assert(listenersAbsent, 'owned listeners not drained')
  assert(absent(electronPid), 'owned Electron process not drained')
  return {
    electronClosed: exit?.code === 0,
    bridgeClosed: native.cleanup.bridgeClosed,
    listenersAbsent,
    listenerPorts: [...listenerPorts],
    rootRemoved: false,
    owners: (navigation?.owners ?? []).map((owner) => {
      const context = native.contexts.find((context) => context.sessionId === owner.sessionId)
      return {
        remote: context?.remote,
        sessionId: context?.sessionId,
        terminalId: context?.terminalId,
        physicalIds: context?.physicalIds.map((physical) => ({ ...physical, receipt: null })),
        drained: Boolean(
          context?.snapshot.native.every(({ receipt }) => receipt?.drained === true),
        ),
        processesAbsent: Boolean(context && processesAbsent(context)),
        groupAbsent: Boolean(context && groupsAbsent(context)),
        profileRemoved: Boolean(context?.removed && profiles[native.contexts.indexOf(context)]),
      }
    }),
  }
}
