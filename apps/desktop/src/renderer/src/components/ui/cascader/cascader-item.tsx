// ReUI: @reui/cascader (`npx shadcn@latest view @reui/cascader` shows the published source)
import * as React from "react"
import {
  useCascaderActions,
  useCascaderRender,
  useCascaderState,
} from "@/components/ui/cascader/cascader-context"
import {
  getCascaderCount,
  getCascaderMoreParent,
  getCascaderPath,
  isCascaderMoreNode,
} from "@/components/ui/cascader/cascader-lib"
import type {
  CascaderLoadState,
  CascaderNode,
} from "@/components/ui/cascader/cascader-types"
import { Combobox as ComboboxPrimitive } from "@base-ui/react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"

import { cn } from "@/lib/cn"
import { Spinner } from "@/components/ui/spinner"
import { LoaderCircleIcon, MinusIcon, CheckIcon, RotateCwIcon, ChevronRightIcon } from "lucide-react"

type VetoableEvent = { preventBaseUIHandler?: () => void }

export type CascaderRowEvent = React.MouseEvent<HTMLElement> & VetoableEvent

const ROW_INSET_CLASS =
  "[--cascader-row-inset:6px]"

const ROW_FLUSH_CLASS =
  "ps-[var(--cascader-row-inset,8px)]! pe-[var(--cascader-row-inset,8px)]!"

const ROW_GUTTER_CLASS =
  "ps-[var(--cascader-row-inset,8px)]! pe-[calc(var(--cascader-row-inset,8px)*2_+_16px)]!"

const INDICATOR_CLASS =
  "pointer-events-none absolute flex items-center justify-center size-4 end-[var(--cascader-row-inset,8px)]! rtl:right-auto!"

const ROW_THEME_CLASS =
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground [&_svg:not([class*='size-'])]:size-4 rounded-md py-1"

const ROW_GAP_CLASS =
  "gap-2"

const ROW_TEXT_CLASS =
  "text-sm"

const ROW_SHELL_CLASS = `${ROW_THEME_CLASS} relative flex w-full cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 ${ROW_INSET_CLASS}`

const ROW_CLASS = `${ROW_SHELL_CLASS} ${ROW_GAP_CLASS} ${ROW_TEXT_CLASS}`

const CASCADER_ACTION_INSET_CLASS = `${ROW_INSET_CLASS} ${ROW_FLUSH_CLASS}`

export const CASCADER_ACTION_CLASS = `${ROW_SHELL_CLASS} ${ROW_TEXT_CLASS} ${ROW_FLUSH_CLASS} hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground cursor-pointer gap-2 transition-colors aria-disabled:pointer-events-none aria-disabled:opacity-50`

const AFFORDANCE_BOX_CLASS =
  "flex size-5 shrink-0 items-center justify-center rounded-sm"

const AFFORDANCE_HOVER_CLASS =
  "transition-[background-color,box-shadow,color] hover:bg-background hover:text-foreground! hover:**:text-foreground! hover:shadow-xs"

const CHECKBOX_MARK_CLASS =
  "text-primary-foreground! **:text-primary-foreground!"
const INDICATOR_MARK_CLASS = "text-foreground! **:text-foreground!"

const CASCADER_HOVER_EXPAND_DELAY = 150

export interface CascaderItemProps extends Omit<
  ComboboxPrimitive.Item.Props,
  "value" | "children" | "className" | "style" | "onClick" | "onMouseUp"
> {
  className?: string
  style?: React.CSSProperties
  onClick?: (event: CascaderRowEvent) => void
  onMouseUp?: (event: CascaderRowEvent) => void
  node: CascaderNode
  index?: number
  depth?: number
  showPath?: boolean
  as?: "option" | "button"
  expanded?: boolean
  indent?: number
  branch?: boolean
  selectable?: boolean
  selected?: boolean
  indeterminate?: boolean
  selectedCount?: number
  loading?: boolean
  error?: boolean
  childrenLoading?: boolean
  childrenError?: boolean
  children?: React.ReactNode
}

