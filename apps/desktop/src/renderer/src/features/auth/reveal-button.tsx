import {
  motion,
  useReducedMotion,
  useSpring,
  useTransform,
  type HTMLMotionProps,
  type MotionStyle,
} from 'motion/react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import type { IconGlyph } from '@/lib/icon-glyph'

const reveal = { stiffness: 420, damping: 30 } as const

const SHUT = 40
const ICON = 16
const INSET = (SHUT - ICON) / 2
const GAP = 8
const TAIL = 16

export type RevealButtonProps = Omit<HTMLMotionProps<'button'>, 'children'> & {
  icon: IconGlyph
  label: ReactNode
  open?: boolean
}

export function RevealButton({
  icon: Glyph,
  label,
  open: held = false,
  className,
  disabled,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  ...props
}: RevealButtonProps) {
  const reduced = useReducedMotion() ?? false
  const text = useRef<HTMLSpanElement>(null)
  const [labelWidth, setLabelWidth] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)

  useLayoutEffect(() => {
    if (text.current) setLabelWidth(text.current.scrollWidth)
  }, [label])

  const span = INSET + ICON + GAP + labelWidth + TAIL
  const open = held || hovered || focused
  const width = useSpring(SHUT, reveal)
  useLayoutEffect(() => {
    const target = open ? span : SHUT
    if (reduced) width.jump(target)
    else width.set(target)
  }, [open, span, reduced, width])

  const say = useTransform(width, [SHUT + (span - SHUT) * 0.55, span], [0, 1], { clamp: true })
  const slide = useTransform(say, [0, 1], ['-6px', '0px'])
  const pillWidth = useTransform(width, (w) => `${w}px`)

  return (
    <motion.button
      type="button"
      disabled={disabled}
      style={{ '--pill-w': pillWidth } as MotionStyle}
      whileTap={reduced || disabled ? undefined : { scale: 0.94 }}
      className={cn(
        'relative inline-flex h-10 w-(--pill-w) shrink-0 items-center overflow-hidden rounded-full bg-secondary text-secondary-foreground outline-none motion-respond hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-70',
        className,
      )}
      onPointerEnter={(e) => {
        setHovered(true)
        onPointerEnter?.(e)
      }}
      onPointerLeave={(e) => {
        setHovered(false)
        onPointerLeave?.(e)
      }}
      onFocus={(e) => {
        setFocused(e.currentTarget.matches(':focus-visible'))
        onFocus?.(e)
      }}
      onBlur={(e) => {
        setFocused(false)
        onBlur?.(e)
      }}
      {...props}
    >
      <span aria-hidden="true" className="absolute start-3 top-1/2 flex -translate-y-1/2">
        <Glyph aria-hidden className="size-4 shrink-0" />
      </span>
      <motion.span
        ref={text}
        className="absolute start-9 top-1/2 translate-x-(--slide) -translate-y-1/2 text-sm font-medium whitespace-nowrap opacity-(--say)"
        style={{ '--say': say, '--slide': slide } as MotionStyle}
      >
        {label}
      </motion.span>
    </motion.button>
  )
}
