/** Tracks execProgram callback work so fixture teardown can drain it before closing its supervisor. */
export function trackCommandWork<T extends unknown[], R>(
  workSet: Set<Promise<void>>,
  invoke: (done: (...args: T) => void) => R,
  done: (...args: T) => void,
): R {
  let settle!: () => void
  const work = new Promise<void>((resolve) => (settle = resolve))
  workSet.add(work)
  const finish = (...args: T) => {
    try {
      done(...args)
    } finally {
      workSet.delete(work)
      settle()
    }
  }
  try {
    return invoke(finish)
  } catch (error) {
    workSet.delete(work)
    settle()
    throw error
  }
}

export async function drainCommandWork(workSet: Set<Promise<void>>) {
  while (workSet.size) await Promise.all([...workSet])
}

/** A macOS ps -Eww row is owned when an isolated environment path occurs in it. */
export function assertNoProfileProcesses(output: string, paths: string[]) {
  const survivors = output
    .split(/\r?\n/)
    .filter((line) => paths.some((path) => line.includes(path)))
  if (survivors.length) throw new Error('Processes still reference the isolated Claude profile')
}
