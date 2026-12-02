/**
 * Where an item came from, as a colour: one hue per source, so a project's
 * column reads at a glance as mostly mail, mostly code or mostly meetings
 * (docs/features/radar.md, Projects in order). The hues are categorical
 * identity, the one job the palette keeps, each with its `dark:` pair
 * (`docs/ui-system.md`, Colour); Dash is the neutral foreground, black on a
 * light window.
 */
import type { LucideIcon } from 'lucide-react'
import type { SourceId } from '../shared/signal'

/** The mark's ground and the glyph drawn on it, per source. */
const SOURCE_COLOR: Readonly<Record<SourceId, string>> = {
  github: 'bg-purple-600 text-background dark:bg-purple-400',
  dash: 'bg-foreground text-background',
  sessions: 'bg-orange-600 text-background dark:bg-orange-400',
  calendar: 'bg-emerald-600 text-background dark:bg-emerald-400',
  mail: 'bg-blue-600 text-background dark:bg-blue-400',
  tasks: 'bg-teal-600 text-background dark:bg-teal-400',
  notes: 'bg-teal-600 text-background dark:bg-teal-400',
  meetings: 'bg-yellow-400 text-foreground dark:bg-yellow-300 dark:text-background',
  discord: 'bg-indigo-500 text-background dark:bg-indigo-400',
  mcp: 'bg-pink-600 text-background dark:bg-pink-400',
  chats: 'bg-cyan-600 text-background dark:bg-cyan-400',
}

/** An item's glyph on its source's colour. */
export function SourceMark({
  source,
  icon: Glyph,
}: {
  source: SourceId
  icon: LucideIcon
}): React.JSX.Element {
  return (
    <span
      className={`flex size-7 shrink-0 items-center justify-center rounded-full ${SOURCE_COLOR[source]}`}
    >
      <Glyph aria-hidden className="size-4" />
    </span>
  )
}

/** The source's colour beside its name, so the source strip is the legend. */
export function SourceDot({ source }: { source: SourceId }): React.JSX.Element {
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${SOURCE_COLOR[source]}`} />
}
