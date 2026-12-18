// ReUI: @reui/code-block (`npx shadcn@latest view @reui/code-block` shows the published source)
import {
  Children,
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import type {
  ComponentProps,
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
} from "react"
import {
  highlightCode,
  markdownCodeProps,
  markdownFences,
  plainLinesWithState,
  resolveCodeBlockLanguage,
  stripNotationComments,
} from "@/components/ui/code-block/code-block-highlight"
import type {
  CodeBlockDiffSpec,
  CodeBlockLevelSpec,
  CodeBlockLine,
  CodeBlockLineActionsRender,
  CodeBlockLineSpec,
  CodeBlockThemes,
  CodeBlockToken,
  CodeBlockTransformer,
  CodeBlockWordSpec,
} from "@/components/ui/code-block/code-block-highlight"

import { cn } from "@/lib/cn"
import { Button } from "@/components/ui/button"


type CodeBlockConfigValue = {
  language?: string
  resolvedLanguage?: string
  showLineNumbers: boolean
  wrap: boolean
  setWrap: (wrap: boolean) => void
  wrapControlled: boolean
  expanded: boolean
  setExpanded: (expanded: boolean) => void
  collapsible: boolean
  streaming: boolean
  contentId: string
}

type CodeBlockDocumentValue = {
  code: string
  lines: CodeBlockLine[]
  selected: Set<number>
  selectable: boolean
  toggleLine: (line: number, extend: boolean) => void
  clearSelection: () => void
  foldable: boolean
  foldRegions: CodeBlockFoldRegion[]
  folded: Set<number>
  toggleFold: (start: number) => void
  setFolded: (folded: number[]) => void
}

const CodeBlockConfigContext = createContext<CodeBlockConfigValue | null>(null)
const CodeBlockDocumentContext = createContext<CodeBlockDocumentValue | null>(
  null
)

const CodeBlockHeaderContext = createContext(false)

const CodeBlockSurfacePropsContext =
  createContext<CodeBlockSurfaceProps | null>(null)

export type CodeBlockLineActionsSide = "end" | "gutter"

const CodeBlockActionsContext = createContext<{
  register: (
    owner: object,
    render: CodeBlockLineActionsRender | null,
    side?: CodeBlockLineActionsSide
  ) => void
} | null>(null)

const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect

function useInternalConfig(part: string): CodeBlockConfigValue {
  const context = useContext(CodeBlockConfigContext)
  if (!context) {
    throw new Error(`${part} must be used within a CodeBlock`)
  }
  return context
}

function useCodeBlockConfig(
  part: string
): CodeBlockConfigValue & { code: string } {
  const context = useContext(CodeBlockConfigContext)
  const document = useContext(CodeBlockDocumentContext)
  if (!context || !document) {
    throw new Error(`${part} must be used within a CodeBlock`)
  }
  return useMemo(
    () => ({ ...context, code: document.code }),
    [context, document.code]
  )
}


const ROOT_GHOST_CLASS = "[--code-block-bg:transparent]"

const ROOT_RADIUS_CLASS =
  "[--code-block-radius:var(--radius-lg)]"

const ROOT_TOKEN_CLASS = [
  "[--code-block-padding:--spacing(3)]",
  "[--code-block-gutter-width:--spacing(9)]",
  "[--code-block-gutter-gap:--spacing(2.5)]",
  "[--code-block-fold-width:--spacing(4.5)]",
  "[--code-block-number-pad:var(--code-block-gutter-gap)]",
  "data-[gutter-channel]:[--code-block-number-pad:calc(var(--code-block-gutter-gap)+var(--code-block-fold-width))]",
  "data-[has-diff]:[--code-block-gutter-gap:--spacing(4)]",
  "[--code-block-line-height:1.5rem]",
  "[--code-block-font-size:0.8125rem]",
  "[--code-block-copy-inset:--spacing(2)]",
  "[--code-block-header-height:--spacing(9)]",
  "[--code-block-copy-top:var(--code-block-copy-inset)]",
  "data-[has-header]:[--code-block-copy-top:calc(var(--code-block-header-height)+1px+var(--code-block-copy-inset))]",
  "[--code-block-expand-clearance:--spacing(9)]",
  "[--code-block-bg:var(--card)]",
  "[--code-block-highlight-bg:color-mix(in_oklch,var(--primary)_6%,transparent)]",
  "dark:[--code-block-highlight-bg:color-mix(in_oklch,var(--primary)_12%,transparent)]",
  "[--code-block-highlight-bar:color-mix(in_oklch,var(--primary)_60%,transparent)]",
  "[--code-block-diff-add-bg:color-mix(in_oklch,var(--success)_8%,transparent)]",
  "dark:[--code-block-diff-add-bg:color-mix(in_oklch,var(--success)_12%,transparent)]",
  "[--code-block-diff-remove-bg:color-mix(in_oklch,var(--destructive)_8%,transparent)]",
  "dark:[--code-block-diff-remove-bg:color-mix(in_oklch,var(--destructive)_12%,transparent)]",
  "[--code-block-error-bg:color-mix(in_oklch,var(--destructive)_8%,transparent)]",
  "dark:[--code-block-error-bg:color-mix(in_oklch,var(--destructive)_12%,transparent)]",
  "[--code-block-warning-bg:color-mix(in_oklch,var(--warning)_10%,transparent)]",
  "dark:[--code-block-warning-bg:color-mix(in_oklch,var(--warning)_14%,transparent)]",
  "[--code-block-info-bg:color-mix(in_oklch,var(--info)_8%,transparent)]",
  "dark:[--code-block-info-bg:color-mix(in_oklch,var(--info)_12%,transparent)]",
  "[--code-block-caret-color:var(--primary)]",
].join(" ")

const ROOT_BASE_CLASS =
  "group/code-block relative flex min-w-0 flex-col rounded-(--code-block-radius) text-left"

const ROOT_SURFACE_CLASS =
  "border border-border bg-card text-card-foreground bg-clip-padding"

const TOKEN_COLOR_CLASS =
  "[&_[data-slot=code-block-token]]:text-[color:var(--cb-c,currentColor)] dark:[&_[data-slot=code-block-token]]:text-[color:var(--cb-cd,currentColor)]"

const LINE_NUMBER_CLASS = [
  "[[data-code-line-numbers]_&]:before:pointer-events-none",
  "[[data-code-line-numbers]_&]:before:sticky",
  "[[data-code-line-numbers]_&]:before:left-0",
  "[[data-code-line-numbers]_&]:before:z-10",
  "[[data-code-line-numbers]_&]:before:-ml-(--code-block-gutter-width)",
  "[[data-code-line-numbers]_&]:before:inline-block",
  "[[data-code-line-numbers]_&]:before:w-(--code-block-gutter-width)",
  "[[data-code-line-numbers]_&]:before:pl-(--code-block-padding)",
  "[[data-code-line-numbers]_&]:before:pr-(--code-block-number-pad)",
  "[[data-code-line-numbers]_&]:before:bg-(--code-block-bg)",
  "[[data-code-line-numbers]_&]:before:text-right",
  "[[data-code-line-numbers]_&]:before:tabular-nums",
  "[[data-code-line-numbers]_&]:before:text-muted-foreground/50",
  "[[data-code-line-numbers]_&]:before:select-none",
  "[[data-code-line-numbers]_&]:before:[counter-increment:cb-line]",
  "[[data-code-line-numbers]_&]:before:content-[counter(cb-line)]",
  "[[data-code-line-numbers]_&[data-gutter]]:before:content-[attr(data-gutter)]",
  "[[data-code-line-numbers]_&[data-gutter]]:before:whitespace-pre",
].join(" ")

const LINE_DIFF_CLASS = [
  "data-[diff]:after:absolute",
  "data-[diff]:after:z-20",
  "data-[diff]:after:left-0",
  "data-[diff]:after:w-(--code-block-padding)",
  "data-[diff]:after:text-center",
  "[[data-code-line-numbers]_&]:data-[diff]:after:-left-(--code-block-gutter-gap)",
  "[[data-code-line-numbers]_&]:data-[diff]:after:w-(--code-block-gutter-gap)",
  "data-[diff]:after:select-none",
  "data-[diff=add]:after:text-success",
  "data-[diff=remove]:after:text-destructive",
  "data-[diff=add]:after:content-['+']",
  "data-[diff=remove]:after:content-['-']",
].join(" ")

const LINE_STATE_CLASS = [
  "data-[highlighted]:bg-(--code-block-highlight-bg)",
  "data-[highlighted]:shadow-[inset_2px_0_0_0_var(--code-block-highlight-bar)]",
  "data-[diff=add]:bg-(--code-block-diff-add-bg)",
  "data-[diff=remove]:bg-(--code-block-diff-remove-bg)",
  "data-[level=error]:bg-(--code-block-error-bg)",
  "data-[level=warning]:bg-(--code-block-warning-bg)",
  "data-[level=info]:bg-(--code-block-info-bg)",
  "data-[selected]:bg-accent",
  "[[data-selectable]_&]:data-[active]:bg-muted/40",
].join(" ")

const LINE_MOTION_CLASS =
  "[[data-streaming]_&]:animate-in [[data-streaming]_&]:fade-in-0 [[data-streaming]_&]:slide-in-from-bottom-1 [[data-streaming]_&]:duration-150 [[data-streaming]_&]:ease-out motion-reduce:animate-none"

const TOKEN_MOTION_CLASS = ""

const LINE_FOCUS_CLASS =
  "data-[blurred]:opacity-40 data-[blurred]:blur-[1.5px] data-[blurred]:transition-[opacity,filter] group-hover/code-block:data-[blurred]:opacity-100 group-hover/code-block:data-[blurred]:blur-none"

const LINE_BASE_CLASS = cn(
  "relative block min-h-(--code-block-line-height) w-full px-(--code-block-padding) leading-(--code-block-line-height)",
  "[[data-code-line-numbers]_&]:pl-0"
)


export type CodeBlockFoldRegion = {
  start: number
  end: number
}

const INDENT_RE = /^[ \t]*/

function computeFoldRegions(lines: CodeBlockLine[]): CodeBlockFoldRegion[] {
  const indent = (text: string) =>
    (INDENT_RE.exec(text)?.[0] ?? "").replace(/\t/g, "  ").length
  const blank = (text: string) => text.trim().length === 0

  const regions: CodeBlockFoldRegion[] = []
  const stack: { start: number; indent: number; last: number }[] = []
  let previous: { number: number; indent: number } | null = null

  for (const line of lines) {
    if (blank(line.text)) continue
    const own = indent(line.text)

    while (stack.length && own <= stack[stack.length - 1]!.indent) {
      const open = stack.pop()!
      if (open.last > open.start) {
        regions.push({ start: open.start, end: open.last })
      }
    }
    for (const open of stack) open.last = line.number

    if (previous && own > previous.indent) {
      stack.push({
        start: previous.number,
        indent: previous.indent,
        last: line.number,
      })
    }
    previous = { number: line.number, indent: own }
  }

  while (stack.length) {
    const open = stack.pop()!
    if (open.last > open.start)
      regions.push({ start: open.start, end: open.last })
  }

  return regions.sort((a, b) => a.start - b.start)
}

const EMPTY_FOLD_REGIONS: CodeBlockFoldRegion[] = []


type TokenStyle = CSSProperties & Record<"--cb-c" | "--cb-cd", string>

function tokenStyle(token: CodeBlockToken): CSSProperties | undefined {
  if (!token.color && !token.colorDark && !token.fontStyle) return undefined

  const style: Partial<TokenStyle> = {}
  if (token.color) style["--cb-c"] = token.color
  if (token.colorDark) style["--cb-cd"] = token.colorDark
  if (token.fontStyle === "italic") style.fontStyle = "italic"
  if (token.fontStyle === "bold") style.fontWeight = 700
  if (token.fontStyle === "underline") style.textDecoration = "underline"
  return style as CSSProperties
}

function CodeBlockTokens({ tokens }: { tokens: CodeBlockToken[] }) {
  return (
    <>
      {tokens.map((token, index) => {
        const style = tokenStyle(token)

        if (!style && !token.word) {
          return <span key={index}>{token.content}</span>
        }

        return (
          <span
            key={index}
            data-slot="code-block-token"
            data-word={token.word || undefined}
            className={cn(
              token.word &&
                "bg-primary/10 ring-primary/20 rounded-sm px-0.5 py-px ring-1 ring-inset"
            )}
            style={style}
          >
            {token.content}
          </span>
        )
      })}
    </>
  )
}


type CodeBlockLineRowProps = {
  line: CodeBlockLine
  selectable: boolean
  selected: boolean
  focusMode: boolean
  active: boolean
  caret: boolean
  actions?: CodeBlockLineActionsRender | null
  actionsSide?: CodeBlockLineActionsSide
  domIdBase?: string
  startLine?: number
  onSelect?: (line: number, extend: boolean) => void
  foldable?: boolean
  foldRegion?: CodeBlockFoldRegion
  folded?: boolean
  onToggleFold?: (start: number) => void
}

const CodeBlockLineRow = memo(function CodeBlockLineRow({
  line,
  selectable,
  selected,
  focusMode,
  active,
  caret,
  actions,
  actionsSide = "end",
  domIdBase,
  startLine = 1,
  onSelect,
  foldRegion,
  folded,
  onToggleFold,
}: CodeBlockLineRowProps) {
  const state = line.state
  const blurred = focusMode && !state?.focused
  const lineDomId = domIdBase ? `${domIdBase}-L${line.number}` : undefined
  const hiddenCount = foldRegion ? foldRegion.end - foldRegion.start : 0
  const inGutter = actionsSide === "gutter" && !foldRegion

  return (
    <span
      data-slot="code-block-line"
      data-code-line={line.number}
      data-gutter={line.gutter}
      id={lineDomId}
      data-active={active || undefined}
      data-highlighted={state?.highlighted || undefined}
      data-diff={state?.diff}
      data-focused={state?.focused || undefined}
      data-blurred={blurred || undefined}
      data-level={state?.level}
      data-selected={selected || undefined}
      role={selectable ? "option" : undefined}
      aria-selected={selectable ? selected : undefined}
      tabIndex={selectable ? -1 : undefined}
      onMouseDown={
        selectable
          ? (event) => {
              if (event.shiftKey) event.preventDefault()
            }
          : undefined
      }
      onClick={
        selectable && onSelect
          ? (event) => onSelect(line.number, event.shiftKey)
          : undefined
      }
      className={cn(
        LINE_BASE_CLASS,
        LINE_NUMBER_CLASS,
        LINE_STATE_CLASS,
        LINE_DIFF_CLASS,
        LINE_FOCUS_CLASS,
        LINE_MOTION_CLASS,
        selectable && "cursor-pointer"
      )}
      style={{ counterReset: `cb-line ${line.number - 1}` }}
    >
      {foldRegion && onToggleFold ? (
        <button
          type="button"
          tabIndex={selectable ? -1 : undefined}
          data-slot="code-block-fold-toggle"
          data-state={folded ? "folded" : "unfolded"}
          aria-expanded={!folded}
          aria-label={
            folded
              ? `Unfold lines ${foldRegion.start + startLine - 1} to ${foldRegion.end + startLine - 1}`
              : `Fold lines ${foldRegion.start + startLine - 1} to ${foldRegion.end + startLine - 1}`
          }
          onClick={(event) => {
            event.stopPropagation()
            onToggleFold(foldRegion.start)
          }}
          className={cn(
            "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring/50 sticky z-20 inline-flex size-(--code-block-fold-width) shrink-0 translate-y-[calc((var(--code-block-line-height)-var(--code-block-fold-width))/2)] cursor-pointer items-center justify-center rounded-[4px] align-top outline-none focus-visible:ring-2",
            "-ml-[calc(var(--code-block-fold-width)+0.25rem)]",
            "mr-[0.25rem]",
            "left-[calc(var(--code-block-gutter-width)-var(--code-block-fold-width)-0.25rem)]",
            folded && "text-muted-foreground/60"
          )}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-3"
          >
            <path d={folded ? "m9 18 6-6-6-6" : "m6 9 6 6 6-6"} />
          </svg>
        </button>
      ) : null}
      {actions && active ? (
        <span
          data-slot="code-block-line-actions"
          data-side={inGutter ? "gutter" : "end"}
          contentEditable={false}
          onClick={(event) => event.stopPropagation()}
          className={cn(
            "text-foreground z-20 items-center gap-1 font-sans whitespace-normal select-none",
            !inGutter &&
              "absolute end-2 top-0 flex h-(--code-block-line-height)",
            inGutter &&
              "absolute top-1/2 left-0 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center"
          )}
        >
          {actions({ line: line.number, text: line.text, state })}
        </span>
      ) : null}
      <span data-slot="code-block-line-content">
        {


}
        {line.tokens.length === 0 ? <br /> : null}
        <CodeBlockTokens tokens={line.tokens} />
        {folded && hiddenCount > 0 ? (
          <button
            type="button"
            tabIndex={selectable ? -1 : undefined}
            data-slot="code-block-fold-marker"
            aria-label={`Unfold ${hiddenCount} hidden lines`}
            onClick={(event) => {
              event.stopPropagation()
              onToggleFold?.(line.number)
            }}
            className="bg-muted/80 text-muted-foreground hover:bg-muted ml-2 inline-flex h-(--code-block-fold-width) translate-y-[calc((var(--code-block-line-height)-var(--code-block-fold-width))/2)] cursor-pointer items-center rounded-sm px-1.5 align-top text-[0.8em] leading-none select-none"
          >
            {`... ${hiddenCount} lines`}
          </button>
        ) : null}
        {caret ? (
          <span
            data-slot="code-block-caret"
            aria-hidden="true"
            className="ml-0.5 inline-block h-[0.12em] w-[0.55em] translate-y-[0.02em] animate-pulse rounded-[1px] bg-(--code-block-caret-color) motion-reduce:animate-none"
          />
        ) : null}
      </span>
    </span>
  )
})


export type CodeBlockProps = {
  code?: string
  language?: string
  lines?: CodeBlockLine[]
  themes?: CodeBlockThemes
  highlight?: boolean
  showLineNumbers?: boolean
  startLine?: number
  wrap?: boolean
  defaultWrap?: boolean
  onWrapChange?: (wrap: boolean) => void
  maxLines?: number
  variant?: "default" | "ghost"
  label?: string
  highlightedLines?: CodeBlockLineSpec
  highlightedWords?: CodeBlockWordSpec[]
  focusedLines?: CodeBlockLineSpec
  diff?: CodeBlockDiffSpec
  lineLevels?: CodeBlockLevelSpec
  transformers?: CodeBlockTransformer[]
  streaming?: boolean
  selectable?: boolean
  selectedLines?: number[]
  defaultSelectedLines?: number[]
  onSelectedLinesChange?: (lines: number[]) => void
  completeAnnouncement?: string
  expanded?: boolean
  defaultExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
  foldable?: boolean
  foldRegions?: CodeBlockFoldRegion[]
  folded?: number[]
  defaultFolded?: number[]
  onFoldedChange?: (folded: number[]) => void
  children?: ReactNode
} & Omit<ComponentProps<"div">, "children" | "onSelect">

function CodeBlock({
  code,
  language,
  lines: linesProp,
  themes,
  highlight = true,
  showLineNumbers = false,
  startLine = 1,
  wrap: wrapProp,
  defaultWrap = false,
  onWrapChange,
  maxLines,
  variant = "default",
  label,
  highlightedLines,
  highlightedWords,
  focusedLines,
  diff,
  lineLevels,
  transformers,
  streaming = false,
  selectable = false,
  selectedLines,
  defaultSelectedLines,
  onSelectedLinesChange,
  completeAnnouncement,
  expanded: expandedProp,
  defaultExpanded = false,
  onExpandedChange,
  foldable = false,
  foldRegions: foldRegionsProp,
  folded,
  defaultFolded,
  onFoldedChange,
  className,
  children,
  ...props
}: CodeBlockProps) {
  const contentId = useId()
  const source = code ?? ""
  const resolvedLanguage = resolveCodeBlockLanguage(language)

  const deferredSource = useDeferredValue(source)

  const plainLines = useMemo(
    () =>
      plainLinesWithState(deferredSource, startLine, {
        highlightedLines,
        highlightedWords,
        focusedLines,
        diff,
        lineLevels,
      }),
    [
      deferredSource,
      startLine,
      highlightedLines,
      highlightedWords,
      focusedLines,
      diff,
      lineLevels,
    ]
  )

  const [highlighted, setHighlighted] = useState<{
    source: string
    spec: string
    lines: CodeBlockLine[]
  } | null>(null)

  const shouldHighlight =
    !linesProp && highlight && Boolean(resolvedLanguage) && source.length > 0

  const specKey = JSON.stringify([
    themes ?? null,
    startLine,
    highlightedLines ?? null,
    highlightedWords ?? null,
    focusedLines ?? null,
    diff ?? null,
    lineLevels ?? null,
  ])

  const transformersWarnedRef = useRef(false)
  const previousTransformersRef = useRef(transformers)
  useEffect(() => {
    if (
      process.env.NODE_ENV !== "production" &&
      streaming &&
      previousTransformersRef.current !== transformers &&
      !transformersWarnedRef.current
    ) {
      transformersWarnedRef.current = true
      console.warn(
        "[code-block] `transformers` changed identity during a stream, which " +
          "re-tokenizes the whole document per chunk. Hoist the array to " +
          "module scope or memoize it."
      )
    }
    previousTransformersRef.current = transformers
  }, [transformers, streaming])

  useEffect(() => {
    if (!shouldHighlight) {
      setHighlighted(null)
      return
    }

    const [
      specThemes,
      specStartLine,
      specHighlightedLines,
      specHighlightedWords,
      specFocusedLines,
      specDiff,
      specLineLevels,
    ] = JSON.parse(specKey) as [
      CodeBlockThemes | null,
      number,
      CodeBlockLineSpec | null,
      CodeBlockWordSpec[] | null,
      CodeBlockLineSpec | null,
      CodeBlockDiffSpec | null,
      CodeBlockLevelSpec | null,
    ]

    let active = true
    void highlightCode(deferredSource, {
      language,
      instanceKey: contentId,
      themes: specThemes ?? undefined,
      transformers,
      startLine: specStartLine,
      highlightedLines: specHighlightedLines ?? undefined,
      highlightedWords: specHighlightedWords ?? undefined,
      focusedLines: specFocusedLines ?? undefined,
      diff: specDiff ?? undefined,
      lineLevels: specLineLevels ?? undefined,
    }).then((next) => {
      if (active) {
        setHighlighted({ source: deferredSource, spec: specKey, lines: next })
      }
    })

    return () => {
      active = false
    }
  }, [shouldHighlight, deferredSource, language, transformers, specKey])

  const lines = useMemo(() => {
    if (linesProp) return linesProp
    if (!shouldHighlight || !highlighted) return plainLines
    if (
      highlighted.spec !== specKey ||
      !deferredSource.startsWith(highlighted.source)
    ) {
      return plainLines
    }
    if (highlighted.lines.length >= plainLines.length) return highlighted.lines
    return [...highlighted.lines, ...plainLines.slice(highlighted.lines.length)]
  }, [
    linesProp,
    shouldHighlight,
    highlighted,
    plainLines,
    deferredSource,
    specKey,
  ])

  const focusMode = useMemo(
    () => lines.some((line) => line.state?.focused),
    [lines]
  )

  const hasDiff = useMemo(() => lines.some((line) => line.state?.diff), [lines])

  const [internalWrap, setInternalWrap] = useState(defaultWrap)
  const wrap = wrapProp ?? internalWrap
  const setWrap = useCallback(
    (next: boolean) => {
      if (wrapProp === undefined) setInternalWrap(next)
      onWrapChange?.(next)
    },
    [wrapProp, onWrapChange]
  )

  const collapsible = typeof maxLines === "number" && lines.length > maxLines
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded)
  const expanded = expandedProp ?? internalExpanded
  const setExpanded = useCallback(
    (next: boolean) => {
      if (expandedProp === undefined) setInternalExpanded(next)
      onExpandedChange?.(next)
    },
    [expandedProp, onExpandedChange]
  )
  const isExpanded = collapsible ? expanded : true

  const [internalSelected, setInternalSelected] = useState<number[]>(
    defaultSelectedLines ?? []
  )
  const selection = selectedLines ?? internalSelected
  const selectedSet = useMemo(() => new Set(selection), [selection])
  const lastSelectedRef = useRef<number | null>(null)

  const selectionStateRef = useRef({
    selection,
    selectedSet,
    controlled: selectedLines !== undefined,
    onSelectedLinesChange,
  })
  selectionStateRef.current = {
    selection,
    selectedSet,
    controlled: selectedLines !== undefined,
    onSelectedLinesChange,
  }

  const commitSelection = useCallback((next: number[]) => {
    if (!selectionStateRef.current.controlled) setInternalSelected(next)
    selectionStateRef.current.onSelectedLinesChange?.(next)
  }, [])

  const toggleLine = useCallback(
    (line: number, extend: boolean) => {
      const anchor = lastSelectedRef.current
      const { selection, selectedSet } = selectionStateRef.current

      if (extend && anchor !== null) {
        const from = Math.min(anchor, line)
        const to = Math.max(anchor, line)
        const range: number[] = []
        for (let value = from; value <= to; value += 1) range.push(value)
        commitSelection(range)
        return
      }

      lastSelectedRef.current = line
      commitSelection(
        selectedSet.has(line)
          ? selection.filter((value) => value !== line)
          : [...selection, line].sort((a, b) => a - b)
      )
    },
    [commitSelection]
  )

  const foldRegions = useMemo(() => {
    if (!foldable) return EMPTY_FOLD_REGIONS
    if (foldRegionsProp) return foldRegionsProp
    return computeFoldRegions(lines).map((region) => ({
      start: region.start - startLine + 1,
      end: region.end - startLine + 1,
    }))
  }, [foldable, foldRegionsProp, lines, startLine])

  const foldStarts = useMemo(
    () => new Map(foldRegions.map((region) => [region.start, region])),
    [foldRegions]
  )

  const [internalFolded, setInternalFolded] = useState<number[]>(
    defaultFolded ?? []
  )
  const foldedValue = folded ?? internalFolded
  const foldedSet = useMemo(() => new Set(foldedValue), [foldedValue])

  const foldStateRef = useRef({
    foldedValue,
    foldedSet,
    controlled: folded !== undefined,
    onFoldedChange,
  })
  foldStateRef.current = {
    foldedValue,
    foldedSet,
    controlled: folded !== undefined,
    onFoldedChange,
  }

  const commitFolded = useCallback((next: number[]) => {
    if (!foldStateRef.current.controlled) setInternalFolded(next)
    foldStateRef.current.onFoldedChange?.(next)
  }, [])

  const toggleFold = useCallback(
    (start: number) => {
      const { foldedValue, foldedSet } = foldStateRef.current
      commitFolded(
        foldedSet.has(start)
          ? foldedValue.filter((value) => value !== start)
          : [...foldedValue, start].sort((a, b) => a - b)
      )
    },
    [commitFolded]
  )

  const renderedLines = useMemo(() => {
    if (!foldable || foldedSet.size === 0) return lines
    const hidden = new Set<number>()
    for (const start of foldedSet) {
      const region = foldStarts.get(start)
      if (!region) continue
      for (let n = region.start + 1; n <= region.end; n += 1) {
        hidden.add(n + startLine - 1)
      }
    }
    return lines.filter((line) => !hidden.has(line.number))
  }, [foldable, foldedSet, foldStarts, lines, startLine])

  const configValue = useMemo<CodeBlockConfigValue>(
    () => ({
      language,
      resolvedLanguage,
      showLineNumbers,
      wrap,
      setWrap,
      wrapControlled: wrapProp !== undefined,
      expanded: isExpanded,
      setExpanded,
      collapsible,
      streaming,
      contentId,
    }),
    [
      language,
      resolvedLanguage,
      showLineNumbers,
      wrap,
      setWrap,
      wrapProp,
      isExpanded,
      collapsible,
      streaming,
      contentId,
    ]
  )

  const clearSelection = useCallback(
    () => commitSelection([]),
    [commitSelection]
  )

  const documentValue = useMemo<CodeBlockDocumentValue>(
    () => ({
      code: source,
      lines,
      selected: selectedSet,
      selectable,
      toggleLine,
      clearSelection,
      foldable,
      foldRegions,
      folded: foldedSet,
      toggleFold,
      setFolded: commitFolded,
    }),
    [
      source,
      lines,
      selectedSet,
      selectable,
      toggleLine,
      clearSelection,
      foldable,
      foldRegions,
      foldedSet,
      toggleFold,
      commitFolded,
    ]
  )

  const visibleLines = collapsible && !isExpanded ? maxLines : undefined

  const hasHeader = containsElementType(children, CodeBlockHeader)

  const [lineActions, setLineActions] =
    useState<CodeBlockLineActionsRender | null>(null)
  const [actionsSide, setActionsSide] =
    useState<CodeBlockLineActionsSide>("end")
  const actionsOwnerRef = useRef<object | null>(null)
  const actionsRegistry = useMemo(
    () => ({
      register: (
        owner: object,
        render: CodeBlockLineActionsRender | null,
        side: CodeBlockLineActionsSide = "end"
      ) => {
        if (render) {
          if (
            process.env.NODE_ENV !== "production" &&
            actionsOwnerRef.current &&
            actionsOwnerRef.current !== owner
          ) {
            console.warn(
              "[code-block] Two CodeBlockLineActions are mounted; the block " +
                "renders ONE action group and the later mount replaces the " +
                "earlier one."
            )
          }
          actionsOwnerRef.current = owner
        } else if (actionsOwnerRef.current !== owner) {
          return
        } else {
          actionsOwnerRef.current = null
        }
        setLineActions(() => render)
        setActionsSide(side)
      },
    }),
    []
  )

  const gutterChannel = foldable

  const hasContent = containsElementType(children, CodeBlockContent)

  const surfaceProps: CodeBlockSurfaceProps = {
    lines: renderedLines,
    gutterMax: lines[lines.length - 1]?.number ?? startLine,
    foldable,
    gutterChannel,
    actionsSide,
    foldStarts,
    foldedSet,
    onToggleFold: toggleFold,
    expandClearance: collapsible && isExpanded,
    wrap,
    startLine,
    showLineNumbers,
    focusMode,
    selectable,
    selectedSet,
    toggleLine,
    visibleLines,
    streaming,
    label: label ?? (language ? `${language} code` : "Code"),
    contentId,
    actions: lineActions,
    completeAnnouncement,
    builtInSurfaceRendered: !hasContent,
  }

  return (
    <CodeBlockConfigContext.Provider value={configValue}>
      <CodeBlockDocumentContext.Provider value={documentValue}>
        <CodeBlockActionsContext.Provider value={actionsRegistry}>
          <div
            data-slot="code-block"
            data-variant={variant}
            data-streaming={streaming || undefined}
            data-has-diff={hasDiff || undefined}
            data-foldable={foldable || undefined}
            data-gutter-channel={gutterChannel || undefined}
            data-has-header={hasHeader || undefined}
            className={cn(
              ROOT_BASE_CLASS,
              ROOT_RADIUS_CLASS,
              ROOT_TOKEN_CLASS,
              variant === "default" && ROOT_SURFACE_CLASS,
              variant === "ghost" && ROOT_GHOST_CLASS,
              className
            )}
            {...props}
          >
            <CodeBlockSurfacePropsContext.Provider value={surfaceProps}>
              {children}
              {!hasContent && <CodeBlockSurface {...surfaceProps} />}
            </CodeBlockSurfacePropsContext.Provider>
          </div>
        </CodeBlockActionsContext.Provider>
      </CodeBlockDocumentContext.Provider>
    </CodeBlockConfigContext.Provider>
  )
}

