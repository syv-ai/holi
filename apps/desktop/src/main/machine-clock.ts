export interface MachineClock {
  stop(): Promise<void>
}

interface MachineClockOptions {
  everyMs: number
  firstAfterMs?: number
  check: () => Promise<void>
}

export function startMachineClock(options: MachineClockOptions): MachineClock {
  let running = 0
  const waiting: (() => void)[] = []
  const run = (): void => {
    running++
    void (async () => options.check())().finally(() => {
      running--
      if (running === 0) for (const settled of waiting.splice(0)) settled()
    })
  }
  let first: ReturnType<typeof setTimeout> | null = null
  if (options.firstAfterMs === undefined) run()
  else
    first = setTimeout(() => {
      first = null
      run()
    }, options.firstAfterMs)
  let timer: ReturnType<typeof setInterval> | null = setInterval(run, options.everyMs)

  return {
    async stop() {
      if (timer !== null) clearInterval(timer)
      if (first !== null) clearTimeout(first)
      timer = null
      first = null
      if (running > 0) await new Promise<void>((resolve) => waiting.push(resolve))
    },
  }
}
