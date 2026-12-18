import type { JobEvent } from '../provider'

export function createJobReply() {
  let text: string | null = null
  let completed = false
  let failed = false
  return {
    accept(event: JobEvent): void {
      if (event.kind === 'turn-started') {
        text = null
        completed = false
      } else if (event.kind === 'assistant-output' && !completed) {
        text =
          event.text.trim() !== '' && Buffer.byteLength(event.text, 'utf8') <= 64 * 1024
            ? event.text
            : null
      } else if (event.kind === 'turn-completed') {
        if (event.output !== undefined) {
          text =
            event.output.trim() !== '' && Buffer.byteLength(event.output, 'utf8') <= 64 * 1024
              ? event.output
              : null
        }
        completed = true
      } else if (event.kind === 'turn-failed' || event.kind === 'error') failed = true
    },
    output(): string | null {
      return completed && !failed ? text : null
    },
  }
}
