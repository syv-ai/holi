"use client"
// ReUI: @reui/cascader (`npx shadcn@latest view @reui/cascader` shows the published source)

import * as React from "react"
import {
  useCascaderActions,
  useCascaderState,
} from "@/components/ui/cascader/cascader-context"
import { resolveCascaderSearchLabel } from "@/components/ui/cascader/cascader-i18n"
import {
  collapseCascaderPath,
  getCascaderFooterStops,
  getCascaderPath,
  isCascaderRtl,
} from "@/components/ui/cascader/cascader-lib"
import type {
  CascaderCollapse,
  CascaderNode,
  CascaderValueDisplay,
} from "@/components/ui/cascader/cascader-types"
import { Combobox as ComboboxPrimitive } from "@base-ui/react"
import { useDirection } from "@base-ui/react/direction-provider"
import { Slot } from "radix-ui"

import { cn } from "@/lib/cn"
import { ChevronRightIcon, ChevronLeftIcon } from "lucide-react"


function PathChevron() {
  return (
    <ChevronRightIcon className="size-3 shrink-0 opacity-50 rtl:-scale-x-100" />
  )
}


function cascaderSlotChild(
  child: React.ReactNode,
  content: React.ReactNode
): React.ReactElement | null {
  if (!React.isValidElement(child)) return null
  return React.cloneElement(
    child as React.ReactElement<{ children?: React.ReactNode }>,
    undefined,
    content
  )
}


export interface CascaderNavProps extends React.ComponentProps<"div"> {
  asChild?: boolean
}

function CascaderNav({
  className,
  asChild = false,
  children,
  ...props
}: CascaderNavProps) {
  const Comp = asChild ? Slot.Root : "div"

  return (
    <Comp
      data-slot="cascader-nav"
      className={cn(
        "border-border/60 flex shrink-0 flex-col gap-1 border-b px-1.5 py-1",
        className
      )}
      {...props}
    >
      {children}
    </Comp>
  )
}


export interface CascaderBackProps extends Omit<
  React.ComponentProps<"button">,
  "children"
> {
  asChild?: boolean
  children?: React.ReactNode
}

function CascaderBack({
  className,
  asChild = false,
  children,
  ...props
}: CascaderBackProps) {
  const { popLevel, labels, mode } = useCascaderActions()
  const { path } = useCascaderState()

  const hidden = mode !== "drill" || path.length === 0
  if (hidden) return null

  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="cascader-back"
      type="button"
      aria-label={labels.back}
      onClick={() => popLevel()}
      className={cn(
        "text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 flex shrink-0 items-center justify-center rounded-md outline-hidden transition-colors focus-visible:ring-2",
        "size-6",
        className
      )}
      {...props}
    >
      {children ?? (
        <ChevronLeftIcon className="size-4 rtl:-scale-x-100" />
      )}
    </Comp>
  )
}


export interface CascaderBreadcrumbProps extends Omit<
  React.ComponentProps<"nav">,
  "children"
> {
  maxSegments?: number
  collapse?: CascaderCollapse
  interactive?: boolean
  asChild?: boolean
  children?: React.ReactElement
}

