"use client"
// ReUI: @reui/event-calendar (`npx shadcn@latest view @reui/event-calendar` shows the published source)

import {
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react"
import {
  useEventCalendarNavigation,
  useEventCalendarSelector,
  useEventCalendarSettings,
  useEventCalendarView,
  useEventCalendarViewConfig,
  useEventCalendarVisible,
} from "@/components/ui/event-calendar/event-calendar"
import { toZoned } from "@/components/ui/event-calendar/event-calendar-lib"
import type { CalendarView } from "@/components/ui/event-calendar/event-calendar-types"
import { addDays, format } from "date-fns"
import { Slot } from "radix-ui"

import { cn } from "@/lib/cn"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  CalendarIcon,
} from "lucide-react"

function useNavButtonProps(): {
  variant: "ghost" | "outline" | "secondary" | "default"
  size: "sm" | "default"
  iconSize: "icon-sm" | "icon"
  className: string | undefined
} {
  const viewConfig = useEventCalendarViewConfig()
  return {
    variant: viewConfig.navButtonVariant,
    size: viewConfig.navButtonSize,
    iconSize: viewConfig.navButtonSize === "sm" ? "icon-sm" : "icon",
    className: viewConfig.classNames?.navButton,
  }
}

function useNavTooltipConfig(): {
  disabled: boolean
  side: "top" | "bottom" | "left" | "right"
  delay: number
  closeDelay: number
  timeout: number
  className: string | undefined
} {
  const viewConfig = useEventCalendarViewConfig()
  const config =
    viewConfig.navTooltips === false ? undefined : viewConfig.navTooltips
  return {
    disabled: viewConfig.navTooltips === false,
    side: config?.side ?? "top",
    delay: config?.delay ?? 600,
    closeDelay: config?.closeDelay ?? 0,
    timeout: config?.timeout ?? 300,
    className: viewConfig.classNames?.navTooltip,
  }
}

type NavButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children"
> & {
  children?: ReactNode
  tooltip?: ReactNode | null
  asChild?: boolean
}

function NavTooltip({
  content,
  children,
}: {
  content: ReactNode | null
  children: React.ReactElement
}) {
  const tooltips = useNavTooltipConfig()
  if (tooltips.disabled || content === null || content === undefined)
    return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={tooltips.side} className={tooltips.className}>
        {content}
      </TooltipContent>
    </Tooltip>
  )
}

function EventCalendarNavToday({
  className,
  asChild = false,
  children,
  tooltip,
  ...props
}: NavButtonProps) {
  const { today, isToday } = useEventCalendarNavigation()
  const settings = useEventCalendarSettings()
  const nav = useNavButtonProps()
  const defaultTooltip = useEventCalendarSelector(() =>
    format(
      toZoned(new Date(), settings.timeZone),
      settings.i18n.formats.dayTitle,
      { locale: settings.locale }
    )
  )
  return (
    <NavTooltip content={tooltip === undefined ? defaultTooltip : tooltip}>
      <Button
        variant={nav.variant}
        size={nav.size}
        data-slot="event-calendar-nav-today"
        data-active={isToday || undefined}
        className={cn(nav.className, className)}
        onClick={today}
        asChild={asChild}
        {...props}
      >
        {children ?? settings.i18n.labels.today}
      </Button>
    </NavTooltip>
  )
}

function EventCalendarNavPrev({
  className,
  asChild = false,
  children,
  tooltip,
  ...props
}: NavButtonProps) {
  const { prev } = useEventCalendarNavigation()
  const settings = useEventCalendarSettings()
  const nav = useNavButtonProps()
  return (
    <NavTooltip
      content={tooltip === undefined ? settings.i18n.labels.previous : tooltip}
    >
      <Button
        variant={nav.variant}
        size={nav.iconSize}
        data-slot="event-calendar-nav-prev"
        aria-label={settings.i18n.labels.previous}
        className={cn(nav.className, className)}
        onClick={prev}
        asChild={asChild}
        {...props}
      >
        {children ?? <ChevronLeftIcon className="size-4" aria-hidden="true" />}
      </Button>
    </NavTooltip>
  )
}

function EventCalendarNavNext({
  className,
  asChild = false,
  children,
  tooltip,
  ...props
}: NavButtonProps) {
  const { next } = useEventCalendarNavigation()
  const settings = useEventCalendarSettings()
  const nav = useNavButtonProps()
  return (
    <NavTooltip
      content={tooltip === undefined ? settings.i18n.labels.next : tooltip}
    >
      <Button
        variant={nav.variant}
        size={nav.iconSize}
        data-slot="event-calendar-nav-next"
        aria-label={settings.i18n.labels.next}
        className={cn(nav.className, className)}
        onClick={next}
        asChild={asChild}
        {...props}
      >
        {children ?? <ChevronRightIcon className="size-4" aria-hidden="true" />}
      </Button>
    </NavTooltip>
  )
}

