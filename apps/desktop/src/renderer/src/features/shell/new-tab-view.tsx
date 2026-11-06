import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { AstroidIcon, CalendarDaysIcon, FilePlusIcon } from 'lucide-react'

import { ArcadeTakeControl, HoliArcade } from '@/composites/arcade/holi-arcade'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { BrandMark } from '@/composites/brand-mark'
import { cn } from '@/lib/cn'
import { newAgentSessionAtom } from '@/state/agents-slots'
import { todayAtom } from '@/state/clock'
import { ensureTodaysDailyAtom } from '@/state/daily'
import { arcadeCastAtom, gridArcadeAtom } from '@/state/grid-arcade'
import { runningPluginsAtom } from '@/state/plugins'
import { openTaskCountAtom } from '@/state/tasks'
import { activeRemoteAtom, vaultsAtom } from '@/state/vaults'

import { BOARD_KEY } from '@/state/tab-descriptor'

/** "Friday 23 October", from the clock's `YYYY-MM-DD`. */
const DAY = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})

function dayLabel(today: string): string {
  const [year = 1970, month = 1, day = 1] = today.split('-').map(Number)
  return DAY.format(new Date(year, month - 1, day))
}

/**
 * What the view shows when nothing is open, or in a New tab
 * (docs/features/tabs-panes.md): where you are (the vault, the day and the
 * open tasks, which open the board), the mark, and the three things you
 * would start: a document, today's note, an agent session. Behind it, the
 * Holis' arcade (docs/features/tabs-panes.md, The arcade).
 */
