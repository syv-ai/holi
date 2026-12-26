import { useEffect, useRef, useState } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from '@/lib/toast'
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

const DAY = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})

function dayLabel(today: string): string {
  const [year = 1970, month = 1, day = 1] = today.split('-').map(Number)
  return DAY.format(new Date(year, month - 1, day))
}

export function NewTabView({
  visible = true,
  onOpen,
  onNewDocument,
}: {
  visible?: boolean
  onOpen: (id: string) => void
  onNewDocument: () => void
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const vaults = useAtomValue(vaultsAtom)
  const today = useAtomValue(todayAtom)
  const openTasks = useAtomValue(openTaskCountAtom)
  const ensureDaily = useSetAtom(ensureTodaysDailyAtom)
  const newAgentSession = useSetAtom(newAgentSessionAtom)
  const hasAgents = useAtomValue(runningPluginsAtom).some(
    (plugin) => plugin.agentsMode?.newSession !== undefined,
  )

  const arcadeOn = useAtomValue(gridArcadeAtom)
  const cast = useAtomValue(arcadeCastAtom)
  const [playing, setPlaying] = useState(false)
  const [overBoard, setOverBoard] = useState(false)
  const columnRef = useRef<HTMLDivElement>(null)
  const takeControlRef = useRef<HTMLButtonElement>(null)
  const wasPlaying = useRef(false)

  useEffect(() => {
    if (!arcadeOn) setPlaying(false)
  }, [arcadeOn])

  useEffect(() => {
    if (wasPlaying.current && !playing && arcadeOn && visible) takeControlRef.current?.focus()
    wasPlaying.current = playing
  }, [arcadeOn, playing, visible])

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
      className="@container relative isolate flex min-h-0 flex-1 flex-col"
    >
      {}
      {arcadeOn ? (
        <HoliArcade
          cast={cast}
          playing={playing}
          displayed={visible}
          onRelease={() => setPlaying(false)}
          className="hidden @3xl:block"
        />
      ) : null}
      {}
      <div
        data-slot="empty-view-content"
        inert={playing}
        aria-hidden={playing || undefined}
        onPointerMove={arcadeOn ? trackBoard : undefined}
        onPointerLeave={() => setOverBoard(false)}
        className={cn(
          'relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto motion-respond',
          playing && 'opacity-0',
        )}
      >
        {}
        <div
          ref={columnRef}
          className="mx-auto my-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-8"
        >
          <header className="flex flex-col gap-1">
            {vaultName ? <p className="type-eyebrow">{vaultName}</p> : null}
            <h1 className="text-2xl leading-tight font-semibold tracking-tight">
              {dayLabel(today)}
            </h1>
            {}
            <p className="type-label">
              <span className="text-foreground font-medium tabular-nums">
                {openTasks === 0 ? 'No' : openTasks}
              </span>{' '}
              open{' '}
              <Button
                type="button"
                variant="link"
                size="inline"
                onClick={() => onOpen(BOARD_KEY)}
                className="text-foreground"
              >
                {openTasks === 1 ? 'task' : 'tasks'}
              </Button>
            </p>
          </header>

          {}
          <div data-arcade-keepout="" className="w-fit">
            <BrandMark size="xl" className="text-brand" />
          </div>

          <section aria-labelledby="start" className="flex flex-col gap-2">
            <h2 id="start" className="type-eyebrow">
              Start
            </h2>
            <div role="list" className="grid gap-2 @lg:grid-cols-3">
              <StartCard icon={<FilePlusIcon />} label="New document" onClick={onNewDocument} />
              <StartCard
                icon={<CalendarDaysIcon />}
                label="Today’s note"
                onClick={() => void openToday()}
              />
              {hasAgents ? (
                <StartCard
                  icon={<AstroidIcon />}
                  label="New agent session"
                  onClick={() => void newAgentSession()}
                />
              ) : null}
            </div>
          </section>

          {}
          {arcadeOn ? (
            <div data-arcade-free="" className="hidden justify-center py-2 @3xl:flex">
              <ArcadeTakeControl
                ref={takeControlRef}
                show={overBoard}
                taking={playing}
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
  onClick,
}: {
  icon: React.ReactNode
  label: string
  keys?: string
  onClick: () => void
}) {
  return (
    <div role="listitem">
      <Button
        type="button"
        variant="outline"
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