const CascaderItem = React.memo(function CascaderItem({
  node,
  index,
  depth,
  showPath = false,
  as = "option",
  expanded,
  indent = 16,
  branch: branchProp,
  selectable: selectableProp,
  selected: selectedProp,
  indeterminate: indeterminateProp,
  selectedCount: selectedCountProp,
  loading,
  error,
  childrenLoading = false,
  childrenError = false,
  className,
  children,
  onClick,
  onMouseUp,
  style,
  ...props
}: CascaderItemProps) {
  const {
    index: treeIndex,
    mode,
    labels,
    isBranch,
    isSelectable,
    isDisabled,
    isSelected,
    isIndeterminate,
    selectedDescendantCount,
    multiple,
    branchesSelectable,
    indicator: indicatorEnabled,
    expandTrigger = "click",
    navigate,
    navigateAt,
    toggleExpanded,
    commit,
    getState,
    virtualized,
    loadMore,
    retryLevel,
  } = useCascaderActions()
  const { renderItem, renderLabel } = useCascaderRender()

  const branch = branchProp ?? isBranch(node)
  const selectable = selectableProp ?? isSelectable(node)
  const disabled = isDisabled(node)
  const selected = selectedProp ?? isSelected(node)
  const indeterminate =
    !selected && (indeterminateProp ?? isIndeterminate(node))
  const count = branch ? getCascaderCount(treeIndex, node) : 0
  const nodeDepth = depth ?? treeIndex.depthOf.get(node.value) ?? 0

  const selectedDescendants = branch
    ? (selectedCountProp ?? selectedDescendantCount(node))
    : 0
  const showsSelectedCount = multiple && selectedDescendants > 0
  const trailingCount = showsSelectedCount ? selectedDescendants : count
  const showCount = trailingCount > 0

  const leadingCheckbox = mode === "tree" && multiple

  const showsIndicator = indicatorEnabled || multiple

  const veto = React.useCallback((event: VetoableEvent) => {
    event.preventBaseUIHandler?.()
  }, [])

  const handleClick = React.useCallback(
    (event: CascaderRowEvent) => {
      onClick?.(event)
      if (disabled) return
      if (branch && !selectable) {
        veto(event)
        navigate(node)
      }
    },
    [onClick, node, disabled, branch, selectable, veto, navigate]
  )

  const handleMouseUp = React.useCallback(
    (event: CascaderRowEvent) => {
      onMouseUp?.(event)
      if (disabled) return
      if (branch && !selectable) veto(event)
    },
    [onMouseUp, disabled, branch, selectable, veto]
  )

  const handleExpanderClick = React.useCallback(
    (event: CascaderRowEvent) => {
      event.stopPropagation()
      veto(event)
      if (expanded) {
        if (!disabled || getState().expanded.has(node.value)) {
          toggleExpanded(node.value)
        }
      } else if (!disabled) navigate(node)
    },
    [veto, node, disabled, expanded, getState, toggleExpanded, navigate]
  )

  const handleExpanderMouseUp = React.useCallback(
    (event: CascaderRowEvent) => {
      event.stopPropagation()
      veto(event)
    },
    [veto]
  )

  const handleChevronClick = React.useCallback(
    (event: CascaderRowEvent) => {
      event.stopPropagation()
      veto(event)
      if (disabled) return
      if (as === "button") navigateAt(node, depth ?? 0)
      else navigate(node)
    },
    [veto, node, disabled, as, navigateAt, depth, navigate]
  )

  const handleChevronMouseUp = React.useCallback(
    (event: CascaderRowEvent) => veto(event),
    [veto]
  )

  const handleButtonMouseDown = React.useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault()
    },
    []
  )

  const handleButtonClick = React.useCallback(
    (event: CascaderRowEvent) => {
      onClick?.(event)
      if (disabled) return
      if (branch && !selectable) {
        navigateAt(node, depth ?? 0)
        return
      }
      if (selectable) commit(node)
    },
    [onClick, node, disabled, branch, selectable, navigateAt, depth, commit]
  )

  const handleMoreClick = React.useCallback(
    (event: CascaderRowEvent) => {
      onClick?.(event)
      veto(event)
      const parent = getCascaderMoreParent(node)
      if (parent == null) return
      if (error) retryLevel(parent)
      else if (!loading) loadMore(parent)
    },
    [onClick, veto, node, error, loading, retryLevel, loadMore]
  )

  const hoverNavigates =
    expandTrigger === "hover" &&
    mode === "columns" &&
    as === "option" &&
    branch &&
    !disabled
  const hoverTimerRef = React.useRef<number | null>(null)

  const cancelHoverNavigate = React.useCallback(() => {
    if (hoverTimerRef.current == null) return
    window.clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = null
  }, [])

  const handleHoverPointerEnter = React.useCallback(() => {
    cancelHoverNavigate()
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null
      navigate(node)
    }, CASCADER_HOVER_EXPAND_DELAY)
  }, [cancelHoverNavigate, navigate, node])

  React.useEffect(() => {
    if (!hoverNavigates) cancelHoverNavigate()
  }, [hoverNavigates, cancelHoverNavigate])
  React.useEffect(() => cancelHoverNavigate, [cancelHoverNavigate])


  if (isCascaderMoreNode(node)) {
    const text = error
      ? labels.error
      : loading
        ? node.count
          ? labels.loadingMore
          : labels.loading
        : labels.loadMore

    const moreStyle =
      mode === "tree" && nodeDepth > 0
        ? ({
            ...style,
            "--cascader-indent": `${nodeDepth * indent}px`,
          } as React.CSSProperties)
        : style

    const moreShared = {
      "data-slot": "cascader-item",
      "data-more": "",
      "data-state": error ? "error" : loading ? "loading" : "idle",
      "data-depth": nodeDepth,
      style: moreStyle,
      className: cn(
        ROW_SHELL_CLASS,
        ROW_FLUSH_CLASS,
        "text-muted-foreground justify-center gap-1.5 text-xs",
        !error && !loading && "hover:text-foreground",
        mode === "tree" &&
          "ps-[calc(var(--cascader-row-inset,8px)_+_var(--cascader-indent,0px))]!",
        className
      ),
    }

    const moreBody = children ?? (
      <>
        {loading ? (
          <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
        ) : null}
        <span>{text}</span>
        {
}
        {error ? (
          <span className="text-foreground font-medium">{labels.retry}</span>
        ) : null}
      </>
    )

    if (as === "button") {
      const buttonProps = { ...(props as React.ComponentProps<"button">) }
      delete buttonProps["aria-setsize"]
      delete buttonProps["aria-posinset"]
      delete buttonProps["aria-level"]

      return (
        <button
          type="button"
          {...moreShared}
          tabIndex={-1}
          onClick={handleMoreClick}
          {...buttonProps}
        >
          {moreBody}
        </button>
      )
    }

    return (
      <ComboboxPrimitive.Item
        {...moreShared}
        value={node}
        {...(virtualized && index != null ? { index } : null)}
        {...(mode === "tree"
          ? { role: "treeitem" as const, "aria-level": nodeDepth + 1 }
          : null)}
        onClick={handleMoreClick}
        onMouseUp={veto}
        {...props}
      >
        {moreBody}
      </ComboboxPrimitive.Item>
    )
  }

  const itemState = {
    branch,
    selected,
    disabled,
    depth: nodeDepth,
    count,
    path: showPath ? getCascaderPath(treeIndex, node.value).slice(0, -1) : [],
  }

  const custom = renderItem?.(node, itemState)
  const customLabel = renderLabel?.(node, itemState)

  const srDetails = [
    branch ? labels.itemCount(count) : null,
    showsSelectedCount ? labels.selectedCount(selectedDescendants) : null,
    branch && mode !== "tree" ? labels.branchAffordance : null,
    as === "button" && selected ? labels.selectedState : null,
    as === "button" && indeterminate ? labels.partiallySelectedState : null,
  ]
    .filter(Boolean)
    .map((detail) => `, ${detail}`)
    .join("")

  const checkbox = (
    <span
      data-slot="cascader-item-checkbox"
      className="border-input in-data-[selected]:bg-primary in-data-[selected]:border-primary in-data-[selected]:text-primary-foreground in-data-[indeterminate]:bg-primary in-data-[indeterminate]:border-primary in-data-[indeterminate]:text-primary-foreground flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors"
    >
      { }
      {indeterminate ? (
        <MinusIcon data-slot="cascader-item-dash" className={cn(CHECKBOX_MARK_CLASS, "size-3")} />
      ) : (
        <CheckIcon data-slot="cascader-item-tick" className={cn(
                              CHECKBOX_MARK_CLASS,
                              "size-3 opacity-0 in-data-[selected]:opacity-100"
                            )} />
      )}
    </span>
  )

  const indicator = (
    <>
      {multiple ? (
        checkbox
      ) : (
        <CheckIcon data-slot="cascader-item-check" className={cn("pointer-events-none", INDICATOR_MARK_CLASS)} />
      )}
    </>
  )

  const body = custom ?? children ?? (
    <>
      { }
      {mode === "tree" && branch ? (
        <span
          data-slot="cascader-item-expander"
          aria-hidden="true"
          data-state={
            childrenError ? "error" : childrenLoading ? "loading" : "idle"
          }
          onClick={handleExpanderClick}
          onMouseUp={handleExpanderMouseUp}
          className={cn(
            "-ms-0.5",
            childrenError ? "text-destructive" : "text-muted-foreground",
            AFFORDANCE_BOX_CLASS,
            AFFORDANCE_HOVER_CLASS,
            disabled && expanded && "pointer-events-auto",
            childrenLoading && "pointer-events-none"
          )}
        >
          {childrenLoading ? (
            <Spinner aria-hidden="true" className="size-4" />
          ) : childrenError ? (
            <RotateCwIcon className="size-4" />
          ) : (
            <ChevronRightIcon className={cn(
                                              "size-4 transition-transform",
                                              expanded ? "rotate-90" : "rtl:-scale-x-100"
                                            )} />
          )}
        </span>
      ) : mode === "tree" ? (
        <span
          data-slot="cascader-item-expander-spacer"
          aria-hidden="true"
          className={cn("-ms-0.5", AFFORDANCE_BOX_CLASS)}
        />
      ) : null}

      {
}
      {leadingCheckbox ? (
        selectable ? (
          checkbox
        ) : (
          <span
            data-slot="cascader-item-checkbox-spacer"
            aria-hidden="true"
            className="size-4 shrink-0"
          />
        )
      ) : null}

      {node.icon ? (
        <span
          data-slot="cascader-item-icon"
          className="text-muted-foreground flex shrink-0 items-center justify-center"
        >
          {node.icon}
        </span>
      ) : null}

      {
}
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        {customLabel ?? (
          <>
            <span className="w-full truncate text-start">{node.label}</span>
            {node.description ? (
              <span
                data-slot="cascader-item-description"
                className="text-muted-foreground w-full truncate text-start text-xs"
              >
                {node.description}
              </span>
            ) : null}
          </>
        )}
        {showPath ? <CascaderItemPath node={node} /> : null}
      </span>

      { }
      {srDetails ? (
        <span data-slot="cascader-item-details" className="sr-only">
          {srDetails}
        </span>
      ) : null}

      { }
      {branch && mode !== "tree" ? (
        <span
          data-slot="cascader-item-trailing"
          aria-hidden="true"
          className="text-muted-foreground ms-auto flex shrink-0 items-center gap-1 text-xs tabular-nums"
        >
          {showCount ? (
            <span
              data-slot="cascader-item-count"
              {...(showsSelectedCount ? { "data-selected-count": "" } : null)}
              className={cn(showsSelectedCount && "text-primary!")}
            >
              {trailingCount}
            </span>
          ) : null}
          {
}
          <span
            data-slot="cascader-item-chevron"
            data-state={
              childrenError ? "error" : childrenLoading ? "loading" : "idle"
            }
            onClick={selectable ? handleChevronClick : undefined}
            onMouseUp={selectable ? handleChevronMouseUp : undefined}
            onMouseDown={as === "button" ? handleButtonMouseDown : undefined}
            className={cn(
              "-me-0.5",
              AFFORDANCE_BOX_CLASS,
              selectable && AFFORDANCE_HOVER_CLASS,
              childrenError && "text-destructive",
              childrenLoading && "pointer-events-none"
            )}
          >
            {childrenLoading ? (
              <Spinner aria-hidden="true" className="size-4" />
            ) : childrenError ? (
              <RotateCwIcon className="size-4" />
            ) : (
              <ChevronRightIcon className="size-4 rtl:-scale-x-100" />
            )}
          </span>
        </span>
      ) : null}

      {branch && mode === "tree" && showCount ? (
        <span
          data-slot="cascader-item-count"
          {...(showsSelectedCount ? { "data-selected-count": "" } : null)}
          aria-hidden="true"
          className={cn(
            "text-muted-foreground ms-auto shrink-0 text-xs tabular-nums",
            showsSelectedCount && "text-primary!"
          )}
        >
          {trailingCount}
        </span>
      ) : null}

      {
}
      {selectable && !leadingCheckbox && showsIndicator ? (
        as === "button" ? (
          (multiple || selected) && (
            <span
              data-slot="cascader-item-indicator"
              className={INDICATOR_CLASS}
            >
              {indicator}
            </span>
          )
        ) : (
          <ComboboxPrimitive.ItemIndicator
            keepMounted={multiple || indeterminate}
            render={
              <span
                data-slot="cascader-item-indicator"
                className={INDICATOR_CLASS}
              />
            }
          >
            {indicator}
          </ComboboxPrimitive.ItemIndicator>
        )
      ) : null}
    </>
  )

  const rowStyle =
    mode === "tree" && nodeDepth > 0
      ? ({
          ...style,
          "--cascader-indent": `${nodeDepth * indent}px`,
        } as React.CSSProperties)
      : style

  const shared = {
    "data-slot": "cascader-item",
    "data-branch": branch || undefined,
    "data-selected": selected || undefined,
    "data-indeterminate": indeterminate || undefined,
    "data-depth": nodeDepth,
    "data-expanded": expanded || undefined,
    style: rowStyle,
    className: cn(
      ROW_CLASS,
      leadingCheckbox || !showsIndicator || (branch && !branchesSelectable)
        ? ROW_FLUSH_CLASS
        : ROW_GUTTER_CLASS,
      mode === "tree" &&
        "ps-[calc(var(--cascader-row-inset,8px)_+_var(--cascader-indent,0px))]!",
      className
    ),
  }

  if (as === "button") {
    const buttonProps = { ...(props as React.ComponentProps<"button">) }
    delete buttonProps["aria-setsize"]
    delete buttonProps["aria-posinset"]
    delete buttonProps["aria-level"]

    return (
      <button
        type="button"
        {...shared}
        tabIndex={-1}
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={handleButtonClick}
        onMouseDown={handleButtonMouseDown}
        {...buttonProps}
      >
        {body}
      </button>
    )
  }

  return (
    <ComboboxPrimitive.Item
      {...shared}
      value={node}
      {...(virtualized && index != null ? { index } : null)}
      disabled={disabled}
      {...(mode === "tree"
        ? {
            role: "treeitem" as const,
            "aria-level": nodeDepth + 1,
            ...(branch ? { "aria-expanded": !!expanded } : null),
          }
        : branch
          ? { "aria-haspopup": "listbox" as const }
          : null)}
      {...(indeterminate ? { "aria-checked": "mixed" as const } : null)}
      {...(hoverNavigates
        ? {
            onPointerEnter: handleHoverPointerEnter,
            onPointerLeave: cancelHoverNavigate,
          }
        : null)}
      onClick={handleClick}
      onMouseUp={handleMouseUp}
      {...props}
    >
      {body}
    </ComboboxPrimitive.Item>
  )
})

