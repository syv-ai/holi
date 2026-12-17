const IDLE_MS = 5_000

export interface TurnSignalsDeps {
  onBegin(): void
  onEnd(): void
  idleMs?: number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export interface TurnSignals {
  input(data: string): void
  output(data: string): void
  begin(): void
  end(): void
  readonly inTurn: boolean
  readonly native: boolean
  status(state: 'idle' | 'working' | 'blocked' | 'done' | 'error' | null): void
  dispose(): void
}

const PASTE = /\x1b\[200~[\s\S]*?\x1b\[201~/g

/** @public */
export function submits(data: string): boolean {
  return data.replace(PASTE, '').includes('\r')
}

export function createTurnSignals(deps: TurnSignalsDeps): TurnSignals {
  const idleMs = deps.idleMs ?? IDLE_MS
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  let inTurn = false
  let timer: unknown = null
  let disposed = false
  let nativeState: 'idle' | 'working' | 'blocked' | 'done' | 'error' | null = null

  const stopTimer = (): void => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  const arm = (): void => {
    stopTimer()
    if (nativeState !== null) return
    timer = setTimer(() => {
      timer = null
      finish()
    }, idleMs)
  }
  const finish = (): void => {
    stopTimer()
    if (!inTurn || disposed) return
    inTurn = false
    deps.onEnd()
  }
  const begin = (): void => {
    if (disposed || inTurn) return
    inTurn = true
    deps.onBegin()
    arm()
  }

  return {
    input(data) {
      if (nativeState === 'working' || nativeState === 'blocked') return
      if (nativeState === 'idle') nativeState = null
      if (submits(data)) begin()
    },
    begin,
    output() {
      if (disposed || nativeState !== null) return
      if (inTurn) arm()
    },
    end() {
      if (nativeState !== 'working' && nativeState !== 'blocked') finish()
    },
    status(state) {
      if (disposed) return
      nativeState = state
      if (state !== null) stopTimer()
      if (state === 'working') begin()
      else if (state === 'done' || state === 'idle' || state === 'error') finish()
      else if (state === 'blocked') {
        begin()
        stopTimer()
      } else if (inTurn) arm()
    },
    get inTurn() {
      return inTurn
    },
    get native() {
      return nativeState !== null
    },
    dispose() {
      disposed = true
      inTurn = false
      stopTimer()
    },
  }
}
