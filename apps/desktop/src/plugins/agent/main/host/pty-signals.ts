const IDLE_MS = 5_000

const OSC_MAX = 256

export interface TurnSignalsDeps {
  onBegin(): void
  onEnd(): void
  onAttention(): void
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
  dispose(): void
}

const PASTE = /\x1b\[200~[\s\S]*?\x1b\[201~/g

/** @public */
export function submits(data: string): boolean {
  return data.replace(PASTE, '').includes('\r')
}

/** @public */
export function isNotification(body: string): boolean {
  if (body.startsWith('9;')) return !body.startsWith('9;4;')
  return body.startsWith('777;notify')
}

type ScanState = 'text' | 'esc' | 'osc' | 'osc-esc'

/** @public */
export function createNotificationScanner(onNotify: () => void): (data: string) => void {
  let state: ScanState = 'text'
  let body = ''
  const closeOsc = (): void => {
    if (isNotification(body)) onNotify()
    body = ''
    state = 'text'
  }
  return (data) => {
    for (const ch of data) {
      switch (state) {
        case 'text':
          if (ch === '\x1b') state = 'esc'
          else if (ch === '\x07') onNotify()
          break
        case 'esc':
          if (ch === ']') {
            state = 'osc'
            body = ''
          } else state = ch === '\x1b' ? 'esc' : 'text'
          break
        case 'osc':
          if (ch === '\x07') closeOsc()
          else if (ch === '\x1b') state = 'osc-esc'
          else if (body.length < OSC_MAX) body += ch
          break
        case 'osc-esc':
          if (ch === '\\') closeOsc()
          else {
            body = ''
            state = ch === ']' ? 'osc' : 'text'
          }
          break
      }
    }
  }
}

export function createTurnSignals(deps: TurnSignalsDeps): TurnSignals {
  const idleMs = deps.idleMs ?? IDLE_MS
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  let inTurn = false
  let timer: unknown = null
  let disposed = false

  const stopTimer = (): void => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  const arm = (): void => {
    stopTimer()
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
  const scan = createNotificationScanner(() => {
    if (!disposed) deps.onAttention()
  })

  const begin = (): void => {
    if (disposed || inTurn) return
    inTurn = true
    deps.onBegin()
    arm()
  }

  return {
    input(data) {
      if (submits(data)) begin()
    },
    begin,
    output(data) {
      if (disposed) return
      scan(data)
      if (inTurn) arm()
    },
    end: finish,
    get inTurn() {
      return inTurn
    },
    dispose() {
      disposed = true
      inTurn = false
      stopTimer()
    },
  }
}