function CascaderItemPath({ node }: { node: CascaderNode }) {
  const { index, labels } = useCascaderActions()
  const ancestors = getCascaderPath(index, node.value).slice(0, -1)
  if (!ancestors.length) return null

  return (
    <span
      data-slot="cascader-item-path"
      className="text-muted-foreground flex w-full items-center gap-0.5 truncate text-start text-xs"
    >
      {ancestors.map((ancestor, i) => (
        <React.Fragment key={ancestor.value}>
          {i > 0 ? (
            <span aria-hidden="true">{labels.pathSeparator}</span>
          ) : null}
          <span className="truncate">{ancestor.label}</span>
        </React.Fragment>
      ))}
    </span>
  )
}

export function getCascaderMoreProps(
  node: CascaderNode,
  loadStates: ReadonlyMap<string, CascaderLoadState>
): {
  loading: boolean
  error: boolean
  childrenLoading: boolean
  childrenError: boolean
} {
  const parent = getCascaderMoreParent(node)
  if (parent == null) {
    const own = loadStates.get(node.value)
    return {
      loading: false,
      error: false,
      childrenLoading: !!own?.loading,
      childrenError: !!own?.error,
    }
  }
  const state = loadStates.get(parent)
  return {
    loading: !!state?.loading,
    error: !!state?.error,
    childrenLoading: false,
    childrenError: false,
  }
}