function CodeBlockContent({ className }: { className?: string }) {
  const surface = useContext(CodeBlockSurfacePropsContext)
  if (!surface) {
    throw new Error("CodeBlockContent must be used within a CodeBlock")
  }

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return
    if (surface.builtInSurfaceRendered) {
      console.error(
        "CodeBlockContent is hidden behind a component boundary, so CodeBlock " +
          "also rendered its built-in surface and the code appears twice. " +
          "Compose <CodeBlockContent /> directly in the CodeBlock's children " +
          "(plain wrappers like a ScrollArea are fine)."
      )
    }
  }, [surface.builtInSurfaceRendered])

  return <CodeBlockSurface {...surface} scroll={false} className={className} />
}

function containsElementType(node: ReactNode, type: unknown): boolean {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue
    if (child.type === type) return true
    const inner = (child.props as { children?: ReactNode }).children
    if (inner && containsElementType(inner, type)) return true
  }
  return false
}


type CodeBlockSurfaceProps = {
  lines: CodeBlockLine[]
  wrap: boolean
  startLine: number
  showLineNumbers: boolean
  focusMode: boolean
  selectable: boolean
  selectedSet: Set<number>
  toggleLine: (line: number, extend: boolean) => void
  visibleLines?: number
  gutterMax: number
  foldable: boolean
  gutterChannel: boolean
  actionsSide: CodeBlockLineActionsSide
  foldStarts: Map<number, CodeBlockFoldRegion>
  foldedSet: Set<number>
  onToggleFold: (start: number) => void
  expandClearance: boolean
  streaming: boolean
  label: string
  contentId: string
  actions?: CodeBlockLineActionsRender | null
  completeAnnouncement?: string
  builtInSurfaceRendered?: boolean
  scroll?: boolean
  className?: string
}

