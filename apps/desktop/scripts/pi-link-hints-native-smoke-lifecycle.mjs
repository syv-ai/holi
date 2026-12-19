import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { createConnection } from 'node:net'

export async function verifyPiLinkSmokeDrainage({ root, native, inventory, bridgeClosed }) {
  const absent = (pid) => {
    assert(Number.isSafeInteger(pid) && Math.abs(pid) > 1, 'invalid owned process identity')
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
      return true
    }
  }
  const listenerAbsent = (port) =>
    new Promise((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port })
      const finish = (result) => {
        socket.destroy()
        resolve(result)
      }
      socket.setTimeout(1000, () => finish(false))
      socket.once('connect', () => finish(false))
      socket.once('error', (error) => finish(error.code === 'ECONNREFUSED'))
    })
  if (inventory.electronPid) assert(absent(inventory.electronPid), 'owned Electron not drained')
  if (inventory.electronGroup)
    assert(absent(-inventory.electronGroup), 'owned Electron group not drained')
  if (native || inventory.native?.root)
    assert(
      native?.cleanup.runtimeRemoved && native.cleanup.serverClosed && !native.cleanup.error,
      'native fixture cleanup not confirmed',
    )
  if (inventory.native?.root) {
    const runtimeAbsent = await realpath(inventory.native.root).then(
      () => false,
      (error) => error.code === 'ENOENT',
    )
    assert(runtimeAbsent, 'native fixture profile retained')
  }
  const receipts = native?.cleanup.processes ?? []
  for (const launch of inventory.native?.launches ?? []) {
    assert(
      receipts.some(
        (receipt) =>
          receipt.nativePid === launch.nativePid && receipt.anchorPid === launch.anchorPid,
      ),
      'owned native launch has no drainage receipt',
    )
  }
  for (const receipt of receipts) {
    assert(receipt.drained, 'owned native process not drained')
    if (receipt.started === false) continue
    for (const key of ['supervisorPid', 'nativePid', 'anchorPid'])
      assert(absent(receipt[key]), 'owned native process retained')
    assert(absent(-receipt.anchorPid), 'owned native group retained')
  }
  assert(bridgeClosed, 'owned bridge not drained')
  assert(
    (await Promise.all(inventory.listenerPorts.map(listenerAbsent))).every(Boolean),
    'owned listener retained',
  )
  return { root, nativeDrained: true, listenersAbsent: true, electronAbsent: true }
}
