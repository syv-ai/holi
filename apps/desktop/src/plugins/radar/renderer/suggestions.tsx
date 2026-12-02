/**
 * What the curator suggests (docs/features/radar.md, The curator), each with
 * its reason, waiting for the person: close an item something later settled,
 * add a project to the projects file, or start a case for work several items
 * serve. Yes does it; No means it is not
 * suggested again. Nothing here happens without a click, and a closed item
 * stays under Closed this week with its reason, to bring back.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { Archive, Briefcase, FolderPlus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { SectionLabel } from '@/composites/section-label'
import type { RadarPayload } from '../main/radar'
import type { Proposal } from '../shared/signal'
import { radarCap } from './radar-cap'
import { message, projectOrderAtom, radarAtom } from './state'

/** How many suggestions show before Show more, so they never bury the
 *  projects. */
const SHOWN = 3

/** Where the curator stands, in a few words. */
function statusText(curator: RadarPayload['curator']): string {
  switch (curator.state) {
    case 'running':
      return `Tidying up ${curator.count} items…`
    case 'unavailable':
    case 'failed':
      return curator.why
    case 'idle':
      return curator.at === undefined
        ? 'Not tidied up yet'
        : `Tidied up at ${new Date(curator.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
  }
}

/** A project's clues, in one line. */
const clues = (p: Extract<Proposal, { kind: 'project' }>): string =>
  [
    p.repos.length === 0 ? '' : p.repos.join(', '),
    p.mail.length === 0 ? '' : `mail ${p.mail.join(', ')}`,
    p.keywords.length === 0 ? '' : `words ${p.keywords.join(', ')}`,
  ]
    .filter((c) => c !== '')
    .join(' · ')

/** A suggestion in words: what it is, why, and its two answers. */
function lookOf(p: Proposal): {
  icon: React.JSX.Element
  title: string
  description: string
  yes: string
  no: string
} {
  switch (p.kind) {
    case 'close':
      return {
        icon: <Archive aria-hidden />,
        title: `Close: ${p.title}`,
        description: p.reason,
        yes: 'Close it',
        no: 'Keep',
      }
    case 'project':
      return {
        icon: <FolderPlus aria-hidden />,
        title: `New project: ${p.name}`,
        description: [p.reason, clues(p)].filter((t) => t !== '').join(' · '),
        yes: 'Add it',
        no: 'No',
      }
    case 'case':
      return {
        icon: <Briefcase aria-hidden />,
        title: `New case: ${p.title}`,
        description: [
          p.reason,
          `${p.items.length} items${p.steps.length === 0 ? '' : `, done when: ${p.steps.join('; ')}`}`,
        ]
          .filter((t) => t !== '')
          .join(' · '),
        yes: 'Start it',
        no: 'No',
      }
  }
}

function Suggestion({ proposal }: { proposal: Proposal }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const answer = async (yes: boolean) => {
    if (remote === null) return
    try {
      setRadar(
        yes
          ? await radarCap.accept(remote, { key: proposal.key })
          : await radarCap.decline(remote, { key: proposal.key }),
      )
    } catch (e) {
      toast(`Could not do that: ${message(e)}`)
    }
  }
  const look = lookOf(proposal)
  return (
    <Item size="sm" role="listitem">
      <ItemMedia variant="icon">{look.icon}</ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full">
          <span className="truncate">{look.title}</span>
        </ItemTitle>
        <ItemDescription>{look.description}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button size="sm" onClick={() => void answer(true)}>
          {look.yes}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void answer(false)}>
          {look.no}
        </Button>
      </ItemActions>
    </Item>
  )
}

export function Suggestions({ radar }: { radar: RadarPayload }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const setOrder = useSetAtom(projectOrderAtom)
  const running = radar.curator.state === 'running'
  const [all, setAll] = useState(false)
  const tidy = async () => {
    if (remote === null) return
    try {
      setRadar(await radarCap.tidy(remote))
      // The board ranks its columns again now, and once more when this
      // run's answer lands.
      setOrder((o) => (o === null ? null : { ...o, names: [], after: radar.curator.at ?? '' }))
    } catch (e) {
      toast(`Could not start the tidy-up: ${message(e)}`)
    }
  }
  return (
    <section className="flex flex-col gap-1" aria-label="Suggested by Radar">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <SectionLabel>Suggested</SectionLabel>
          <span className="truncate text-xs text-muted-foreground">
            {statusText(radar.curator)}
          </span>
        </div>
        <Button variant="text" size="row" disabled={running} onClick={() => void tidy()}>
          Tidy up now
        </Button>
      </div>
      {radar.proposals.length > 0 && (
        <ItemGroup role="list">
          {(all ? radar.proposals : radar.proposals.slice(0, SHOWN)).map((p) => (
            <Suggestion key={p.key} proposal={p} />
          ))}
        </ItemGroup>
      )}
      {!all && radar.proposals.length > SHOWN && (
        <Button variant="text" size="row" onClick={() => setAll(true)}>
          Show {radar.proposals.length - SHOWN} more suggestions
        </Button>
      )}
    </section>
  )
}