function CodeBlockSurface({
  lines,
  wrap,
  startLine,
  showLineNumbers,
  focusMode,
  selectable,
  selectedSet,
  toggleLine,
  visibleLines,
  gutterMax,
  foldable,
  gutterChannel,
  actionsSide,
  foldStarts,
  foldedSet,
  onToggleFold,
  expandClearance,
  streaming,
  label,
  contentId,
  actions,
  completeAnnouncement,
  scroll = true,
  className,
}: CodeBlockSurfaceProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const preRef = useRef<HTMLPreElement | null>(null)
  const [activeLine, setActiveLine] = useState<number | null>(null)
  const stickRef = useRef(true)

  const [announcement, setAnnouncement] = useState("")
  const wasStreaming = useRef(streaming)
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      setAnnouncement(
        completeAnnouncement ??
          `Code generation complete, ${lines.length} lines.`
      )
    }
    wasStreaming.current = streaming
  }, [streaming, lines.length, completeAnnouncement])

  const resolveScroller = useCallback((): HTMLElement | null => {
    const viewport = viewportRef.current
    if (!viewport) return null
    if (viewport.scrollHeight > viewport.clientHeight + 1) return viewport

    let node: HTMLElement | null = viewport.parentElement
    while (node && node !== document.body) {
      const overflowY = getComputedStyle(node).overflowY
      if (
        (overflowY === "auto" ||
          overflowY === "scroll" ||
          overflowY === "overlay") &&
        node.scrollHeight > node.clientHeight + 1
      ) {
        return node
      }
      node = node.parentElement
    }

    const page = document.scrollingElement as HTMLElement | null
    if (page && page.scrollHeight > page.clientHeight + 1) return page

    return viewport
  }, [])

  const handleScroll = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const distance =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
    stickRef.current = distance < 24
  }, [])

  useEffect(() => {
    if (!streaming) return
    const scroller = resolveScroller()
    if (!scroller || scroller === viewportRef.current) return

    const onScroll = () => {
      const distance =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
      stickRef.current = distance < 24
    }

    const target: EventTarget =
      scroller === document.scrollingElement ? window : scroller
    target.addEventListener("scroll", onScroll, { passive: true })
    return () => target.removeEventListener("scroll", onScroll)
  }, [streaming, lines.length, resolveScroller])

  useIsoLayoutEffect(() => {
    if (!streaming || !stickRef.current) return
    const scroller = resolveScroller()
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  }, [lines, streaming, resolveScroller])

  const trackActive = useCallback(
    (event: { target: EventTarget | null }) => {
      if (!actions && !selectable) return
      const target = event.target as HTMLElement | null
      const row = target?.closest?.("[data-code-line]") as HTMLElement | null
      const value = row?.getAttribute("data-code-line")

      if (!value) return
      setActiveLine(Number(value))
    },
    [actions, selectable]
  )

  const clearActive = useCallback(() => setActiveLine(null), [])

  const toggleDisplayed = useCallback(
    (displayed: number, extend: boolean) =>
      toggleLine(displayed - startLine + 1, extend),
    [toggleLine, startLine]
  )

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!selectable) return

      if (event.key === "Escape") {
        setActiveLine(null)
        return
      }

      if ((event.key === "Enter" || event.key === " ") && activeLine !== null) {
        event.preventDefault()
        toggleDisplayed(activeLine, event.shiftKey)
        return
      }

      const isArrow = event.key === "ArrowDown" || event.key === "ArrowUp"
      if (!isArrow && event.key !== "Home" && event.key !== "End") return
      event.preventDefault()

      let next: number
      if (event.key === "Home") {
        next = lines[0]?.number ?? startLine
      } else if (event.key === "End") {
        next = lines[lines.length - 1]?.number ?? startLine
      } else {
        const step = event.key === "ArrowDown" ? 1 : -1
        const index = lines.findIndex((line) => line.number === activeLine)
        const nextIndex =
          index === -1
            ? step === 1
              ? 0
              : lines.length - 1
            : Math.min(lines.length - 1, Math.max(0, index + step))
        next = lines[nextIndex]?.number ?? startLine
      }

      setActiveLine(next)
      const row = preRef.current?.querySelector<HTMLElement>(
        `[data-code-line="${next}"]`
      )
      row?.scrollIntoView({ block: "nearest" })
      if (isArrow && event.shiftKey) toggleDisplayed(next, true)
    },
    [selectable, lines, startLine, activeLine, toggleDisplayed]
  )

  const lastLineNumber = lines[lines.length - 1]?.number

  const gutterDigits = Math.max(
    2,
    String(gutterMax ?? startLine).length,
    ...lines.map((line) => line.gutter?.length ?? 0)
  )

  const surfaceStyle = {
    "--code-block-gutter-width": gutterChannel
      ? `calc(${gutterDigits}ch + var(--code-block-fold-width) + var(--code-block-gutter-gap) + var(--code-block-padding))`
      : `calc(${gutterDigits}ch + var(--code-block-gutter-gap) + var(--code-block-padding))`,
    counterReset: `cb-line ${startLine - 1}`,
  } as CSSProperties

  return (
    <div
      data-slot="code-block-content"
      className={cn(
        "relative min-w-0 rounded-[inherit]",
        scroll && "flex-1 overflow-hidden"
      )}
    >
      {
}
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
      {





}
      <div
        ref={viewportRef}
        data-slot="code-block-viewport"
        id={contentId}
        role="region"
        aria-label={label}
        aria-busy={streaming || undefined}
        aria-activedescendant={
          selectable && activeLine !== null
            ? `${contentId}-L${activeLine}`
            : undefined
        }
        tabIndex={0}
        onScroll={handleScroll}
        onKeyDown={handleKeyDown}
        className={cn(
          "focus-visible:ring-ring/50 relative min-w-0 rounded-[inherit] outline-none focus-visible:ring-[3px]",
          scroll && "[scrollbar-width:thin] overflow-auto",
          scroll && visibleLines && "max-h-(--cb-max-height)",
          className
        )}
        style={
          scroll && visibleLines
            ? ({
                "--cb-max-height": `calc(${visibleLines} * var(--code-block-line-height) + 2 * var(--code-block-padding))`,
              } as CSSProperties)
            : undefined
        }
      >
        <pre
          ref={preRef}
          dir="ltr"
          data-code-line-numbers={showLineNumbers || undefined}
          data-wrap={wrap || undefined}
          role={selectable ? "listbox" : undefined}
          data-selectable={selectable || undefined}
          aria-multiselectable={selectable || undefined}
          aria-label={selectable ? `${label} lines` : undefined}
          onPointerOver={trackActive}
          onPointerLeave={clearActive}
          onFocus={trackActive}
          className={cn(
            "w-max min-w-full py-(--code-block-padding) font-mono text-(length:--code-block-font-size)",
            TOKEN_COLOR_CLASS,
            TOKEN_MOTION_CLASS,
            wrap && "w-full max-w-full min-w-0 break-words whitespace-pre-wrap",
            showLineNumbers && "pl-(--code-block-gutter-width)",
            expandClearance && "pb-(--code-block-expand-clearance)"
          )}
          style={surfaceStyle}
        >
          {






}
          { }
          <code
            data-slot="code-block-code"
            role={selectable ? "presentation" : undefined}
          >
            {lines.map((line) => (
              <CodeBlockLineRow
                key={line.number}
                line={line}
                selectable={selectable}
                selected={selectedSet.has(line.number - startLine + 1)}
                focusMode={focusMode}
                active={activeLine === line.number}
                caret={streaming && line.number === lastLineNumber}
                actions={activeLine === line.number ? actions : null}
                actionsSide={actionsSide}
                domIdBase={contentId}
                startLine={startLine}
                onSelect={toggleDisplayed}
                foldable={foldable}
                foldRegion={foldStarts.get(line.number - startLine + 1)}
                folded={foldedSet.has(line.number - startLine + 1)}
                onToggleFold={onToggleFold}
              />
            ))}
          </code>
        </pre>
      </div>
    </div>
  )
}


function CodeBlockHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <CodeBlockHeaderContext.Provider value={true}>
      <div
        data-slot="code-block-header"
        className={cn(
          "border-border flex min-h-9 shrink-0 items-center gap-2 border-b px-3 py-0 text-sm",
          className
        )}
        {...props}
      />
    </CodeBlockHeaderContext.Provider>
  )
}

function CodeBlockTitle({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-title"
      className={cn(
        "text-muted-foreground min-w-0 truncate font-mono text-xs",
        className
      )}
      {...props}
    />
  )
}

function CodeBlockLanguage({
  className,
  children,
  ...props
}: ComponentProps<"span">) {
  const { language, resolvedLanguage } = useInternalConfig("CodeBlockLanguage")
  const label = children ?? resolvedLanguage ?? language

  if (!label) return null

  return (
    <span
      data-slot="code-block-language"
      data-unsupported={!resolvedLanguage || undefined}
      className={cn(
        "border-border bg-muted/60 text-muted-foreground inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none uppercase",
        className
      )}
      {...props}
    >
      {label}
    </span>
  )
}


function CopyIcon({ copied }: { copied: boolean }) {
  return copied ? (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ) : (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  )
}

export type CodeBlockCopyButtonProps = {
  value?: string
  timeout?: number
  onCopy?: (value: string) => void
  onCopyError?: (error: unknown) => void
  labels?: { copy?: string; copied?: string }
  position?: "auto" | "pinned" | "inline"
  alwaysVisible?: boolean
} & Omit<ComponentProps<typeof Button>, "value" | "onCopy">

