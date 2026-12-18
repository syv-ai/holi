// ReUI: @reui/event-calendar (`npx shadcn@latest view @reui/event-calendar` shows the published source)
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type Ref,
} from "react"
import {
  EventCalendarViewContext,
  useEventCalendar,
  useEventCalendarDay,
  useEventCalendarSelector,
  useEventCalendarSettings,
  useEventCalendarViewConfig,
  useEventCalendarViewSettings,
  useEventCalendarVisible,
  useEventCalendarWeek,
} from "@/components/ui/event-calendar/event-calendar"
import {
  useEventCalendarGestures,
  wasRecentChipPress,
  wasRecentDrag,
} from "@/components/ui/event-calendar/event-calendar-dnd"
import {
  EVENT_CALENDAR_GHOST,
  EVENT_CALENDAR_SLOT_DRAFT,
  EventCalendarEvent,
} from "@/components/ui/event-calendar/event-calendar-event"
import {
  getDayKey,
  getRangeKey,
  resolveOffDay,
  toZoned,
  zonedStartOfDay,
} from "@/components/ui/event-calendar/event-calendar-lib"
import type {
  EventCalendarDateRange,
  EventCalendarDragState,
  EventCalendarEventId,
  EventCalendarSegment,
} from "@/components/ui/event-calendar/event-calendar-types"
import { addDays, format, getWeek } from "date-fns"
import { Slot } from "radix-ui"

import { cn } from "@/lib/cn"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import { PlusIcon } from "lucide-react"

const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect

let focusedChip: {
  node: HTMLElement
  eventId: EventCalendarEventId
  recurrenceIndex?: number
} | null = null

function restoreChipFocus(
  root: HTMLElement | null,
  segments: EventCalendarSegment[]
) {
  const pending = focusedChip
  if (!root || !pending || pending.node.isConnected) return
  const active = document.activeElement
  if (active && active !== document.body) return
  const index = segments.findIndex(
    (segment) =>
      segment.occurrence.eventId === pending.eventId &&
      segment.occurrence.recurrenceIndex === pending.recurrenceIndex
  )
  if (index < 0) return
  const chip = root.querySelectorAll<HTMLElement>(
    "[data-slot=event-calendar-event]"
  )[index]
  if (!chip) return
  focusedChip = null
  chip.focus()
}

interface EventCalendarMonthViewProps extends HTMLAttributes<HTMLDivElement> {
  maxEventsPerCell?: number | "auto"
  asChild?: boolean
}