function CascaderBreadcrumb({
  className,
  maxSegments = 3,
  collapse = "middle",
  interactive = true,
  asChild = false,
  children,
  ...props
}: CascaderBreadcrumbProps) {
  const { goToDepth, mode, labels } = useCascaderActions()
  const { path, index } = useCascaderState()

  const nodes = path
    .map((value) => index.byValue.get(value))
    .filter(Boolean) as CascaderNode[]
  const segments = collapseCascaderPath(nodes, { maxSegments, collapse })
  const currentValue = nodes.length ? nodes[nodes.length - 1]!.value : null

  const hidden = mode !== "drill" || nodes.length === 0
  if (hidden) return null

  const goTo = (node: CascaderNode) => {
    const depth = path.indexOf(node.value)
    if (depth < 0) return
    goToDepth(depth + 1)
  }

  const trail = segments.map((segment, i) => (
    <React.Fragment
      key={segment.type === "node" ? segment.node.value : `gap-${i}`}
    >
      {i > 0 ? <PathChevron /> : null}
      {segment.type === "ellipsis" ? (
        <span
          data-slot="cascader-breadcrumb-ellipsis"
          title={segment.hidden
            .map((n) => n.label)
            .join(` ${labels.pathSeparator} `)}
          className="shrink-0"
        >
          &hellip;
        </span>
      ) : interactive && segment.node.value !== currentValue ? (
        <button
          type="button"
          data-slot="cascader-breadcrumb-item"
          onClick={() => goTo(segment.node)}
          className="hover:text-foreground focus-visible:ring-ring/50 max-w-32 truncate rounded-sm outline-hidden transition-colors focus-visible:ring-2"
        >
          {segment.node.label}
        </button>
      ) : (
        <span
          data-slot="cascader-breadcrumb-item"
          {...(segment.node.value === currentValue
            ? { "aria-current": "page" as const }
            : null)}
          className={cn(
            "max-w-32 truncate",
            segment.node.value === currentValue && "text-foreground font-medium"
          )}
        >
          {segment.node.label}
        </span>
      )}
    </React.Fragment>
  ))

  const slotChild = asChild ? cascaderSlotChild(children, trail) : null

  const shared = {
    "data-slot": "cascader-breadcrumb",
    "aria-label": labels.breadcrumbLabel,
    className: cn(
      "text-muted-foreground flex min-w-0 shrink-0 items-center gap-0.5 pt-1.5 pb-0.5 text-xs",
      "px-2.5",
      className
    ),
    ...props,
  }

  return slotChild ? (
    <Slot.Root {...shared}>{slotChild}</Slot.Root>
  ) : (
    <nav {...shared}>{trail}</nav>
  )
}


export interface CascaderInputProps extends ComboboxPrimitive.Input.Props {
  showBack?: boolean
}

type CascaderInputKeyEvent = Parameters<
  NonNullable<ComboboxPrimitive.Input.Props["onKeyDown"]>
>[0]