interface EventCalendarTitleProps extends HTMLAttributes<HTMLDivElement> {
  format?: (ctx: { title: string }) => ReactNode
  asChild?: boolean
}

function EventCalendarTitle({
  className,
  asChild = false,
  format: formatTitle,
  children,
  ...props
}: EventCalendarTitleProps) {
  const { title } = useEventCalendarNavigation()
  const viewConfig = useEventCalendarViewConfig()
  const Comp = asChild ? Slot.Root : "div"
  return (
    <Comp
      data-slot="event-calendar-title"
      aria-live="polite"
      className={cn(
        "min-w-0 truncate text-sm font-semibold",
        viewConfig.classNames?.title,
        className
      )}
      {...props}
    >
      {children ?? formatTitle?.({ title }) ?? title}
    </Comp>
  )
}

interface EventCalendarViewSwitcherProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children"
> {
  children?: ReactNode
  tooltip?: ReactNode | null
  asChild?: boolean
}

function EventCalendarViewSwitcher({
  className,
  asChild = false,
  children,
  tooltip,
  ...props
}: EventCalendarViewSwitcherProps) {
  const { view, dayCount, availableViews, setView } = useEventCalendarView()
  const settings = useEventCalendarSettings()
  const viewConfig = useEventCalendarViewConfig()
  const nav = useNavButtonProps()
  const tooltips = useNavTooltipConfig()
  const labels = settings.i18n.labels
  const visible = useEventCalendarVisible()
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!visible) setOpen(false) }, [visible])
  const [tipOpen, setTipOpen] = useState(false)

  const selectView = (v: CalendarView, opts?: { dayCount?: number }) => {
    setOpen(false)
    setView(v, opts)
  }

  const viewLabel = (v: CalendarView) =>
    v === "days"
      ? settings.i18n.viewNames.days(dayCount)
      : settings.i18n.viewNames[v]

  return (
    <DropdownMenu
      open={visible && open}
      onOpenChange={(next: boolean) => {
        setOpen(next)
        if (next) setTipOpen(false)
      }}
    >
      {


}
      <Tooltip open={tipOpen && !open} onOpenChange={setTipOpen}>
        <DropdownMenuTrigger asChild {...props}>
          {

}
          <TooltipTrigger asChild onFocus={(event) => event.preventDefault()}>
            <Button
              variant={nav.variant}
              size={nav.size}
              data-slot="event-calendar-view-switcher"
              aria-label={labels.selectView}
              className={cn("gap-1", nav.className, className)}
              asChild={asChild}
            >
              {children ?? (
                <>
                  {viewLabel(view)}
                  <ChevronDownIcon
                    className="size-4 opacity-60"
                    aria-hidden="true"
                  />
                </>
              )}
            </Button>
          </TooltipTrigger>
        </DropdownMenuTrigger>
        {tipOpen && !open && tooltip !== null && !tooltips.disabled && (
          <TooltipContent side={tooltips.side} className={tooltips.className}>
            {tooltip ?? labels.selectView}
          </TooltipContent>
        )}
      </Tooltip>
      <DropdownMenuContent
        align="start"
        className={cn("min-w-44", viewConfig.classNames?.viewSwitcherContent)}
      >
        { }
        <DropdownMenuGroup>
          <DropdownMenuLabel
            className={cn(
              "text-muted-foreground font-normal",
              viewConfig.classNames?.viewSwitcherLabel
            )}
          >
            {settings.i18n.labels.selectView}
          </DropdownMenuLabel>
          {availableViews.map((v) =>
            v === "days" ? (
              viewConfig.dayCountPresets.map((count) => (
                <DropdownMenuItem
                  key={`days-${count}`}
                  data-active={
                    (view === "days" && dayCount === count) || undefined
                  }
                  onClick={() => selectView("days", { dayCount: count })}
                >
                  {settings.i18n.viewNames.days(count)}
                  { }
                  {viewConfig.enableShortcuts && (
                    <EventCalendarViewShortcut>
                      {count}
                    </EventCalendarViewShortcut>
                  )}
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem
                key={v}
                data-active={view === v || undefined}
                onClick={() => selectView(v)}
              >
                {viewLabel(v)}
                {viewConfig.enableShortcuts && (
                  <EventCalendarViewShortcut>
                    {labels.viewShortcuts[v]}
                  </EventCalendarViewShortcut>
                )}
              </DropdownMenuItem>
            )
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EventCalendarViewShortcut({ children }: { children: ReactNode }) {
  const viewConfig = useEventCalendarViewConfig()
  return (
    <kbd
      data-slot="event-calendar-view-shortcut"
      className={cn(
        "text-muted-foreground ms-auto inline-flex size-5 shrink-0 items-center justify-center rounded-sm border font-sans text-xs",
        viewConfig.classNames?.viewShortcut
      )}
    >
      {children}
    </kbd>
  )
}

interface EventCalendarDatePickerProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children"
> {
  children?: ReactNode
  mode?: "auto" | "single" | "range"
  tooltip?: ReactNode | null
  asChild?: boolean
}

const RANGE_VIEWS: CalendarView[] = ["week", "days", "agenda"]

function EventCalendarDatePicker({
  className,
  asChild = false,
  children,
  tooltip = null,
  mode,
  ...props
}: EventCalendarDatePickerProps) {
  const { date, goTo, activeRange } = useEventCalendarNavigation()
  const { view } = useEventCalendarView()
  const settings = useEventCalendarSettings()
  const viewConfig = useEventCalendarViewConfig()
  const nav = useNavButtonProps()
  const visible = useEventCalendarVisible()
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!visible) setOpen(false) }, [visible])
  const zoned = toZoned(date, settings.timeZone)

  const configured = mode ?? "auto"
  const resolved =
    configured === "auto"
      ? RANGE_VIEWS.includes(view)
        ? "range"
        : "single"
      : configured

  const pick = (next: Date | undefined) => {
    if (!next) return
    goTo(next)
    setOpen(false)
  }

  return (
    <Popover open={visible && open} onOpenChange={setOpen}>
      <NavTooltip content={tooltip}>
        <PopoverTrigger asChild {...props}>
          <Button
            variant={nav.variant}
            size={nav.iconSize}
            data-slot="event-calendar-date-picker"
            data-mode={resolved}
            aria-label={settings.i18n.labels.goToDate}
            className={cn(nav.className, className)}
            asChild={asChild}
          >
            {children ?? <CalendarIcon className="size-4" aria-hidden="true" />}
          </Button>
        </PopoverTrigger>
      </NavTooltip>
      <PopoverContent
        align="start"
        className={cn("w-auto p-0!", viewConfig.classNames?.datePickerContent)}
      >
        {resolved === "range" ? (
          <Calendar
            mode="range"
            selected={{
              from: toZoned(activeRange.start, settings.timeZone),
              to: toZoned(addDays(activeRange.end, -1), settings.timeZone),
            }}
            defaultMonth={zoned}
            onDayClick={pick}
            locale={settings.locale}
            weekStartsOn={settings.weekStartsOn}
          />
        ) : (
          <Calendar
            mode="single"
            selected={zoned}
            defaultMonth={zoned}
            onSelect={pick}
            locale={settings.locale}
            weekStartsOn={settings.weekStartsOn}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

interface EventCalendarToolbarProps extends HTMLAttributes<HTMLDivElement> {
  asChild?: boolean
}

function EventCalendarToolbar({
  className,
  asChild = false,
  children,
  ...props
}: EventCalendarToolbarProps) {
  const viewConfig = useEventCalendarViewConfig()
  const Comp = asChild ? Slot.Root : "div"
  return (
    <Comp
      data-slot="event-calendar-toolbar"
      className={cn(
        "flex items-center gap-2",
        viewConfig.classNames?.toolbar,
        className
      )}
      {...props}
    >
      {children}
    </Comp>
  )
}

interface EventCalendarNavProps extends HTMLAttributes<HTMLDivElement> {
  showViewSwitcher?: boolean
  asChild?: boolean
}

function EventCalendarNav({
  className,
  asChild = false,
  children,
  showViewSwitcher = true,
  ...props
}: EventCalendarNavProps) {
  const viewConfig = useEventCalendarViewConfig()
  const tooltips = useNavTooltipConfig()
  const Comp = asChild ? Slot.Root : "div"
  return (
    <Comp
      data-slot="event-calendar-nav"
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-1 px-2 py-2",
        viewConfig.stickyNav && "bg-background sticky top-0 z-30",
        viewConfig.classNames?.nav,
        className
      )}
      {...props}
    >
      {children ?? (
        <TooltipProvider
          delayDuration={tooltips.delay}
          skipDelayDuration={tooltips.timeout}
        >
          <EventCalendarNavToday />
          {showViewSwitcher && <EventCalendarViewSwitcher />}
          <div className="flex items-center">
            <EventCalendarNavPrev />
            <EventCalendarNavNext />
          </div>
          {
}
          <EventCalendarTitle className="ms-3" />
          <div className="grow" />
        </TooltipProvider>
      )}
    </Comp>
  )
}

export {
  EventCalendarDatePicker,
  EventCalendarNav,
  EventCalendarNavNext,
  EventCalendarNavPrev,
  EventCalendarNavToday,
  EventCalendarTitle,
  EventCalendarToolbar,
  EventCalendarViewSwitcher,
}
export type {
  EventCalendarNavProps,
  EventCalendarTitleProps,
  EventCalendarToolbarProps,
  EventCalendarViewSwitcherProps,
}
