import { expect, it, vi } from 'vitest'
import { registerBuffer } from '../buffer-registry'
import { listenForQuitFlush } from '../quit-flush'

function channel(prepareClose?: () => Promise<void>) {
  let request!: (value: { id: string; purpose?: 'window-close' }) => void
  let cancel!: (value: { id: string }) => void
  const done = vi.fn()
  const stop = listenForQuitFlush(
    {
      onFlushRequest: (cb) => {
        request = cb
        return () => {}
      },
      onFlushCancelled: (cb) => {
        cancel = cb
        return () => {}
      },
      flushDone: done,
    },
    prepareClose,
  )
  return {
    request: (id: string, purpose?: 'window-close') => request({ id, purpose }),
    cancel: (id: string) => cancel({ id }),
    done,
    stop,
  }
}

it('holds editing frozen after a successful save until shutdown is cancelled', async () => {
  const freeze = vi.fn()
  const off = registerBuffer(async () => {}, undefined, freeze)
  const quit = channel()
  try {
    quit.request('one')
    expect(freeze).toHaveBeenLastCalledWith(true)
    await vi.waitFor(() => expect(quit.done).toHaveBeenCalledWith('one'))
    expect(freeze).toHaveBeenLastCalledWith(true)
    quit.cancel('one')
    expect(freeze).toHaveBeenLastCalledWith(false)
  } finally {
    quit.stop()
    off()
  }
})

it('reports failure, unlocks editing, and allows a fresh quit', async () => {
  const freeze = vi.fn()
  const save = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined)
  const off = registerBuffer(save, undefined, freeze)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const quit = channel()
  try {
    quit.request('one')
    await vi.waitFor(() => expect(quit.done).toHaveBeenCalledWith('one', 'disk full'))
    expect(freeze).toHaveBeenLastCalledWith(false)
    quit.request('two')
    await vi.waitFor(() => expect(quit.done).toHaveBeenCalledWith('two'))
    expect(freeze).toHaveBeenLastCalledWith(true)
  } finally {
    quit.stop()
    off()
    log.mockRestore()
  }
})

it('runs close preparation only for window-close and reports its failure', async () => {
  const prepareClose = vi.fn().mockRejectedValue(new Error('plugin refused'))
  const quit = channel(prepareClose)
  try {
    quit.request('quit')
    await vi.waitFor(() => expect(quit.done).toHaveBeenCalledWith('quit'))
    expect(prepareClose).not.toHaveBeenCalled()
    quit.cancel('quit')
    quit.request('close', 'window-close')
    await vi.waitFor(() => expect(quit.done).toHaveBeenCalledWith('close', 'plugin refused'))
    expect(prepareClose).toHaveBeenCalledTimes(1)
  } finally {
    quit.stop()
  }
})

it('does not prepare a cancelled window close after a slow save', async () => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const off = registerBuffer(() => pending)
  const prepareClose = vi.fn().mockResolvedValue(undefined)
  const quit = channel(prepareClose)
  try {
    quit.request('close', 'window-close')
    quit.cancel('close')
    finish()
    await Promise.resolve()
    await Promise.resolve()
    expect(prepareClose).not.toHaveBeenCalled()
    expect(quit.done).not.toHaveBeenCalled()
  } finally {
    finish()
    quit.stop()
    off()
  }
})

it('a cancelled slow request cannot unlock the next quit when it completes', async () => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const freeze = vi.fn()
  const off = registerBuffer(() => pending, undefined, freeze)
  const quit = channel()
  try {
    quit.request('one')
    quit.cancel('one')
    expect(freeze).toHaveBeenLastCalledWith(false)
    quit.request('two')
    finish()
    await vi.waitFor(() => expect(quit.done).toHaveBeenCalledWith('two'))
    expect(freeze).toHaveBeenLastCalledWith(true)
    quit.cancel('one')
    expect(freeze).toHaveBeenLastCalledWith(true)
    quit.cancel('two')
    expect(freeze).toHaveBeenLastCalledWith(false)
  } finally {
    finish()
    quit.stop()
    off()
  }
})