function CascaderInput({
  className,
  showBack = true,
  placeholder,
  onKeyDown,
  "aria-describedby": ariaDescribedBy,
  ...props
}: CascaderInputProps) {
  const {
    labels,
    popLevel,
    mode,
    getHighlighted,
    isBranch,
    isDisabled,
    navigate,
    index,
    toggleExpanded,
    inline,
    invalid,
    baseId,
    searchScope,
  } = useCascaderActions()
  const direction = useDirection()
  const { currentParent, query, path, expanded, renderedItems, treeRows } =
    useCascaderState()

  const resolvedPlaceholder =
    placeholder ??
    resolveCascaderSearchLabel(
      labels,
      searchScope === "global" ? undefined : currentParent?.label
    )

  const backVisible = showBack && mode === "drill" && path.length > 0

  const hintId = `${baseId}-hint`
  const listId = `${baseId}-column-${mode === "columns" ? path.length : 0}`

  const hintRef = React.useRef<HTMLSpanElement>(null)
  const [hintDir, setHintDir] = React.useState<"ltr" | "rtl">("ltr")
  React.useLayoutEffect(() => {
    const hint = hintRef.current
    if (!hint) return
    setHintDir(isCascaderRtl(hint, direction) ? "rtl" : "ltr")
  }, [direction])

  const moveHighlightTo = (field: HTMLInputElement, targetIndex: number) => {
    const rowIndex = () => {
      const highlighted = getHighlighted()
      if (!highlighted) return -1
      return treeRows.findIndex((row) => row.node.value === highlighted.value)
    }

    let current = rowIndex()
    for (let step = 0; step < treeRows.length; step += 1) {
      if (current === -1 || current === targetIndex) return
      const key = current > targetIndex ? "ArrowUp" : "ArrowDown"
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      )
      const next = rowIndex()
      const progressed =
        key === "ArrowUp"
          ? next < current && next >= targetIndex
          : next > current && next <= targetIndex
      if (next === -1 || !progressed) return
      current = next
    }
  }

  const handleTreeKeyDown = (
    event: CascaderInputKeyEvent,
    field: HTMLInputElement,
    caretAtStart: boolean,
    caretAtEnd: boolean,
    forwardKey: "ArrowLeft" | "ArrowRight",
    backKey: "ArrowLeft" | "ArrowRight"
  ) => {
    const forward = event.key === forwardKey
    if (!forward && event.key !== backKey) return
    if (forward ? !caretAtEnd : !caretAtStart) return

    const highlighted = getHighlighted()
    if (!highlighted) return
    const rowIndex = treeRows.findIndex(
      (row) => row.node.value === highlighted.value
    )
    if (rowIndex < 0) return
    const row = treeRows[rowIndex]!

    if (forward) {
      if (!row.branch) return
      event.preventDefault()
      if (!row.expanded) {
        navigate(row.node)
        return
      }
      const child = treeRows[rowIndex + 1]
      if (child && child.depth === row.depth + 1) {
        moveHighlightTo(field, rowIndex + 1)
      }
      return
    }

    const heldByQuery = isDisabled(row.node) && !expanded.has(row.node.value)
    if (row.branch && row.expanded && !heldByQuery) {
      event.preventDefault()
      toggleExpanded(row.node.value)
      return
    }

    const parentValue = index.parentOf.get(row.node.value)
    if (!parentValue) return
    const parentIndex = treeRows.findIndex(
      (entry) => entry.node.value === parentValue
    )
    if (parentIndex < 0) return
    event.preventDefault()
    moveHighlightTo(field, parentIndex)
  }

  const handleKeyDown = (event: CascaderInputKeyEvent) => {
    onKeyDown?.(event)
    if (event.defaultPrevented) return

    const field = event.currentTarget
    const caretAtStart = field.selectionStart === 0 && field.selectionEnd === 0
    const caretAtEnd =
      field.selectionStart === query.length &&
      field.selectionEnd === query.length

    if (event.key === "ArrowDown" && !event.altKey) {
      const rowCount = mode === "tree" ? treeRows.length : renderedItems.length
      const lastValue =
        mode === "tree"
          ? treeRows[rowCount - 1]?.node.value
          : renderedItems[rowCount - 1]?.value
      const highlighted = getHighlighted()
      const atEnd =
        rowCount === 0 ||
        (highlighted != null && highlighted.value === lastValue)
      if (atEnd) {
        const panel = field.closest<HTMLElement>('[data-slot="cascader-panel"]')
        const stop = panel ? getCascaderFooterStops(panel)[0] : undefined
        if (stop) {
          event.preventDefault()
          stop.focus()
          return
        }
      }
    }

    const rtl = isCascaderRtl(field, direction)
    const forwardKey = rtl ? "ArrowLeft" : "ArrowRight"
    const backKey = rtl ? "ArrowRight" : "ArrowLeft"

    if (mode === "tree") {
      handleTreeKeyDown(
        event,
        field,
        caretAtStart,
        caretAtEnd,
        forwardKey,
        backKey
      )
      return
    }

    if (event.key === forwardKey && caretAtEnd) {
      const highlighted = getHighlighted()
      if (highlighted && isBranch(highlighted)) {
        event.preventDefault()
        navigate(highlighted)
        return
      }
    }

    if (
      (event.key === backKey && caretAtStart) ||
      (event.key === "Backspace" && query.length === 0)
    ) {
      if (path.length > 0) {
        event.preventDefault()
        popLevel()
      }
    }
  }

  return (
    <div
      data-slot="cascader-input-row"
      className={cn(
        "flex shrink-0 items-center gap-1",
        "h-8"
      )}
    >
      {showBack ? <CascaderBack /> : null}
      <ComboboxPrimitive.Input
        data-slot="cascader-input"
        placeholder={resolvedPlaceholder}
        onKeyDown={handleKeyDown}
        aria-describedby={[ariaDescribedBy, hintId].filter(Boolean).join(" ")}
        {...(mode === "tree" ? { "aria-haspopup": "tree" as const } : null)}
        {...(inline
          ? { "aria-expanded": true, "aria-controls": listId }
          : null)}
        {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : null)}
        className={cn(
          "placeholder:text-muted-foreground h-full w-full min-w-0 flex-1 bg-transparent px-1.5 text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
          backVisible && "ps-0",
          className
        )}
        {...props}
      />
      <span id={hintId} ref={hintRef} className="sr-only">
        {
}
        {labels.keyboardHint(mode, hintDir)}
      </span>
    </div>
  )
}