function CodeBlockCopyButton({
  value,
  timeout = 2000,
  onCopy,
  onCopyError,
  labels,
  position = "auto",
  alwaysVisible = false,
  className,
  variant = "ghost",
  size,
  children,
  ...props
}: CodeBlockCopyButtonProps) {
  const context = useContext(CodeBlockConfigContext)
  const inHeader = useContext(CodeBlockHeaderContext)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  const resolvedPosition =
    position === "auto" ? (inHeader ? "inline" : "pinned") : position

  const resolvedSize =
    size ?? (resolvedPosition === "inline" ? "icon-sm" : "icon")

  useEffect(() => {
    if (!copied || timeout === 0) return
    const id = window.setTimeout(() => setCopied(false), timeout)
    return () => window.clearTimeout(id)
  }, [copied, timeout])

  useEffect(() => {
    if (!copyFailed) return
    const id = window.setTimeout(() => setCopyFailed(false), 2000)
    return () => window.clearTimeout(id)
  }, [copyFailed])

  const document_ = useContext(CodeBlockDocumentContext)

  const handleClick = useCallback(() => {
    const fallback =
      document_?.code || document_?.lines.map((line) => line.text).join("\n")
    const payload = stripNotationComments(value ?? fallback ?? "")
    if (!payload) return
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return
    }

    navigator.clipboard.writeText(payload).then(
      () => {
        setCopied(true)
        onCopy?.(payload)
      },
      (error: unknown) => {
        setCopyFailed(true)
        onCopyError?.(error)
      }
    )
  }, [value, context, document_, onCopy, onCopyError])

  return (
    <Button
      type="button"
      data-slot="code-block-copy"
      data-copied={copied || undefined}
      data-copy-failed={copyFailed || undefined}
      data-position={resolvedPosition}
      aria-label={
        copied ? (labels?.copied ?? "Copied") : (labels?.copy ?? "Copy code")
      }
      variant={variant}
      size={resolvedSize}
      onClick={handleClick}
      className={cn(
        "shrink-0 [&_svg]:size-3.5",
        resolvedPosition === "pinned" &&
          "absolute top-(--code-block-copy-top) right-(--code-block-copy-inset) z-20",
        resolvedPosition === "pinned" &&
          !alwaysVisible &&
          "opacity-0 transition-opacity group-hover/code-block:opacity-100 focus-visible:opacity-100",
        className
      )}
      {...props}
    >
      {children ?? <CopyIcon copied={copied} />}
    </Button>
  )
}


