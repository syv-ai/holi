export interface MachineClock {
  stop(): Promise<void>
}

export interface MachineClockOptions {
  everyMs: number
  firstAfterMs?: number
  check: () => Promise<void>
}

export function startMachineClock(options: MachineClockOptions): MachineClock {
  const running = new Set<Promise<void>>()
  const run = (): void => {
    const pending = options.check().finally(() => running.delete(pending))
    running.add(pending)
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
      while (running.size > 0) await Promise.allSettled([...running])
    },
  }
}