export interface CascaderItemsProps {
  children?: (node: CascaderNode, index: number) => React.ReactNode
}

function CascaderItems({ children }: CascaderItemsProps) {
  const { mode, isBranch, isSelectable, isSelected, isIndeterminate } =
    useCascaderActions()
  const { renderedItems, deepResults, treeRows, loadStates } =
    useCascaderState()
  const showPath = deepResults !== null

  if (mode === "tree") {
    return (
      <>
        {treeRows.map((row, i) =>
          children ? (
            <React.Fragment key={row.node.value}>
              {children(row.node, i)}
            </React.Fragment>
          ) : (
            <CascaderItem
              key={row.node.value}
              node={row.node}
              depth={row.depth}
              expanded={row.expanded}
              branch={row.branch}
              selectable={isSelectable(row.node)}
              selected={isSelected(row.node)}
              indeterminate={isIndeterminate(row.node)}
              {...getCascaderMoreProps(row.node, loadStates)}
              aria-setsize={row.setSize}
              aria-posinset={row.posInSet}
            />
          )
        )}
      </>
    )
  }

  return (
    <>
      {renderedItems.map((node, i) =>
        children ? (
          <React.Fragment key={node.value}>{children(node, i)}</React.Fragment>
        ) : (
          <CascaderItem
            key={node.value}
            node={node}
            showPath={showPath}
            branch={isBranch(node)}
            selectable={isSelectable(node)}
            selected={isSelected(node)}
            indeterminate={isIndeterminate(node)}
            {...getCascaderMoreProps(node, loadStates)}
            aria-setsize={renderedItems.length}
            aria-posinset={i + 1}
          />
        )
      )}
    </>
  )
}


