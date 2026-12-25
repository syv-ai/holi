import { randomBytes } from 'node:crypto'

export interface AnsweredCommand {
  argv: readonly string[]
  stdin: string
}

const ANSWER_LASTS_MS = 2 * 60_000

export function createAnswers(now: () => number = Date.now) {
  const open = new Map<string, AnsweredCommand & { remote: string; until: number }>()
  return {
    accept(remote: string, { argv, stdin }: AnsweredCommand): string {
      for (const [id, { until }] of open) if (until <= now()) open.delete(id)
      const id = randomBytes(16).toString('hex')
      open.set(id, { remote, argv: [...argv], stdin, until: now() + ANSWER_LASTS_MS })
      return id
    },
    take(id: string | null, remote: string, argv: readonly string[], stdin: string | null) {
      const answer = open.get(id ?? '')
      if (answer === undefined) return false
      open.delete(id!)
      return (
        now() < answer.until &&
        answer.remote === remote &&
        JSON.stringify(answer.argv) === JSON.stringify(argv) &&
        (stdin === null || stdin === answer.stdin)
      )
    },
  }
}
