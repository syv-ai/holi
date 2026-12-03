/**
 * Mail moving sweeps Radar's mail at once (docs/features/radar.md, Sources):
 * a mail received, or one sent from Holi, the Mail app or a phone, shows on
 * its item within a minute rather than at the next five-minute sweep.
 *
 * Gmail tells a desktop app nothing by itself, so this asks every minute
 * where the mailbox's history stands (`google.mailCursor`, one cheap read)
 * and sweeps mail when it has moved since the last look. It moves on any
 * change, a mail read or archived too; a sweep then reads the cache's delta
 * and finds little, which costs less than missing a reply.
 */

/** How often to look. */
const EVERY_MS = 60_000

export interface MailWatchDeps {
  /** Where the mailbox's history stands; throws while Google is off. */
  cursor(): Promise<string | null>
  /** Sweep Radar's mail. */
  moved(): void
  log(msg: string): void
  everyMs?: number
}

/** Start watching; returns the stop. */
export function watchMail(deps: MailWatchDeps): () => void {
  let last: string | null = null
  let failing = false
  const look = async () => {
    try {
      const now = await deps.cursor()
      if (now !== null && last !== null && now !== last) deps.moved()
      last = now
      failing = false
    } catch (e) {
      // Google off or signed out: the next look that answers starts afresh,
      // and the regular sweep says what is wrong. Said once, not every minute.
      last = null
      if (!failing) deps.log(`Radar: mail watch: ${e instanceof Error ? e.message : String(e)}`)
      failing = true
    }
  }
  void look()
  const timer = setInterval(() => void look(), deps.everyMs ?? EVERY_MS)
  return () => clearInterval(timer)
}
