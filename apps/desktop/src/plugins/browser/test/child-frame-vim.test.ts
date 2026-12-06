import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const addressing = vi.hoisted(() => ({ createFrameAddressing: vi.fn() }))
vi.mock('../main/frame-addressing', () => addressing)
import { createChildFrameVim } from '../main/child-frame-vim'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const windows: Array<JSDOM['window']> = []
afterEach(() => {
  for (const window of windows.splice(0)) window.close()
})
beforeEach(() => addressing.createFrameAddressing.mockReset())

async function setup() {
  const dom = new JSDOM('<!doctype html><input id="field">', { runScripts: 'outside-only' })
  windows.push(dom.window)
  const frame = { detached: false, url: 'https://child.example/', frames: [] as object[] }
  const mainFrame = { detached: false, url: 'https://root.example/', frames: [frame] }
  const contents: {
    focusedFrame: object
    mainFrame: typeof mainFrame
    isDestroyed: () => boolean
  } = { focusedFrame: frame, mainFrame, isDestroyed: () => false }
  let presented = true
  let resolution: Deferred<void> | null = null
  let evaluation: (Deferred<void> & { entered: Deferred<void> }) | null = null
  let geometryCapture: Deferred<void> | null = null
  let rejectDirectMapping = false
  let childEnableCalls = 0
  let geometryCreates = 0
  let geometryDisposals = 0
  const resolutionEntered = deferred<void>()
  addressing.createFrameAddressing.mockImplementation((_contents, current) => {
    const revoked = new WeakSet<object>()
    let disposed = false
    const addresses = new WeakMap<object, object>()
    const leases = new WeakMap<object, WeakMap<object, object>>()
    const valid = (capture: object) => {
      if (disposed || revoked.has(capture) || !current(capture)) throw new Error('departed owner')
    }
    return {
      async resolve(_frame: object, capture: object) {
        valid(capture)
        resolutionEntered.resolve()
        if (resolution) await resolution.promise
        valid(capture)
        let frames = leases.get(capture)
        if (!frames) leases.set(capture, (frames = new WeakMap()))
        let address = frames.get(_frame)
        if (!address) {
          address = {}
          frames.set(_frame, address)
          addresses.set(address, capture)
        }
        return address
      },
      async evaluate(address: object, expression: string) {
        const capture = addresses.get(address)
        if (!capture) throw new Error('unknown address')
        valid(capture)
        // Native evaluation dispatches before awaiting its response. Run the
        // actual expression in its own DOM world, including nonce validation.
        const result = dom.window.eval(expression)
        if (expression.includes('hints.enableChild(true)')) childEnableCalls++
        const paused = evaluation
        if (paused) {
          evaluation = null
          paused.entered.resolve()
          await paused.promise
        }
        valid(capture)
        return result
      },
      isCurrent(address: object) {
        const capture = addresses.get(address)
        if (!capture) return false
        try {
          valid(capture)
          return true
        } catch {
          return false
        }
      },
      async captureGeometry(address: object) {
        geometryCreates++
        const capture = addresses.get(address)
        if (!capture) throw new Error('unknown address')
        valid(capture)
        if (geometryCapture) await geometryCapture.promise
        let live = true
        const current = () => {
          if (!live) return false
          try {
            valid(capture)
            return true
          } catch {
            return false
          }
        }
        return {
          current,
          dispose: () => {
            if (live) geometryDisposals++
            live = false
          },
          visibleClip: async () =>
            current() ? { left: 0, top: 0, right: 1024, bottom: 768 } : null,
          projectDirectPoints: async (points: { x: number; y: number }[]) => {
            if (!current()) throw new Error('departed geometry')
            return points
          },
          clickDirect: async (_point: { x: number; y: number }, guard: () => boolean) =>
            current() && guard(),
        }
      },
      async projectDirectPoints(_address: object, points: { x: number; y: number }[]) {
        if (rejectDirectMapping) throw new Error('unsupported direct mapping')
        return points
      },
      async clickDirect() {
        return true
      },
      async observeFocus(address: object, onChange: (focused: boolean) => void) {
        const capture = addresses.get(address)
        if (!capture) throw new Error('unknown address')
        valid(capture)
        const report = (event: Event) => {
          if (!event.isTrusted) return
          try {
            valid(capture)
          } catch {
            return
          }
          onChange(event.type === 'focus')
        }
        dom.window.addEventListener('focus', report, true)
        dom.window.addEventListener('blur', report, true)
        return () => {
          dom.window.removeEventListener('focus', report, true)
          dom.window.removeEventListener('blur', report, true)
        }
      },
      revoke(capture: object) {
        revoked.add(capture)
      },
      dispose() {
        disposed = true
      },
    }
  })
  const vim = createChildFrameVim(
    contents as never,
    () => presented,
    () => {},
  )
  await vim.configure(true)
  return {
    dom,
    contents,
    vim,
    resolutionEntered,
    depart: () => {
      presented = false
    },
    pauseResolution: () => (resolution = deferred<void>()),
    pauseEvaluation: () =>
      (evaluation = Object.assign(deferred<void>(), { entered: deferred<void>() })),
    pauseGeometry: () => (geometryCapture = deferred<void>()),
    rejectDirectMapping: () => (rejectDirectMapping = true),
    childEnableCalls: () => childEnableCalls,
    geometryCounts: () => ({ creates: geometryCreates, disposals: geometryDisposals }),
  }
}