function CodeBlockWrapToggle({
  className,
  children,
  variant = "ghost",
  size = "sm",
  onClick,
  ...props
}: ComponentProps<typeof Button>) {
  const { wrap, setWrap } = useInternalConfig("CodeBlockWrapToggle")

  return (
    <Button
      type="button"
      data-slot="code-block-wrap-toggle"
      data-state={wrap ? "on" : "off"}
      aria-pressed={wrap}
      variant={variant}
      size={size}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) setWrap(!wrap)
      }}
      className={cn("shrink-0", className)}
      {...props}
    >
      {children ?? (wrap ? "No wrap" : "Wrap")}
    </Button>
  )
}

function CodeBlockExpandButton({
  className,
  children,
  variant = "ghost",
  size = "sm",
  onClick,
  ...props
}: ComponentProps<typeof Button>) {
  const { expanded, setExpanded, collapsible, contentId } = useInternalConfig(
    "CodeBlockExpandButton"
  )

  if (!collapsible) return null

  return (
    <div
      data-slot="code-block-expand"
      data-state={expanded ? "expanded" : "collapsed"}
      className={cn(
        "absolute inset-x-0 bottom-0 z-10 order-last flex items-end justify-center pt-10 pb-2",
        !expanded && "from-card via-card/85 bg-gradient-to-t to-transparent",
        className
      )}
    >
      <Button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        variant={variant}
        size={size}
        onClick={(event) => {
          onClick?.(event)
          if (!event.defaultPrevented) setExpanded(!expanded)
        }}
        {...props}
      >
        {children ?? (expanded ? "Show less" : "Show more")}
      </Button>
    </div>
  )
}