const CascaderGroupContext = React.createContext(false)

const CASCADER_LABEL_CLASS = `text-muted-foreground text-xs py-1.5 ${CASCADER_ACTION_INSET_CLASS} block truncate`

const CASCADER_SEPARATOR_CLASS =
  "h-px bg-border my-1 mx-[calc(var(--cascader-list-pad,4px)*-1)]! shrink-0"

export interface CascaderGroupProps extends Omit<
  ComboboxPrimitive.Group.Props,
  "className"
> {
  className?: string
}

function CascaderGroup({ className, ...props }: CascaderGroupProps) {
  return (
    <CascaderGroupContext.Provider value={true}>
      <ComboboxPrimitive.Group
        data-slot="cascader-group"
        className={cn("flex flex-col", className)}
        {...props}
      />
    </CascaderGroupContext.Provider>
  )
}

export interface CascaderLabelProps extends Omit<
  ComboboxPrimitive.GroupLabel.Props,
  "className" | "style"
> {
  className?: string
  style?: React.CSSProperties
}

function CascaderGroupLabel({ className, ...props }: CascaderLabelProps) {
  return (
    <ComboboxPrimitive.GroupLabel
      data-slot="cascader-label"
      className={cn(CASCADER_LABEL_CLASS, className)}
      {...props}
    />
  )
}

function CascaderPlainLabel({ className, ...props }: CascaderLabelProps) {
  const defaultProps = {
    "data-slot": "cascader-label",
    className: cn(CASCADER_LABEL_CLASS, className),
  }

  return useRender({
    defaultTagName: "div",
    render: props.render,
    props: mergeProps<"div">(defaultProps, props),
  })
}

function CascaderLabel(props: CascaderLabelProps) {
  const grouped = React.useContext(CascaderGroupContext)
  return grouped ? (
    <CascaderGroupLabel {...props} />
  ) : (
    <CascaderPlainLabel {...props} />
  )
}

export interface CascaderSeparatorProps extends Omit<
  ComboboxPrimitive.Separator.Props,
  "className"
> {
  className?: string
}

function CascaderSeparator({ className, ...props }: CascaderSeparatorProps) {
  return (
    <ComboboxPrimitive.Separator
      data-slot="cascader-separator"
      role="presentation"
      aria-hidden="true"
      className={cn(CASCADER_SEPARATOR_CLASS, className)}
      {...props}
    />
  )
}

export {
  CascaderGroup,
  CascaderItem,
  CascaderItems,
  CascaderLabel,
  CascaderSeparator,
}