describe('child-frame editing ownership', () => {
  it('settles pending configuration when native contents disappear before presentation can be read', async () => {
    let destroyed = false
    const contents = { isDestroyed: () => destroyed }
    const vim = createChildFrameVim(
      contents as never,
      () => {
        if (destroyed) throw new Error('native view presentation is unavailable after destruction')
        return true
      },
      () => {},
    )
    const pending = vim.configure(true)
    destroyed = true
    await expect(pending).resolves.toBeUndefined()
    expect(await vim.mode()).toBeNull()
    vim.dispose()
  })

  it('rejects pending resolution after revocation', async () => {
    const h = await setup()
    const gate = h.pauseResolution()
    const pending = h.vim.mode()
    await h.resolutionEntered.promise
    void h.vim.revoke()
    gate.resolve()
    expect(await pending).toBeNull()
    expect(await h.vim.mode()).toBeNull()
    h.vim.dispose()
  })

  it('samples a newly focused child without waiting for the previous child evaluation', async () => {
    const h = await setup()
    h.dom.window.document.querySelector('input')!.focus()
    const previousFrame = h.contents.focusedFrame
    const gate = h.pauseEvaluation()
    const previous = h.vim.mode()
    await gate.entered.promise

    const nextFrame = { detached: false, url: 'https://other.example/', frames: [] }
    h.contents.focusedFrame = nextFrame
    const next = h.vim.mode()
    expect(await next).toMatchObject({ mode: 'insert', enabled: true })

    gate.resolve()
    expect(await previous).toBeNull()
    h.contents.focusedFrame = previousFrame
    h.vim.dispose()
  })

  it('rejects a native result when presentation and focus depart after dispatch', async () => {
    const h = await setup()
    const gate = h.pauseEvaluation()
    const pending = h.vim.mode()
    await gate.entered.promise
    h.depart()
    h.contents.focusedFrame = { detached: false }
    gate.resolve()
    expect(await pending).toBeNull()
    h.vim.dispose()
  })

  it('can refocus a document whose arming response arrived during focus departure', async () => {
    const h = await setup()
    const frame = h.contents.focusedFrame
    const field = h.dom.window.document.querySelector('input')!
    field.focus()
    const gate = h.pauseEvaluation()
    const pending = h.vim.mode()
    await gate.entered.promise
    field.blur()
    h.contents.focusedFrame = { detached: false }
    gate.resolve()
    expect(await pending).toBeNull()
    h.contents.focusedFrame = frame
    field.focus()
    expect(await h.vim.mode()).toMatchObject({ mode: 'insert', enabled: true })
    h.vim.dispose()
  })

  it('rejects pending and queued observations after focus leaves and returns', async () => {
    const h = await setup()
    const field = h.dom.window.document.querySelector('input')!
    field.focus()
    const queued = await h.vim.mode()
    expect(queued?.current()).toBe(true)
    const gate = h.pauseEvaluation()
    const pending = h.vim.mode()
    await gate.entered.promise
    field.blur()
    field.focus()
    gate.resolve()
    expect(await pending).toBeNull()
    expect(queued?.current()).toBe(false)
    expect(await h.vim.mode()).toMatchObject({ mode: 'insert', enabled: true })
    h.vim.dispose()
  })

  it('discovers descendants recursively and focuses a deeply nested HTTP frame', async () => {
    const h = await setup()
    const parent = h.contents.mainFrame.frames[0] as { frames: object[] }
    const nested = { detached: false, url: 'https://nested.example/', frames: [] as object[] }
    parent.frames.push(nested)
    h.contents.focusedFrame = nested

    const worlds = await h.vim.hintWorlds(true)

    expect(worlds).toHaveLength(1)
    expect(worlds[0]?.current()).toBe(true)
    h.vim.dispose()
  })

  it('does not enable child hints when its frame mapping is unsupported', async () => {
    const h = await setup()
    h.rejectDirectMapping()

    expect(await h.vim.hintWorlds(true)).toEqual([])
    expect(h.childEnableCalls()).toBe(0)
    h.vim.dispose()
  })

  it('keeps focused-world polling free of geometry resources and shares geometry on demand', async () => {
    const h = await setup()
    const [world] = await h.vim.hintWorlds(true)
    expect(world?.current()).toBe(true)
    expect(h.geometryCounts()).toEqual({ creates: 0, disposals: 0 })

    await world!.visibleClip()
    await world!.projectDirectPoints([{ x: 3, y: 4 }])
    expect(h.geometryCounts()).toEqual({ creates: 1, disposals: 0 })
    world!.dispose()
    expect(h.geometryCounts()).toEqual({ creates: 1, disposals: 1 })
    h.vim.dispose()
  })

  it('releases geometry that finishes capturing after its world is disposed', async () => {
    const h = await setup()
    const [world] = await h.vim.hintWorlds(true)
    const gate = h.pauseGeometry()
    const pending = world!.visibleClip()
    await vi.waitFor(() => expect(h.geometryCounts().creates).toBe(1))
    world!.dispose()
    gate.resolve()
    await expect(pending).resolves.toBeNull()
    expect(h.geometryCounts()).toEqual({ creates: 1, disposals: 1 })
    expect(world!.current()).toBe(false)
    h.vim.dispose()
  })

  it('starts a current child in insert mode and stops reporting after disposal', async () => {
    const h = await setup()
    h.dom.window.document.querySelector('input')!.focus()
    expect(await h.vim.mode()).toMatchObject({ mode: 'insert', enabled: true })
    h.vim.dispose()
    expect(await h.vim.mode()).toBeNull()
  })
})