export type CodeBlockLineActionsProps = {
  children: CodeBlockLineActionsRender
  side?: CodeBlockLineActionsSide
}

const LANGUAGE_EXTENSIONS: Record<string, string> = {
  bash: "sh",
  c: "c",
  cpp: "cpp",
  csharp: "cs",
  css: "css",
  diff: "patch",
  docker: "dockerfile",
  go: "go",
  graphql: "graphql",
  html: "html",
  java: "java",
  javascript: "js",
  json: "json",
  jsx: "jsx",
  kotlin: "kt",
  markdown: "md",
  php: "php",
  python: "py",
  ruby: "rb",
  rust: "rs",
  sql: "sql",
  swift: "swift",
  toml: "toml",
  tsx: "tsx",
  typescript: "ts",
  xml: "xml",
  yaml: "yaml",
}

export type CodeBlockDownloadButtonProps = {
  value?: string
  filename?: string
  onDownload?: (filename: string) => void
  position?: "auto" | "pinned" | "inline"
  alwaysVisible?: boolean
  label?: string
} & Omit<ComponentProps<typeof Button>, "value">

function CodeBlockDownloadButton({
  value,
  filename,
  onDownload,
  position = "auto",
  alwaysVisible = false,
  label,
  className,
  variant = "ghost",
  size,
  children,
  ...props
}: CodeBlockDownloadButtonProps) {
  const context = useContext(CodeBlockConfigContext)
  const document_ = useContext(CodeBlockDocumentContext)
  const inHeader = useContext(CodeBlockHeaderContext)

  const resolvedPosition =
    position === "auto" ? (inHeader ? "inline" : "pinned") : position
  const resolvedSize =
    size ?? (resolvedPosition === "inline" ? "icon-sm" : "icon")

  const handleClick = useCallback(() => {
    const fallback =
      document_?.code || document_?.lines.map((line) => line.text).join("\n")
    const payload = stripNotationComments(value ?? fallback ?? "")
    if (!payload || typeof window === "undefined") return

    const extension =
      LANGUAGE_EXTENSIONS[context?.resolvedLanguage ?? ""] ?? "txt"
    const name = filename ?? `code.${extension}`
    const url = URL.createObjectURL(
      new Blob([payload], { type: "text/plain;charset=utf-8" })
    )
    const anchor = window.document.createElement("a")
    anchor.href = url
    anchor.download = name
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    onDownload?.(name)
  }, [value, filename, context, document_, onDownload])

  return (
    <Button
      type="button"
      data-slot="code-block-download"
      data-position={resolvedPosition}
      aria-label={label ?? "Download code"}
      variant={variant}
      size={resolvedSize}
      onClick={handleClick}
      className={cn(
        "shrink-0 [&_svg]:size-3.5",
        resolvedPosition === "pinned" &&
          "absolute top-(--code-block-copy-top) right-(--code-block-copy-inset) z-20",
        resolvedPosition === "pinned" &&
          !alwaysVisible &&
          "opacity-0 transition-opacity group-hover/code-block:opacity-100 focus-visible:opacity-100",
        className
      )}
      {...props}
    >
      {children ?? (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
        </svg>
      )}
    </Button>
  )
}