function EventCalendarMonthView({
  className,
  asChild = false,
  maxEventsPerCell,
  ...props
}: EventCalendarMonthViewProps) {
  const instance = useEventCalendar()
  const settings = useEventCalendarSettings()
  const viewConfig = useEventCalendarViewConfig()
  const visibleRange = useEventCalendarSelector<
    unknown,
    EventCalendarDateRange
  >((state) => state.visibleRange, {
    isEqual: (a, b) => getRangeKey(a) === getRangeKey(b),
  })
  const anchorDate = useEventCalendarSelector((state) => state.date)

  const { effective } = useEventCalendarViewSettings()
  const weeks = useMemo(() => {
    const days: Date[] = []
    let cursor = zonedStartOfDay(visibleRange.start, settings.timeZone)
    while (cursor < visibleRange.end) {
      days.push(cursor)
      cursor = zonedStartOfDay(
        addDays(toZoned(cursor, settings.timeZone), 1),
        settings.timeZone
      )
    }
    const rows: Date[][] = []
    for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7))
    if (effective.weekends) return rows
    return rows.map((row) =>
      row.filter(
        (day) =>
          !settings.weekendDays.includes(
            toZoned(day, settings.timeZone).getDay()
          )
      )
    )
  }, [
    visibleRange,
    settings.timeZone,
    settings.weekendDays,
    effective.weekends,
  ])

  const headerDays = weeks[0] ?? []
  const title = settings.i18n.functions.formatTitle("month", {
    date: toZoned(anchorDate, settings.timeZone),
    activeRange: instance.api.getActiveRange(),
    visibleRange,
    locale: settings.locale,
  })

  const gridTemplateColumns = `${effective.weekNumbers ? "var(--ec-week-number-w, 2.75rem) " : ""}repeat(${headerDays.length}, minmax(0, 1fr))`
  const cap = maxEventsPerCell ?? viewConfig.maxEventsPerCell
  const contained = viewConfig.scrollMode !== "page"

  const autoFit = cap === "auto" && contained
  const slotProbeRef = useRef<HTMLDivElement | null>(null)
  const contentProbeRef = useRef<HTMLDivElement | null>(null)
  const [autoCap, setAutoCap] = useState<number | null>(null)
  const measureCap = useCallback(() => {
    const content = contentProbeRef.current
    const slot = slotProbeRef.current
    if (!content || !slot) return
    const laneH = slot.getBoundingClientRect().height
    if (laneH <= 0) return
    const cs = getComputedStyle(content)
    const inner = content.clientHeight - (parseFloat(cs.paddingTop) || 0)
    const gap = parseFloat(cs.rowGap) || 0
    setAutoCap(Math.max(1, Math.floor((inner + gap) / laneH)))
  }, [])
  useIsoLayoutEffect(() => {
    if (!autoFit) {
      setAutoCap(null)
      return
    }
    const content = contentProbeRef.current
    if (!content || typeof ResizeObserver === "undefined") return
    measureCap()
    const observer = new ResizeObserver(measureCap)
    observer.observe(content)
    return () => observer.disconnect()
  }, [autoFit, measureCap, weeks.length, anchorDate])
  const resolvedCap = cap === "auto" ? (autoFit ? (autoCap ?? 3) : 3) : cap

  const Comp = asChild ? Slot.Root : "div"

  return (
    <EventCalendarViewContext.Provider value={{ view: "month" }}>
      <Comp
        data-slot="event-calendar-month-view"
        data-view="month"
        role="grid"
        aria-label={title}
        className={cn(
          "flex flex-col border-t",
          contained && "min-h-0 flex-1 overflow-hidden",
          viewConfig.classNames?.monthView,
          className
        )}
        {...props}
      >
        <div
          role="row"
          data-slot="event-calendar-month-header"
          className={cn(
            "@container grid border-b border-(--ec-grid-line)",
            viewConfig.classNames?.monthHeader
          )}
          style={{ gridTemplateColumns }}
        >
          {effective.weekNumbers && (
            <div
              role="columnheader"
              aria-hidden
              className={cn(
                "border-e border-(--ec-grid-line) px-2 py-1.5",
                viewConfig.classNames?.weekNumber
              )}
            />
          )}
          {headerDays.map((day) => (
            <div
              key={day.getTime()}
              role="columnheader"
              className={cn(
                "text-muted-foreground truncate px-2 py-1.5 font-medium",
                viewConfig.classNames?.monthDayHeader
              )}
            >
              {viewConfig.renderDayHeader?.({
                day,
                view: "month",
                isToday:
                  getDayKey(day, settings.timeZone) ===
                  getDayKey(new Date(), settings.timeZone),
              }) ?? (
                <>
                  <span className="@max-[36rem]:hidden">
                    {format(
                      toZoned(day, settings.timeZone),
                      settings.i18n.formats.monthDayHeader,
                      { locale: settings.locale }
                    )}
                  </span>
                  <span className="hidden @max-[36rem]:inline">
                    {format(
                      toZoned(day, settings.timeZone),
                      settings.i18n.formats.monthDayHeaderNarrow,
                      { locale: settings.locale }
                    )}
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
        <div
          data-slot="event-calendar-month-body"
          className={cn(
            "grid",
            contained && "min-h-0 flex-1",
            viewConfig.classNames?.monthBody
          )}
          style={{
            gridTemplateRows: contained
              ? `repeat(${weeks.length}, minmax(0, 1fr))`
              : `repeat(${weeks.length}, minmax(var(--ec-month-row-min-h, 8rem), auto))`,
          }}
        >
          {weeks.map((week, rowIndex) => (
            <EventCalendarMonthWeek
              key={rowIndex}
              week={week}
              gridTemplateColumns={gridTemplateColumns}
              showWeekNumber={effective.weekNumbers}
              cap={resolvedCap}
              autoFit={autoFit}
              contentRef={rowIndex === 0 ? contentProbeRef : undefined}
            />
          ))}
        </div>
        {autoFit && (
          <div
            ref={slotProbeRef}
            aria-hidden
            className="pointer-events-none invisible absolute h-[var(--ec-month-bar-h,1.75rem)] w-0"
          />
        )}
      </Comp>
    </EventCalendarViewContext.Provider>
  )
}

function EventCalendarMonthWeek({
  week,
  gridTemplateColumns,
  showWeekNumber,
  cap,
  autoFit,
  contentRef,
}: {
  week: Date[]
  gridTemplateColumns: string
  showWeekNumber: boolean
  cap: number
  autoFit: boolean
  contentRef?: Ref<HTMLDivElement>
}) {
  const settings = useEventCalendarSettings()
  const viewConfig = useEventCalendarViewConfig()
  const { bars, rowStart } = useEventCalendarWeek(week[0]!)
  const colOffset = showWeekNumber ? 1 : 0
  const dayMs = 86400000
  const rowStartMs = zonedStartOfDay(
    rowStart ?? week[0]!,
    settings.timeZone
  ).getTime()
  const offsets = week.map((d) =>
    Math.round(
      (zonedStartOfDay(d, settings.timeZone).getTime() - rowStartMs) / dayMs
    )
  )
  const gridPos = (colStart: number, colSpan: number) => {
    let start = -1
    let end = -1
    for (let o = colStart; o < colStart + colSpan; o++) {
      const col = offsets.indexOf(o)
      if (col === -1) continue
      if (start === -1) start = col
      end = col
    }
    return start === -1 ? null : { col: start, span: end - start + 1 }
  }
  const visibleBars = bars.filter((b) => (b.lane ?? 0) < cap)
  const covers = (b: EventCalendarSegment, dayOffset: number) =>
    (b.colStart ?? 0) <= dayOffset &&
    dayOffset < (b.colStart ?? 0) + (b.colSpan ?? 1)
  const hiddenBarKeysByCol = week.map(
    (_, col) =>
      new Set(
        bars
          .filter((b) => (b.lane ?? 0) >= cap && covers(b, offsets[col]!))
          .map((b) => b.occurrence.key)
      )
  )

  const dragGhost = useEventCalendarSelector<
    unknown,
    | (Pick<
        EventCalendarDragState,
        | "kind"
        | "valid"
        | "occurrence"
        | "proposedStart"
        | "proposedEnd"
        | "proposedAllDay"
      > & {
        colStart: number
        colSpan: number
        isStart: boolean
        isEnd: boolean
        color?: string
      })
    | null
  >(
    (state) => {
      const drag = state.drag
      if (!drag) return null
      const rowEndMs = rowStartMs + 7 * dayMs
      const startDayMs = zonedStartOfDay(
        drag.proposedStart,
        settings.timeZone
      ).getTime()
      const lastDayMs = zonedStartOfDay(
        new Date(drag.proposedEnd.getTime() - 1),
        settings.timeZone
      ).getTime()
      if (startDayMs >= rowEndMs || lastDayMs < rowStartMs) return null
      const startCol = Math.max(
        0,
        Math.round((startDayMs - rowStartMs) / dayMs)
      )
      const endCol = Math.min(6, Math.round((lastDayMs - rowStartMs) / dayMs))
      if (endCol < startCol) return null
      return {
        kind: drag.kind,
        valid: drag.valid,
        occurrence: drag.occurrence,
        proposedStart: drag.proposedStart,
        proposedEnd: drag.proposedEnd,
        proposedAllDay: drag.proposedAllDay,
        colStart: startCol,
        colSpan: endCol - startCol + 1,
        isStart: startDayMs >= rowStartMs,
        isEnd: lastDayMs < rowEndMs,
        color: drag.occurrence.event.color,
      }
    },
    {
      isEqual: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.colStart === b.colStart &&
          a.colSpan === b.colSpan &&
          a.valid === b.valid &&
          a.kind === b.kind &&
          a.proposedAllDay === b.proposedAllDay &&
          a.proposedStart.getTime() === b.proposedStart.getTime() &&
          a.proposedEnd.getTime() === b.proposedEnd.getTime()),
    }
  )
  const ghostPos = dragGhost
    ? gridPos(dragGhost.colStart, dragGhost.colSpan)
    : null
  const ghostLane = dragGhost
    ? (bars.find((b) => b.occurrence.key === dragGhost.occurrence.key)?.lane ??
      0)
    : 0
  const ghostIsBar =
    !!dragGhost &&
    (dragGhost.kind !== "move" ||
      dragGhost.proposedAllDay ||
      dragGhost.proposedEnd.getTime() - dragGhost.proposedStart.getTime() >
        dayMs)

  return (
    <div
      role="row"
      data-slot="event-calendar-month-row"
      className={cn(
        "relative grid min-h-0 border-b border-(--ec-grid-line) last:border-b-0",
        viewConfig.classNames?.monthRow
      )}
      style={{ gridTemplateColumns }}
    >
      {showWeekNumber && (
        <div
          role="rowheader"
          data-slot="event-calendar-week-number"
          className={cn(
            "text-muted-foreground border-e border-(--ec-grid-line) px-2 pt-1 tabular-nums",
            viewConfig.classNames?.weekNumber
          )}
        >
          {settings.i18n.labels.week(
            getWeek(toZoned(week[0]!, settings.timeZone), {
              locale: settings.locale,
              weekStartsOn: settings.weekStartsOn,
            })
          )}
        </div>
      )}
      {week.map((day, col) => (
        <EventCalendarMonthCell
          key={day.getTime()}
          day={day}
          cap={cap}
          reservedLanes={visibleBars.reduce(
            (max, b) =>
              covers(b, offsets[col]!) ? Math.max(max, (b.lane ?? 0) + 1) : max,
            0
          )}
          hiddenBarKeys={hiddenBarKeysByCol[col]!}
          isLast={col === week.length - 1}
          autoFit={autoFit}
          contentRef={col === 0 ? contentRef : undefined}
        />
      ))}
      {


}
      {(visibleBars.length > 0 || (dragGhost && ghostPos && ghostIsBar)) && (
        <div
          data-slot="event-calendar-month-bar-overlay"
          className={cn(
            "pointer-events-none absolute inset-x-0 top-6 z-10 grid pt-1.5",
            viewConfig.classNames?.monthBarOverlay
          )}
          style={{
            gridTemplateColumns,
            gridAutoRows: "var(--ec-month-bar-h, 1.75rem)",
          }}
        >
          {visibleBars.map((bar) => {
            const pos = gridPos(bar.colStart ?? 0, bar.colSpan ?? 1)
            if (!pos) return null
            return (
              <div
                key={bar.occurrence.key}
                className={cn(
                  "pointer-events-auto min-w-0 px-1",
                  viewConfig.classNames?.monthBar
                )}
                style={{
                  gridColumn: `${colOffset + pos.col + 1} / span ${pos.span}`,
                  gridRow: (bar.lane ?? 0) + 1,
                }}
              >
                { }
                <EventCalendarEvent
                  segment={bar}
                  className="h-[calc(var(--ec-month-bar-h,1.75rem)-0.125rem)]"
                />
              </div>
            )
          })}
          {dragGhost && ghostPos && ghostIsBar && (
            <div
              aria-hidden
              className={cn("min-w-0 px-1", viewConfig.classNames?.monthBar)}
              style={{
                gridColumn: `${colOffset + ghostPos.col + 1} / span ${ghostPos.span}`,
                gridRow: ghostLane + 1,
              }}
            >
              <div
                data-slot="event-calendar-drag-ghost"
                data-kind={dragGhost.kind}
                data-drop-invalid={!dragGhost.valid || undefined}
                className={cn(
                  "h-[calc(var(--ec-month-bar-h,1.75rem)-0.125rem)]",
                  dragGhost.kind === "move"
                    ?
                      cn(
                        EVENT_CALENDAR_GHOST.move,
                        !dragGhost.valid && EVENT_CALENDAR_GHOST.invalid
                      )
                    : cn(
                        EVENT_CALENDAR_GHOST.resize,
                        !dragGhost.valid && EVENT_CALENDAR_GHOST.invalidResize
                      ),
                  viewConfig.classNames?.dragGhost
                )}
                style={
                  {
                    "--ec-event-color":
                      dragGhost.color ?? "var(--color-primary)",
                  } as CSSProperties
                }
              >
                {dragGhost.kind !== "move" && (
                  <EventCalendarEvent
                    preview
                    segment={{
                      occurrence: {
                        ...dragGhost.occurrence,
                        start: dragGhost.proposedStart,
                        end: dragGhost.proposedEnd,
                      },
                      day: week[ghostPos.col] ?? week[0]!,
                      isStart: dragGhost.isStart,
                      isEnd: dragGhost.isEnd,
                      continuesBefore: !dragGhost.isStart,
                      continuesAfter: !dragGhost.isEnd,
                    }}
                    className={cn(
                      "h-full inset-ring-0",
                      !dragGhost.valid && EVENT_CALENDAR_GHOST.invalidContent
                    )}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function EventCalendarMonthCell({
  day,
  cap,
  reservedLanes,
  hiddenBarKeys,
  isLast,
  autoFit,
  contentRef,
}: {
  day: Date
  cap: number
  reservedLanes: number
  hiddenBarKeys: Set<string>
  isLast: boolean
  autoFit: boolean
  contentRef?: Ref<HTMLDivElement>
}) {
  const settings = useEventCalendarSettings()
  const viewConfig = useEventCalendarViewConfig()
  const gestures = useEventCalendarGestures()
  const { segments, isToday, isOutside } = useEventCalendarDay(day)

  const dayStart = zonedStartOfDay(day, settings.timeZone)
  const dayEnd = addDays(toZoned(dayStart, settings.timeZone), 1)
  const { effective } = useEventCalendarViewSettings()
  const isOff = resolveOffDay(
    day,
    settings.timeZone,
    effective.offDays
      ? typeof viewConfig.offDays === "object"
        ? viewConfig.offDays
        : true
      : false,
    settings.weekendDays
  )
  const offClassName =
    (typeof viewConfig.offDays === "object" && viewConfig.offDays.className) ||
    "bg-muted/25"

  const isDropTarget = useEventCalendarSelector<
    unknown,
    "valid" | "invalid" | null
  >((state) => {
    const drag = state.drag
    if (!drag) return null
    const covered = drag.proposedStart < dayEnd && drag.proposedEnd > dayStart
    if (!covered) return null
    return drag.valid ? "valid" : "invalid"
  })
  const isInteracting = useEventCalendarSelector<unknown, boolean>((state) =>
    viewConfig.showDayAddButton
      ? state.drag !== null || state.slotDraft !== null
      : false
  )
  const inDraft = useEventCalendarSelector<
    unknown,
    { isStart: boolean; isEnd: boolean } | null
  >(
    (state) => {
      const draft = state.slotDraft
      if (!draft || !draft.allDay) return null
      if (draft.start >= dayEnd || draft.end <= dayStart) return null
      return {
        isStart: draft.start >= dayStart,
        isEnd: draft.end <= dayEnd,
      }
    },
    {
      isEqual: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.isStart === b.isStart &&
          a.isEnd === b.isEnd),
    }
  )

  const draftRange = useEventCalendarSelector<
    unknown,
    { start: Date; end: Date } | null
  >(
    (state) => {
      const draft = state.slotDraft
      if (!draft || !draft.allDay) return null
      return { start: draft.start, end: draft.end }
    },
    {
      isEqual: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.start.getTime() === b.start.getTime() &&
          a.end.getTime() === b.end.getTime()),
    }
  )
  const inlineDrop = useEventCalendarSelector<
    unknown,
    { min: number; valid: boolean; color?: string } | null
  >(
    (state) => {
      const drag = state.drag
      if (!drag || drag.kind !== "move" || drag.proposedAllDay) return null
      if (drag.proposedEnd.getTime() - drag.proposedStart.getTime() > 86400000)
        return null
      const dropDayMs = zonedStartOfDay(
        drag.proposedStart,
        settings.timeZone
      ).getTime()
      if (dropDayMs !== dayStart.getTime()) return null
      if (
        zonedStartOfDay(drag.occurrence.start, settings.timeZone).getTime() ===
        dayStart.getTime()
      )
        return null
      return {
        min: (drag.proposedStart.getTime() - dropDayMs) / 60000,
        valid: drag.valid,
        color: drag.occurrence.event.color,
      }
    },
    {
      isEqual: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.min === b.min &&
          a.valid === b.valid &&
          a.color === b.color),
    }
  )

  const extraHidden = hiddenBarKeys.size
  const hiddenBarSegs = segments.allDay.filter((s) =>
    hiddenBarKeys.has(s.occurrence.key)
  )
  const m = segments.timed.length
  const timedSlots = Math.max(0, cap - reservedLanes)

  const staticOverflow = extraHidden > 0 || m > timedSlots
  const staticShown =
    autoFit && staticOverflow ? Math.max(0, timedSlots - 1) : timedSlots
  const overflowSegments = [
    ...hiddenBarSegs,
    ...segments.timed.slice(staticShown),
  ]

  let visibleTimed: EventCalendarSegment[]
  let overflowCount: number
  let placeholderIndex: number
  let placeholderAtMore: boolean
  if (!inlineDrop) {
    visibleTimed = segments.timed.slice(0, staticShown)
    overflowCount = overflowSegments.length
    placeholderIndex = -1
    placeholderAtMore = false
  } else {
    const insertRank = segments.timed.filter(
      (s) => (s.startMin ?? 0) <= inlineDrop.min
    ).length
    const dropOverflow = extraHidden > 0 || m + 1 > timedSlots
    const vis = !dropOverflow
      ? m + 1
      : autoFit
        ? Math.max(0, timedSlots - 1)
        : timedSlots
    placeholderAtMore = insertRank >= vis
    visibleTimed = placeholderAtMore
      ? segments.timed.slice(0, vis)
      : segments.timed.slice(0, Math.max(0, vis - 1))
    placeholderIndex = placeholderAtMore ? -1 : insertRank
    overflowCount =
      extraHidden + (m - visibleTimed.length) + (placeholderAtMore ? 1 : 0)
  }

  const rootRef = useRef<HTMLDivElement | null>(null)
  useIsoLayoutEffect(() => {
    restoreChipFocus(rootRef.current, visibleTimed)
  })

  const dropPlaceholder = inlineDrop ? (
    <div
      key="ec-drop-placeholder"
      aria-hidden
      data-slot="event-calendar-drop-placeholder"
      data-drop-invalid={!inlineDrop.valid || undefined}
      className={cn(
        "shrink-0 rounded-sm border-dashed",
        inlineDrop.valid
          ? "border border-(--ec-event-color)/50 bg-(--ec-event-color)/8"
          : "bg-destructive",
        viewConfig.classNames?.dragGhost
      )}
      style={
        {
          "--ec-event-color": inlineDrop.color ?? "var(--color-primary)",
          height: "calc(var(--ec-month-bar-h, 1.75rem) - 0.125rem)",
        } as CSSProperties
      }
    />
  ) : null

  const defaultContent = (
    <>
      <div className="flex h-6 shrink-0 items-center justify-center">
        <span
          data-slot="event-calendar-month-day-number"
          className={cn(
            "flex size-5 items-center justify-center rounded-full",
            isOutside && "text-muted-foreground",
            isToday && "bg-primary text-primary-foreground font-light",
            viewConfig.classNames?.monthDayNumber
          )}
        >
          {format(
            toZoned(day, settings.timeZone),
            settings.i18n.formats.monthCellDay,
            { locale: settings.locale }
          )}
        </span>
      </div>
      <div
        ref={contentRef}
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-0.5 overflow-hidden px-1 pt-1.5",
          viewConfig.classNames?.monthCellContent
        )}
      >
        {reservedLanes > 0 && (
          <div
            aria-hidden
            className="shrink-0"
            style={{
              height: `calc(${reservedLanes} * var(--ec-month-bar-h, 1.75rem) - 0.125rem)`,
            }}
          />
        )}
        {visibleTimed.flatMap((segment, i) => {
          const chip = (
            <EventCalendarEvent
              key={segment.occurrence.key}
              segment={segment}
              onFocus={(e) => {
                focusedChip = {
                  node: e.currentTarget,
                  eventId: segment.occurrence.eventId,
                  recurrenceIndex: segment.occurrence.recurrenceIndex,
                }
              }}
              onBlur={(e) => {
                if (e.currentTarget.isConnected) focusedChip = null
              }}
              className="shrink-0"
            />
          )
          return i === placeholderIndex ? [dropPlaceholder, chip] : [chip]
        })}
        {placeholderIndex >= 0 &&
          placeholderIndex >= visibleTimed.length &&
          dropPlaceholder}
        {overflowCount > 0 && (
          <EventCalendarMoreIndicator
            day={day}
            count={overflowCount}
            segments={overflowSegments}
            dropInto={
              placeholderAtMore && inlineDrop
                ? { color: inlineDrop.color, valid: inlineDrop.valid }
                : undefined
            }
          />
        )}
      </div>
      { }
      <div
        className={cn(
          "flex items-center justify-end gap-1 px-2 pb-1.5",
          viewConfig.classNames?.monthCellFooter
        )}
      >
        {viewConfig.showDayAddButton && !isInteracting && (
          <button
            type="button"
            data-slot="event-calendar-day-add"
            aria-label={settings.i18n.labels.addEvent}
            className={cn(
              "bg-primary text-primary-foreground flex size-5 cursor-pointer items-center justify-center rounded-sm opacity-0 transition-opacity group-hover/ec-cell:opacity-100 focus-visible:opacity-100",
              viewConfig.classNames?.dayAddButton
            )}
            onClick={(e) => {
              e.stopPropagation()
              settings.onSlotClick?.(
                { date: day, allDay: true, view: "month" },
                e
              )
            }}
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </>
  )

  const content =
    viewConfig.renderMonthCell?.({
      day,
      segments,
      isToday,
      isOutside,
      overflowCount,
      defaultContent,
    }) ?? defaultContent

  return (
    <div
      ref={rootRef}
      role="gridcell"
      data-slot="event-calendar-month-cell"
      data-today={isToday || undefined}
      data-outside={isOutside || undefined}
      data-weekend={
        settings.weekendDays.includes(
          toZoned(day, settings.timeZone).getDay()
        ) || undefined
      }
      data-ec-day={dayStart.getTime()}
      data-drop-target={isDropTarget ?? undefined}
      data-off={isOff || undefined}
      data-draft={inDraft ? "" : undefined}
      aria-label={format(
        toZoned(day, settings.timeZone),
        settings.i18n.formats.monthCellAriaLabel,
        { locale: settings.locale }
      )}
      className={cn(
        "group/ec-cell relative flex min-h-0 min-w-0 flex-col overflow-hidden",
        !isLast && "border-e border-(--ec-grid-line)",
        isOutside && !settings.showOutsideDays && "invisible",
        isOff && offClassName,
        isToday &&
          cn(
            "bg-primary/3 border-b-primary/40 relative border-b-2",
            viewConfig.todayClassName
          ),
        viewConfig.dayClassName?.(day),
        inDraft && EVENT_CALENDAR_SLOT_DRAFT.surface,
        viewConfig.classNames?.monthCell
      )}
      onPointerDown={(e) => {
        const target = e.target as HTMLElement
        if (target.closest("[data-slot=event-calendar-event]")) return
        if (target.closest("[data-slot=event-calendar-more]")) return
        gestures.beginCreate(e, day, true)
      }}
      onClick={(e) => {
        if (wasRecentDrag() || wasRecentChipPress()) return
        settings.onSlotClick?.({ date: day, allDay: true, view: "month" }, e)
      }}
    >
      {inDraft && (
        <span
          aria-hidden
          data-slot="event-calendar-slot-draft"
          className={cn(
            "pointer-events-none absolute inset-0 z-10",
            EVENT_CALENDAR_SLOT_DRAFT.segment,
            inDraft.isStart && EVENT_CALENDAR_SLOT_DRAFT.segmentStart,
            inDraft.isEnd && EVENT_CALENDAR_SLOT_DRAFT.segmentEnd,
            viewConfig.classNames?.slotDraft
          )}
        >
          {



}
          {inDraft.isStart && draftRange && (
            <span
              className={cn(
                "absolute inset-x-1 bottom-1",
                EVENT_CALENDAR_SLOT_DRAFT.label
              )}
            >
              {settings.i18n.functions.formatDayRange(
                {
                  start: toZoned(draftRange.start, settings.timeZone),
                  end: toZoned(draftRange.end, settings.timeZone),
                },
                { locale: settings.locale }
              )}
            </span>
          )}
        </span>
      )}
      {content}
    </div>
  )
}

interface EventCalendarMoreIndicatorProps {
  day: Date
  count: number
  segments: EventCalendarSegment[]
  dropInto?: { color?: string; valid: boolean }
}

function EventCalendarMoreIndicator({
  day,
  count,
  segments,
  dropInto,
}: EventCalendarMoreIndicatorProps) {
  const settings = useEventCalendarSettings()
  const viewConfig = useEventCalendarViewConfig()
  const visible = useEventCalendarVisible()
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!visible) setOpen(false) }, [visible])
  const suppressCloseRestore = useRef(false)
  const headerId = useId()

  const isDragging = useEventCalendarSelector<unknown, boolean>(
    (state) => state.drag !== null
  )
  useEffect(() => {
    if (isDragging) setOpen(false)
  }, [isDragging])

  return (
    <Popover open={visible && open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-slot="event-calendar-more"
        data-drop-into={dropInto ? "" : undefined}
        data-drop-invalid={dropInto && !dropInto.valid ? "" : undefined}
        className={cn(
          "text-muted-foreground hover:text-foreground cursor-pointer truncate rounded-sm px-1.5 text-start",
          dropInto &&
            cn(
              "flex shrink-0 items-center border-dashed",
              dropInto.valid
                ? "border text-foreground border-(--ec-event-color)/50 bg-(--ec-event-color)/8"
                : "bg-destructive text-destructive-solid-foreground"
            ),
          viewConfig.classNames?.moreIndicator
        )}
        style={
          dropInto
            ? ({
                "--ec-event-color": dropInto.color ?? "var(--color-primary)",
                height: "calc(var(--ec-month-bar-h, 1.75rem) - 0.125rem)",
              } as CSSProperties)
            : undefined
        }
        onClick={(e: React.MouseEvent) => {
          e.stopPropagation()
          const verdict = settings.onMoreClick?.(
            day,
            segments.map((segment) => segment.occurrence),
            e
          )
          if (verdict === false) {
            e.preventDefault()
            setOpen(false)
          }
        }}
      >
        {viewConfig.renderMoreIndicator?.({ day, count, segments }) ??
          settings.i18n.labels.more(count)}
      </PopoverTrigger>
      <PopoverContent
        data-slot="event-calendar-more-popover"
        onCloseAutoFocus={(event) => {
          if (suppressCloseRestore.current) event.preventDefault()
          suppressCloseRestore.current = false
        }}
        align={viewConfig.morePopoverAlign}
        aria-labelledby={viewConfig.renderMoreContent ? undefined : headerId}
        aria-label={
          viewConfig.renderMoreContent
            ? format(
                toZoned(day, settings.timeZone),
                settings.i18n.formats.moreDayHeader,
                { locale: settings.locale }
              )
            : undefined
        }
        className={cn(
          "w-64 gap-1! p-2! text-xs",
          viewConfig.classNames?.morePopover
        )}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        {viewConfig.renderMoreContent ? (
          viewConfig.renderMoreContent({
            day,
            segments,
            close: (options) => {
              suppressCloseRestore.current = options?.restoreFocus === false
              setOpen(false)
            },
          })
        ) : (
          <EventCalendarMoreDefaultContent
            day={day}
            segments={segments}
            headerId={headerId}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

function EventCalendarMoreDefaultContent({
  day,
  segments,
  headerId,
}: {
  day: Date
  segments: EventCalendarSegment[]
  headerId?: string
}) {
  const settings = useEventCalendarSettings()
  const viewConfig = useEventCalendarViewConfig()
  return (
    <>
      <div
        id={headerId}
        className={cn(
          "text-muted-foreground px-1 py-1 text-xs font-medium",
          viewConfig.classNames?.morePopoverHeader
        )}
      >
        {format(
          toZoned(day, settings.timeZone),
          settings.i18n.formats.moreDayHeader,
          { locale: settings.locale }
        )}
      </div>
      {



}
      {viewConfig.scrollbars === "native" ? (
        <div
          data-ec-native-scroll=""
          className="-me-2 max-h-(--ec-more-max-height,16rem) min-h-0 overflow-y-auto"
        >
          <div className="flex flex-col gap-1 py-1 ps-1 pe-4">
            {segments.map((segment) => (
              <EventCalendarEvent
                key={segment.occurrence.key}
                segment={segment}
                className="py-0.5"
              />
            ))}
          </div>
        </div>
      ) : (
        <ScrollArea className="-me-2 min-h-0 **:data-[slot=scroll-area-viewport]:max-h-(--ec-more-max-height,16rem)">
          <div className="flex flex-col gap-1 py-1 ps-1 pe-4">
            {segments.map((segment) => (
              <EventCalendarEvent
                key={segment.occurrence.key}
                segment={segment}
                className="py-0.5"
              />
            ))}
          </div>
        </ScrollArea>
      )}
    </>
  )
}

export { EventCalendarMonthView, EventCalendarMoreIndicator }
export type { EventCalendarMonthViewProps, EventCalendarMoreIndicatorProps }