export function NewTabView({
  onOpen,
  onNewDocument,
}: {
  /** Open a vault path or the board, in place of a New tab. */
  onOpen: (id: string) => void
  onNewDocument: () => void
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const vaults = useAtomValue(vaultsAtom)
  const today = useAtomValue(todayAtom)
  const openTasks = useAtomValue(openTaskCountAtom)
  const ensureDaily = useSetAtom(ensureTodaysDailyAtom)
  const newAgentSession = useSetAtom(newAgentSessionAtom)
  const running = useAtomValue(runningPluginsAtom)
  /** A new agent session only where the agent can start one. */
  const hasAgents = running.some((plugin) => plugin.agentsMode?.newSession !== undefined)

  /** A running plugin's backdrop, drawn in place of the arcade. */
  const Backdrop = running.find((plugin) => plugin.backdrop !== undefined)?.backdrop
  const arcadeOn = useAtomValue(gridArcadeAtom) && Backdrop === undefined
  /** How the backdrop's picture reads: on a dark one the words take the dark
   *  theme (its tokens hang off `data-theme`, so a subtree can). */
  const [tone, setTone] = useState<'light' | 'dark'>('light')
  const darkInk = Backdrop !== undefined && tone === 'dark'
  /** Over a backdrop the day and the mark stand on the picture itself,
   *  lifted off it by a soft halo of the page's ground. Not on the column: a
   *  filter there would keep the start cards' glass from seeing the picture
   *  behind it. */
  const halo = Backdrop !== undefined && 'drop-shadow-lg drop-shadow-background/80'
  const cast = useAtomValue(arcadeCastAtom)
  /** While someone plays, the board covers the pane and the content steps
   *  out; Escape or Release brings it back, focus on the take-control pill. */
  const [playing, setPlaying] = useState(false)
  /** The pointer is over the board's free ground, not over the content. */
  const [overBoard, setOverBoard] = useState(false)
  const columnRef = useRef<HTMLDivElement>(null)
  const takeControlRef = useRef<HTMLButtonElement>(null)
  const wasPlaying = useRef(false)

  useEffect(() => {
    if (wasPlaying.current && !playing) takeControlRef.current?.focus()
    wasPlaying.current = playing
  }, [playing])

  /** Over the board when the pointer is on the scroller or the column itself
   *  (the gaps between things), or on the take-control pill's own row. */
  function trackBoard(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.target as Element
    const free =
      target === event.currentTarget ||
      target === columnRef.current ||
      target.closest('[data-arcade-free]') !== null
    if (free !== overBoard) setOverBoard(free)
  }

  const vaultName = vaults.find((vault) => vault.remote === remote)?.name ?? remote

  async function openToday() {
    try {
      const path = await ensureDaily()
      if (path !== null) onOpen(path)
    } catch {
      toast.error('Couldn’t open today’s note. Check that the vault is reachable, then try again.')
    }
  }

  return (
    <div
      data-slot="empty-view"
      data-backdrop={Backdrop !== undefined || undefined}
      className="@container relative isolate flex min-h-0 flex-1 flex-col"
    >
      {/* The Holis' arcade, under everything and melting into the pane:
          content wins, so it takes no pointer until someone takes control,
          and then it covers the pane. Gone below a 48rem pane;
          machine-local, on by default (`gridArcade`). */}
      {/* Or a plugin's backdrop in its place (`RendererPlugin.backdrop`),
          behind the whole window rather than this pane: the chrome and the
          view let it through as the window's glass lets the desktop through
          (`data-backdrop`, index.css), and it takes no pointer. */}
      {Backdrop !== undefined
        ? createPortal(
            <div data-slot="backdrop" className="pointer-events-none fixed inset-0 -z-10">
              <Backdrop onTone={setTone} />
            </div>,
            document.body,
          )
        : null}
      {arcadeOn ? (
        <HoliArcade
          cast={cast}
          playing={playing}
          onRelease={() => setPlaying(false)}
          className="hidden @3xl:block"
        />
      ) : null}
      {/* The content scrolls over a board that stays put, and steps out
          while a game is on. */}
      <div
        data-slot="empty-view-content"
        data-theme={darkInk ? 'dark' : undefined}
        inert={playing}
        aria-hidden={playing || undefined}
        onPointerMove={arcadeOn ? trackBoard : undefined}
        onPointerLeave={() => setOverBoard(false)}
        className={cn(
          // Its own ink, so the dark theme's (`darkInk`) reaches unclassed text too.
          'text-foreground relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto motion-respond',
          playing && 'opacity-0',
        )}
      >
        {/* Centred in the pane; over a backdrop, the day and the mark at its
          top and the start cards at its foot, leaving the picture the middle.
          No entrance, since a New tab opens many times a day and lands at
          once everywhere else. */}
        <div
          ref={columnRef}
          className={cn(
            'mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-8',
            Backdrop === undefined ? 'my-auto' : 'flex-1',
          )}
        >
          <header className={cn('flex flex-col gap-1', halo)}>
            {vaultName ? (
              <p className="text-muted-foreground text-xs font-medium">{vaultName}</p>
            ) : null}
            <h1 className="text-2xl leading-tight font-semibold tracking-tight">
              {dayLabel(today)}
            </h1>
            <p className="text-muted-foreground flex items-center text-sm">
              <span className="text-foreground font-medium tabular-nums">
                {openTasks === 0 ? 'No' : openTasks}
              </span>
              &nbsp;open
              <Button
                type="button"
                variant="link"
                onClick={() => onOpen(BOARD_KEY)}
                className="text-foreground"
              >
                {openTasks === 1 ? 'task' : 'tasks'}
              </Button>
            </p>
          </header>

          {/* The arcade keeps clear of the mark (`data-arcade-keepout`). */}
          <div data-arcade-keepout="" className={cn('w-fit', halo)}>
            <BrandMark size="xl" className="text-foreground" />
          </div>

          <section
            aria-labelledby="start"
            className={cn('flex flex-col gap-2', Backdrop !== undefined && 'mt-auto')}
          >
            {/* Over a backdrop the cards speak for themselves, and so small a
                word is lost on a picture: it stays for screen readers. */}
            <h2
              id="start"
              className={cn(
                'text-muted-foreground text-xs font-medium',
                Backdrop !== undefined && 'sr-only',
              )}
            >
              Start
            </h2>
            <div role="list" className="grid gap-2 @lg:grid-cols-3">
              <StartCard
                icon={<FilePlusIcon />}
                label="New document"
                glass={Backdrop !== undefined}
                onClick={onNewDocument}
              />
              <StartCard
                icon={<CalendarDaysIcon />}
                label="Today’s note"
                glass={Backdrop !== undefined}
                onClick={() => void openToday()}
              />
              {hasAgents ? (
                <StartCard
                  icon={<AstroidIcon />}
                  label="New agent session"
                  glass={Backdrop !== undefined}
                  onClick={() => void newAgentSession()}
                />
              ) : null}
            </div>
          </section>

          {/* MonoCode's take-control pill, in the band under the content
            rather than over it: shown while the pointer is on the board's
            free ground, or on keyboard focus. */}
          {arcadeOn ? (
            <div data-arcade-free="" className="hidden justify-center py-2 @3xl:flex">
              <ArcadeTakeControl
                ref={takeControlRef}
                show={overBoard}
                onClick={() => setPlaying(true)}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function StartCard({
  icon,
  label,
  keys,
  glass = false,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  /** Its shortcut, shown at the card's end. */
  keys?: string
  /** Glass over a backdrop: the picture shines through, blurred. */
  glass?: boolean
  onClick: () => void
}) {
  return (
    // The group is a list; the card's button keeps its own role inside it.
    <div role="listitem">
      <Button
        type="button"
        variant={glass ? 'glass' : 'outline'}
        size="lg"
        onClick={onClick}
        className="w-full justify-start font-normal"
      >
        <span aria-hidden="true" className="text-muted-foreground">
          {icon}
        </span>
        <span className="min-w-0 truncate">{label}</span>
        {keys ? <Kbd className="ms-auto">{keys}</Kbd> : null}
      </Button>
    </div>
  )
}