function CodeBlockLineActions({
  children,
  side = "end",
}: CodeBlockLineActionsProps) {
  const registry = useContext(CodeBlockActionsContext)
  const owner = useRef({}).current

  useEffect(() => {
    registry?.register(owner, children, side)
    return () => registry?.register(owner, null)
  }, [registry, owner, children, side])

  return null
}

function useCodeBlockFolding() {
  const document = useContext(CodeBlockDocumentContext)
  if (!document) {
    throw new Error("useCodeBlockFolding must be used within a CodeBlock")
  }

  const { foldable, foldRegions, folded, toggleFold, setFolded } = document
  const foldedStarts = useMemo(
    () => [...folded].sort((a, b) => a - b),
    [folded]
  )
  const foldAll = useCallback(
    () => setFolded(foldRegions.map((region) => region.start)),
    [setFolded, foldRegions]
  )
  const unfoldAll = useCallback(() => setFolded([]), [setFolded])

  return {
    foldable,
    regions: foldRegions,
    foldedStarts,
    toggleFold,
    foldAll,
    unfoldAll,
  }
}

function useCodeBlockSelection() {
  const document = useContext(CodeBlockDocumentContext)
  if (!document) {
    throw new Error("useCodeBlockSelection must be used within a CodeBlock")
  }

  const { selected, selectable, toggleLine, clearSelection } = document
  const selectedLines = useMemo(
    () => [...selected].sort((a, b) => a - b),
    [selected]
  )

  return { selectable, selectedLines, toggleLine, clearSelection }
}

export { markdownCodeProps, markdownFences }
export {
  ansiToLines,
  parseUnifiedDiff,
} from "@/components/ui/code-block/code-block-highlight"
export type {
  CodeBlockDiffSpec,
  CodeBlockHighlightOptions,
  CodeBlockLevelSpec,
  CodeBlockLine,
  CodeBlockLineActionsRender,
  CodeBlockLineSpec,
  CodeBlockLineState,
  CodeBlockPatchFile,
  CodeBlockThemes,
  CodeBlockToken,
  CodeBlockTransformer,
  CodeBlockWordSpec,
} from "@/components/ui/code-block/code-block-highlight"

export {
  CodeBlock,
  CodeBlockCopyButton,
  CodeBlockDownloadButton,
  CodeBlockExpandButton,
  CodeBlockHeader,
  CodeBlockLanguage,
  CodeBlockLineActions,
  CodeBlockTitle,
  CodeBlockContent,
  CodeBlockWrapToggle,
  useCodeBlockConfig,
  useCodeBlockFolding,
  useCodeBlockSelection,
}