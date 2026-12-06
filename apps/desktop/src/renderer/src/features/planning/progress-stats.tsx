// ReUI block: @reui/stats-9 (`npx shadcn@latest view @reui/stats-9` shows the published source)
import type { ReactNode } from 'react'
import { Frame, FramePanel } from '@/components/ui/frame'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'

type StatsBucket = {
  id: string
  label: string
  value: number
  /** The bucket's identity colour, as a `bg-*` class for its dot and bar. */
  dotClassName: string
}

export type StatsProps = {
  title: string
  /** Right of the title. */
  action?: ReactNode
  doneLabel: string
  done: number
  total: number
  percent: number
  /** One line under the headline figure: what is left, what is late. */
  meta?: ReactNode
  buckets: StatsBucket[]
  onSelectBucket?: (id: string) => void
}

export function ProgressStats({
  title,
  action,
  doneLabel,
  done,
  total,
  percent,
  meta,
  buckets,
  onSelectBucket,
}: StatsProps) {
  return (
    <Frame className="w-full">
      {/* Content */}
      <FramePanel>
        <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="type-heading">{title}</h3>
            {action ?? (
              <span className="type-caption tabular-nums">
                {done} of {total} {doneLabel.toLowerCase()}
              </span>
            )}
          </div>

          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-3xl font-semibold tracking-tight tabular-nums">{percent}%</span>
              {meta}
            </div>

            {/* One vertical bar per configured status, including empty states. */}
            <div
              role="img"
              aria-label={`${percent}% done`}
              className="flex h-28 w-full items-end gap-2"
            >
              {buckets.map((bucket) => (
                <div
                  key={bucket.id}
                  className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                >
                  <span className="type-caption tabular-nums">{bucket.value}</span>
                  <div
                    aria-hidden="true"
                    className={cn('w-full rounded-t-sm', bucket.dotClassName)}
                    style={
                      {
                        '--bar-height': `${Math.max((bucket.value / Math.max(total, 1)) * 80, 2)}%`,
                      } as React.CSSProperties
                    }
                    className={cn('w-full rounded-t-sm h-(--bar-height)', bucket.dotClassName)}
                  />
                  <span className="type-caption max-w-full truncate">{bucket.label}</span>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {buckets.map((bucket) => (
                <Button
                  key={bucket.id}
                  type="button"
                  variant="text"
                  size="inline"
                  onClick={() => onSelectBucket?.(bucket.id)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-2 rounded-full', bucket.dotClassName)}
                  />
                  {bucket.label}
                  <span className="text-foreground font-medium tabular-nums">{bucket.value}</span>
                </Button>
              ))}
            </div>
          </div>
        </div>
      </FramePanel>
    </Frame>
  )
}