export interface CascaderValueProps extends Omit<
  React.ComponentProps<"span">,
  "children"
> {
  display?: CascaderValueDisplay
  maxSegments?: number
  collapse?: CascaderCollapse
  separator?: React.ReactNode
  showIcon?: boolean
  placeholder?: React.ReactNode
  asChild?: boolean
  children?:
    | ((selected: CascaderNode[], path: CascaderNode[]) => React.ReactNode)
    | React.ReactElement
}

function CascaderValue({
  className,
  display = "path",
  maxSegments = 3,
  collapse = "middle",
  separator,
  showIcon = true,
  placeholder,
  asChild = false,
  children,
  ...props
}: CascaderValueProps) {
  const { labels, multiple, resolveNode } = useCascaderActions()
  const { index, selectedValues } = useCascaderState()

  const selected = selectedValues.map(resolveNode)

  const resolvedPath =
    selectedValues.length === 1 ? getCascaderPath(index, selectedValues[0]) : []
  const path =
    resolvedPath.length > 0
      ? resolvedPath
      : selected.length === 1
        ? selected
        : []

  const renderContent = typeof children === "function" ? children : undefined
  const slotElement = typeof children === "function" ? undefined : children

  let content: React.ReactNode

  if (renderContent) {
    content = renderContent(selected, path)
  } else if (selectedValues.length === 0) {
    content = (
      <span className="text-muted-foreground truncate">{placeholder}</span>
    )
  } else if (display === "count" || (multiple && selectedValues.length > 1)) {
    content = labels.selectedCount(selectedValues.length)
  } else {
    const leaf = path[path.length - 1] ?? selected[0]!
    const segments =
      display === "leaf"
        ? [{ type: "node" as const, node: leaf }]
        : collapseCascaderPath(path, { maxSegments, collapse })

    content = (
      <>
        {showIcon && leaf?.icon ? (
          <span
            data-slot="cascader-value-icon"
            className="text-muted-foreground flex shrink-0 items-center"
          >
            {leaf.icon}
          </span>
        ) : null}
        {segments.map((segment, i) => (
          <React.Fragment
            key={segment.type === "node" ? segment.node.value : `gap-${i}`}
          >
            {i > 0 ? (separator ?? <PathChevron />) : null}
            {segment.type === "ellipsis" ? (
              <span
                data-slot="cascader-value-ellipsis"
                title={segment.hidden
                  .map((n) => n.label)
                  .join(` ${labels.pathSeparator} `)}
                className="text-muted-foreground shrink-0"
              >
                &hellip;
              </span>
            ) : (
              <span
                className={cn(
                  "truncate",
                  i < segments.length - 1 && "text-muted-foreground"
                )}
              >
                {segment.node?.label}
              </span>
            )}
          </React.Fragment>
        ))}
      </>
    )
  }

  const slotChild = asChild ? cascaderSlotChild(slotElement, content) : null

  const shared = {
    "data-slot": "cascader-value",
    className: cn("flex min-w-0 items-center gap-1 truncate", className),
    ...props,
  }

  return slotChild ? (
    <Slot.Root {...shared}>{slotChild}</Slot.Root>
  ) : (
    <span {...shared}>{content}</span>
  )
}

export {
  CascaderNav,
  CascaderBack,
  CascaderBreadcrumb,
  CascaderInput,
  CascaderValue,
}