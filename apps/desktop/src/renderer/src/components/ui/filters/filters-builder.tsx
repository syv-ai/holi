"use client"
// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)

import * as React from "react"
import {
  Cascader,
  CascaderEmpty,
  CascaderList,
  CascaderPanel,
  CascaderStatus,
} from "@/components/ui/cascader/cascader"
import { CascaderFooter } from "@/components/ui/cascader/cascader-footer"
import {
  CascaderBreadcrumb,
  CascaderInput,
  CascaderNav,
} from "@/components/ui/cascader/cascader-nav"
import type {
  CascaderActionItem,
  CascaderLabels,
  CascaderNode,
} from "@/components/ui/cascader/cascader-types"
import { CascaderVirtualItems } from "@/components/ui/cascader/cascader-virtual"
import {
  filterControlSizes,
  filterReadOnlyProps,
  useFilterActions,
  useFilterFocusStore,
  useFilterState,
} from "@/components/ui/filters/filters-context"
import {
  FILTER_FIELD_PICKER_CLASS,
  getFilterField,
  getFilterFieldCount,
  joinFilterPath,
  splitFilterPath,
} from "@/components/ui/filters/filters-lib"
import { getDefaultFilterOperator } from "@/components/ui/filters/filters-operators"
import type { FilterField } from "@/components/ui/filters/filters-types"

import { cn } from "@/lib/cn"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ListFilterPlusIcon } from "lucide-react"

function toCascaderNodes<V, O>(
  fields: readonly FilterField<V, O>[],
  parentPath: string[] = []
): CascaderNode<FilterField<V, O>>[] {
  return fields.map((field) => {
    const path = [...parentPath, field.id]
    const node: CascaderNode<FilterField<V, O>> = {
      value: joinFilterPath(path),
      label: field.label,
      icon: field.icon,
      description: field.description,
      keywords: field.keywords,
      disabled: field.disabled,
      data: field,
    }
    if (field.fields?.length) {
      node.children = toCascaderNodes(field.fields, path)
      node.count = getFilterFieldCount(field)
    }
    return node
  })
}

export interface FilterFieldPickerProps {
  path: string[]
  onPathChange: (path: string[]) => void
  query: string
  onQueryChange: (query: string) => void
  onSelect: (path: string[], defaultOperator: string | null) => void
  maxHeight?: number
  labels?: Partial<CascaderLabels>
  actions?: CascaderActionItem[]
}

export function FilterFieldPicker<V, O>({
  path,
  onPathChange,
  query,
  onQueryChange,
  onSelect,
  maxHeight = 260,
  labels: labelsProp,
  actions: actionItems,
}: FilterFieldPickerProps) {
  const actions = useFilterActions<V, O>()

  const items = React.useMemo(
    () => toCascaderNodes(actions.index.roots),
    [actions.index]
  )

  const cascaderLabels = React.useMemo<Partial<CascaderLabels>>(
    () => ({
      search: actions.labels.searchFields,
      back: actions.labels.back,
      empty: actions.labels.empty,
      pathSeparator: actions.labels.pathSeparator.trim() || "/",
      itemCount: actions.labels.itemCount,
      branchAffordance: actions.labels.branchAffordance,
      rootLevel: actions.labels.fieldsLabel,
      panelLabel: actions.labels.fieldsLabel,
      resultsAnnouncement: actions.labels.resultsAnnouncement,
      actionsLabel: actions.labels.actionsLabel,
      ...labelsProp,
    }),
    [actions.labels, labelsProp]
  )

  return (
    <Cascader
      inline
      open
      onOpenChange={() => {}}
      items={items}
      searchScope="deep"
      indicator={false}
      path={path}
      onPathChange={onPathChange}
      inputValue={query}
      onInputValueChange={onQueryChange}
      value=""
      onValueChange={(value) => {
        const nextPath = splitFilterPath(value)
        const field = getFilterField(actions.index, nextPath)
        if (!field) return
        onSelect(
          nextPath,
          getDefaultFilterOperator(field, actions.resolveOperators(field))
        )
      }}
      labels={cascaderLabels}
      actions={actionItems}
      maxHeight={maxHeight}
    >
      <CascaderPanel>
        <CascaderNav>
          <CascaderInput placeholder={actions.labels.searchFields} />
        </CascaderNav>
        <CascaderBreadcrumb />
        <CascaderEmpty />
        <CascaderList>
          {
}
          <CascaderVirtualItems />
        </CascaderList>
        <CascaderFooter />
        <CascaderStatus />
      </CascaderPanel>
    </Cascader>
  )
}

function FieldStep<V, O>() {
  const actions = useFilterActions<V, O>()
  const { draft } = useFilterState<V>()

  return (
    <FilterFieldPicker<V, O>
      path={draft?.cascaderPath ?? []}
      onPathChange={(next) =>
        actions.dispatchDraft({ type: "setCascaderPath", path: next })
      }
      query={draft?.query ?? ""}
      onQueryChange={(query) =>
        actions.dispatchDraft({ type: "setQuery", query })
      }
      onSelect={(path, defaultOperator) =>
        actions.dispatchDraft({ type: "selectField", path, defaultOperator })
      }
    />
  )
}

export interface FiltersBuilderProps {
  trigger?: React.ReactNode
  className?: string
}

export function FiltersBuilder<V, O>({
  trigger,
  className,
}: FiltersBuilderProps) {
  const actions = useFilterActions<V, O>()
  const sizes = filterControlSizes(actions)
  const { draft, ruleCount } = useFilterState<V>()
  const focusStore = useFilterFocusStore()
  const open = draft !== null && draft.ruleId === null
  const committing =
    draft !== null && draft.ruleId === null && draft.status === "ready"
  const [instantExit, setInstantExit] = React.useState(false)
  if (committing && !instantExit) setInstantExit(true)
  else if (open && !committing && instantExit) setInstantExit(false)
  const compact = ruleCount > 0

  const handoffRef = React.useRef(false)
  React.useEffect(() => {
    if (!open) return
    handoffRef.current = false
    return focusStore.subscribe(() => {
      if (focusStore.getSnapshot().autoOpen) handoffRef.current = true
    })
  }, [focusStore, open])

  const onCloseAutoFocus = (event: Event) => {
    if (!handoffRef.current) return
    handoffRef.current = false
    event.preventDefault()
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) actions.closeDraft()
        else actions.openCreate()
      }}
    >
      <PopoverTrigger
        asChild
        disabled={actions.disabled}
        {...filterReadOnlyProps(actions)}
      >
        {trigger ? (
          (trigger as React.ReactElement)
        ) : (
          <Button
            variant="outline"
            size={compact ? sizes.icon : sizes.button}
            aria-label={compact ? actions.labels.addFilter : undefined}
            className="transition-[color,background-color,border-color,box-shadow]"
          >
            { }
            <ListFilterPlusIcon
            />
            {compact ? null : actions.labels.addFilter}
          </Button>
        )}
      </PopoverTrigger>
      {
}
      <PopoverContent
        align="start"
        onCloseAutoFocus={onCloseAutoFocus}
        className={cn(
          FILTER_FIELD_PICKER_CLASS,
          instantExit &&
            cn(
              "data-ending-style:animate-none data-ending-style:transition-none",
              "data-[state=closed]:animate-none data-[state=closed]:transition-none"
            ),
          actions.fieldPickerClassName,
          className
        )}
      >
        <FieldStep<V, O> />
      </PopoverContent>
    </Popover>
  )
}

export { toCascaderNodes }