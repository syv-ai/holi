/**
 * Where the ball is in a scope, as one small glyph with its words for a
 * screen reader: on the person, with an agent of theirs at work, with
 * somebody else. Nowhere draws nothing.
 */
import { Bot, Hand, Hourglass } from 'lucide-react'
import type { ScopeBall } from '../../shared/scopes'

/** The ball in words, for a tooltip or a label. */
export const BALL_WORDS: Readonly<Record<ScopeBall, string>> = {
  me: 'On you',
  agent: 'An agent is working',
  other: 'With somebody else',
  none: 'Nobody’s turn',
}

export function BallMark({ ball }: { ball: ScopeBall }): React.JSX.Element | null {
  const label = BALL_WORDS[ball]
  if (ball === 'me') {
    return <Hand role="img" aria-label={label} className="size-3.5 shrink-0 text-warning" />
  }
  if (ball === 'agent') {
    return <Bot role="img" aria-label={label} className="size-3.5 shrink-0 text-info" />
  }
  if (ball === 'other') {
    return (
      <Hourglass
        role="img"
        aria-label={label}
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    )
  }
  return null
}
