/**
 * Main's refusal said in a toast. A refusal of one line reads after what
 * failed, the item below it. One of several lines (the dev preview's: a
 * port somebody else holds, a service that did not start, its last lines)
 * says its first line as the title and the rest below it, kept as lines,
 * and stays longer, since there is more to read. It offers no action:
 * Radar never stops a process, the person does.
 */
import { toast } from 'sonner'
import { message } from './state'

/** How long a refusal with lines to read stays. */
const LINES_TOAST_MS = 15_000

export function refusalToast(failed: string, e: unknown, about: string): void {
  const [first = '', ...rest] = message(e).trimEnd().split('\n')
  if (rest.length === 0) {
    toast(`${failed}: ${first}`, { description: about })
    return
  }
  toast(first, {
    description: <span className="whitespace-pre-wrap break-words">{rest.join('\n')}</span>,
    duration: LINES_TOAST_MS,
  })
}
