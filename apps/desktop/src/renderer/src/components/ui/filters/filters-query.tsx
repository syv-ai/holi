// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)
import type {
  FilterCombinator,
  FilterGroupNode,
  FilterIssue,
  FilterNode,
  FilterOperator,
  FilterQuery,
  FilterRule,
} from "@/components/ui/filters/filters-types"

export function isFilterRule<V>(node: FilterNode<V>): node is FilterRule<V> {
  return node.type === "rule"
}

export function isFilterGroup<V>(
  node: FilterNode<V>
): node is FilterGroupNode<V> {
  return node.type === "group"
}

export function createFilterRule<V = unknown>(input: {
  id: string
  path: string[]
  operator: string
  value?: V
  negated?: boolean
}): FilterRule<V> {
  const rule: FilterRule<V> = {
    id: input.id,
    type: "rule",
    path: input.path,
    operator: input.operator,
    value: input.value,
  }
  if (input.negated) rule.negated = true
  return rule
}

export function createFilterGroup<V = unknown>(input: {
  id: string
  combinator?: FilterCombinator
  rules?: FilterNode<V>[]
}): FilterGroupNode<V> {
  return {
    id: input.id,
    type: "group",
    combinator: input.combinator ?? "and",
    rules: input.rules ?? [],
  }
}

export function createFilterQuery<V = unknown>(
  rules: FilterNode<V>[] = [],
  combinator: FilterCombinator = "and",
  id = "root"
): FilterQuery<V> {
  return { id, type: "group", combinator, rules }
}

export function flattenFilterRules<V>(query: FilterQuery<V>): FilterRule<V>[] {
  const out: FilterRule<V>[] = []
  const walk = (node: FilterNode<V>) => {
    if (isFilterRule(node)) {
      out.push(node)
      return
    }
    for (const child of node.rules) walk(child)
  }
  walk(query)
  return out
}

export interface FilterCondition {
  path: string[]
  field: string
  operator: string
  values: unknown[]
  negated: boolean
}

export function isFilterRuleComplete<V>(rule: FilterRule<V>): boolean {
  return rule.operator !== ""
}

export function flattenFilterConditions<V>(
  query: FilterQuery<V>
): FilterCondition[] {
  return flattenFilterRules(query)
    .filter(isFilterRuleComplete)
    .map((rule) => ({
      path: rule.path,
      field: rule.path[0]!,
      operator: rule.operator,
      values:
        rule.value === undefined || rule.value === null
          ? []
          : Array.isArray(rule.value)
            ? (rule.value as unknown[])
            : [rule.value],
      negated: Boolean(rule.negated),
    }))
}

export function countFilterRules<V>(query: FilterQuery<V>): number {
  let count = 0
  const walk = (node: FilterNode<V>) => {
    if (isFilterRule(node)) {
      count += 1
      return
    }
    for (const child of node.rules) walk(child)
  }
  walk(query)
  return count
}

export function isFilterQueryEmpty<V>(query: FilterQuery<V>): boolean {
  return countFilterRules(query) === 0
}

export type FilterArityResolver<V> = (
  rule: FilterRule<V>
) => FilterOperator["arity"] | null

export type FilterValidateResolver<V> = (
  rule: FilterRule<V>
) => string | null | undefined | false

function isBlankFilterValue(value: unknown): boolean {
  return value === undefined || value === null || value === ""
}

function compareFilterBounds(from: unknown, to: unknown): number | null {
  if (typeof from === "number" && typeof to === "number") {
    return Number.isNaN(from) || Number.isNaN(to) ? null : from - to
  }
  if (from instanceof Date && to instanceof Date) {
    const a = from.getTime()
    const b = to.getTime()
    return Number.isNaN(a) || Number.isNaN(b) ? null : a - b
  }
  if (typeof from === "string" && typeof to === "string") {
    const a = Date.parse(from)
    const b = Date.parse(to)
    return Number.isNaN(a) || Number.isNaN(b) ? null : a - b
  }
  return null
}

export function collectFilterIssues<V>(
  query: FilterQuery<V>,
  arityOf: FilterArityResolver<V>,
  validateOf?: FilterValidateResolver<V>
): FilterIssue[] {
  const issues: FilterIssue[] = []

  const visit = (group: FilterGroupNode<V>, isRoot: boolean) => {
    if (!isRoot && group.rules.length === 0) {
      issues.push({
        nodeId: group.id,
        column: "group",
        reason: "empty-group",
      })
    }

    for (const child of group.rules) {
      if (isFilterGroup(child)) {
        visit(child, false)
        continue
      }
      const arity = arityOf(child)
      if (arity === null) continue

      if (!isFilterRuleComplete(child)) {
        issues.push({
          nodeId: child.id,
          column: "operator",
          reason: "missing-operator",
        })
        continue
      }

      if (arity === "none") continue

      const values =
        child.value === undefined || child.value === null
          ? []
          : Array.isArray(child.value)
            ? (child.value as unknown[])
            : [child.value]

      if (arity === "range") {
        if (
          values.length < 2 ||
          isBlankFilterValue(values[0]) ||
          isBlankFilterValue(values[1])
        ) {
          issues.push({
            nodeId: child.id,
            column: "value",
            reason: "incomplete-range",
          })
          continue
        }
        const order = compareFilterBounds(values[0], values[1])
        if (order !== null && order > 0) {
          issues.push({
            nodeId: child.id,
            column: "value",
            reason: "reversed-range",
          })
        }
        continue
      }

      if (values.length === 0 || values.every(isBlankFilterValue)) {
        issues.push({
          nodeId: child.id,
          column: "value",
          reason: "missing-value",
        })
        continue
      }

      const message = validateOf?.(child)
      if (message) {
        issues.push({
          nodeId: child.id,
          column: "value",
          reason: "custom",
          message,
        })
      }
    }
  }

  visit(query, true)
  return issues
}

export function findFilterNode<V>(
  query: FilterQuery<V>,
  id: string
): {
  node: FilterNode<V>
  parent: FilterGroupNode<V> | null
  index: number
} | null {
  if (query.id === id) return { node: query, parent: null, index: -1 }

  const walk = (
    group: FilterGroupNode<V>
  ): {
    node: FilterNode<V>
    parent: FilterGroupNode<V>
    index: number
  } | null => {
    for (let i = 0; i < group.rules.length; i++) {
      const child = group.rules[i]!
      if (child.id === id) return { node: child, parent: group, index: i }
      if (isFilterGroup(child)) {
        const found = walk(child)
        if (found) return found
      }
    }
    return null
  }

  return walk(query)
}

export function findFilterRule<V>(
  query: FilterQuery<V>,
  id: string
): FilterRule<V> | null {
  const found = findFilterNode(query, id)
  if (!found || !isFilterRule(found.node)) return null
  return found.node
}

function rewriteGroup<V>(
  group: FilterGroupNode<V>,
  shouldRewrite: (group: FilterGroupNode<V>) => boolean,
  transform: (group: FilterGroupNode<V>) => FilterGroupNode<V>
): FilterGroupNode<V> {
  if (shouldRewrite(group)) return transform(group)

  let changed = false
  const rules = group.rules.map((child) => {
    if (!isFilterGroup(child)) return child
    const next = rewriteGroup(child, shouldRewrite, transform)
    if (next !== child) changed = true
    return next
  })

  return changed ? { ...group, rules } : group
}

export function updateFilterRule<V>(
  query: FilterQuery<V>,
  id: string,
  updates: Partial<Omit<FilterRule<V>, "id" | "type">>
): FilterQuery<V> {
  return rewriteGroup(
    query,
    (group) =>
      group.rules.some((child) => child.id === id && isFilterRule(child)),
    (group) => ({
      ...group,
      rules: group.rules.map((child) =>
        child.id === id && isFilterRule(child)
          ? { ...child, ...updates }
          : child
      ),
    })
  ) as FilterQuery<V>
}

export function removeFilterNode<V>(
  query: FilterQuery<V>,
  id: string
): FilterQuery<V> {
  const prune = (group: FilterGroupNode<V>): FilterGroupNode<V> => {
    let changed = false
    const rules: FilterNode<V>[] = []

    for (const child of group.rules) {
      if (child.id === id) {
        changed = true
        continue
      }
      if (isFilterGroup(child)) {
        const next = prune(child)
        if (next !== child) changed = true
        if (next.rules.length === 0) continue
        rules.push(next)
        continue
      }
      rules.push(child)
    }

    return changed ? { ...group, rules } : group
  }

  return prune(query) as FilterQuery<V>
}

export function insertFilterNode<V>(
  query: FilterQuery<V>,
  node: FilterNode<V>,
  parentId?: string,
  index?: number
): FilterQuery<V> {
  const targetId = parentId ?? query.id
  return rewriteGroup(
    query,
    (group) => group.id === targetId,
    (group) => {
      const rules = [...group.rules]
      const at =
        index === undefined
          ? rules.length
          : Math.max(0, Math.min(index, rules.length))
      rules.splice(at, 0, node)
      return { ...group, rules }
    }
  ) as FilterQuery<V>
}

function cloneFilterNode<V>(
  node: FilterNode<V>,
  nextId: () => string
): FilterNode<V> {
  return isFilterRule(node)
    ? { ...node, id: nextId() }
    : {
        ...node,
        id: nextId(),
        rules: node.rules.map((child) => cloneFilterNode(child, nextId)),
      }
}

export function duplicateFilterNode<V>(
  query: FilterQuery<V>,
  id: string,
  nextId: () => string
): FilterQuery<V> {
  const found = findFilterNode(query, id)
  if (!found || !found.parent) return query

  return insertFilterNode(
    query,
    cloneFilterNode(found.node, nextId),
    found.parent.id,
    found.index + 1
  )
}

export function setFilterCombinator<V>(
  query: FilterQuery<V>,
  groupId: string,
  combinator: FilterCombinator
): FilterQuery<V> {
  return rewriteGroup(
    query,
    (group) => group.id === groupId,
    (group) =>
      group.combinator === combinator ? group : { ...group, combinator }
  ) as FilterQuery<V>
}

export function toggleFilterCombinator<V>(
  query: FilterQuery<V>,
  groupId: string
): FilterQuery<V> {
  const found = findFilterNode(query, groupId)
  if (!found || !isFilterGroup(found.node)) return query
  return setFilterCombinator(
    query,
    groupId,
    found.node.combinator === "and" ? "or" : "and"
  )
}

export function moveFilterNode<V>(
  query: FilterQuery<V>,
  id: string,
  delta: number
): FilterQuery<V> {
  const found = findFilterNode(query, id)
  if (!found || !found.parent) return query

  const from = found.index
  const to = from + delta
  if (to < 0 || to >= found.parent.rules.length || delta === 0) return query

  return rewriteGroup(
    query,
    (group) => group.id === found.parent!.id,
    (group) => {
      const rules = [...group.rules]
      const [moved] = rules.splice(from, 1)
      rules.splice(to, 0, moved!)
      return { ...group, rules }
    }
  ) as FilterQuery<V>
}

function containsFilterNode<V>(node: FilterNode<V>, id: string): boolean {
  if (node.id === id) return true
  if (isFilterRule(node)) return false
  return node.rules.some((child) => containsFilterNode(child, id))
}

function detachFilterNode<V>(
  group: FilterGroupNode<V>,
  id: string
): FilterGroupNode<V> {
  let changed = false
  const rules: FilterNode<V>[] = []

  for (const child of group.rules) {
    if (child.id === id) {
      changed = true
      continue
    }
    if (isFilterGroup(child)) {
      const next = detachFilterNode(child, id)
      if (next !== child) changed = true
      rules.push(next)
      continue
    }
    rules.push(child)
  }

  return changed ? { ...group, rules } : group
}

export function moveFilterNodeTo<V>(
  query: FilterQuery<V>,
  id: string,
  parentId: string,
  index: number
): FilterQuery<V> {
  const found = findFilterNode(query, id)
  if (!found || !found.parent) return query
  if (containsFilterNode(found.node, parentId)) return query

  const destination = findFilterNode(query, parentId)
  if (!destination || !isFilterGroup(destination.node)) return query

  const sameParent = found.parent.id === parentId
  const target = sameParent && found.index < index ? index - 1 : index
  if (sameParent && target === found.index) return query

  return insertFilterNode(
    detachFilterNode(query, id),
    found.node,
    parentId,
    target
  )
}

export function copyFilterNodeTo<V>(
  query: FilterQuery<V>,
  id: string,
  parentId: string,
  index: number,
  nextId: () => string
): FilterQuery<V> {
  const found = findFilterNode(query, id)
  if (!found || !found.parent) return query

  const destination = findFilterNode(query, parentId)
  if (!destination || !isFilterGroup(destination.node)) return query

  return insertFilterNode(
    query,
    cloneFilterNode(found.node, nextId),
    parentId,
    index
  )
}

export function wrapFilterNodeInGroup<V>(
  query: FilterQuery<V>,
  id: string,
  groupId: string,
  combinator: FilterCombinator = "or"
): FilterQuery<V> {
  const found = findFilterNode(query, id)
  if (!found || !found.parent) return query

  return rewriteGroup(
    query,
    (group) => group.id === found.parent!.id,
    (group) => ({
      ...group,
      rules: group.rules.map((child) =>
        child.id === id
          ? createFilterGroup<V>({ id: groupId, combinator, rules: [child] })
          : child
      ),
    })
  ) as FilterQuery<V>
}

export function unwrapFilterGroup<V>(
  query: FilterQuery<V>,
  groupId: string
): FilterQuery<V> {
  if (query.id === groupId) return query
  const found = findFilterNode(query, groupId)
  if (!found || !found.parent || !isFilterGroup(found.node)) return query

  const dissolved = found.node
  return rewriteGroup(
    query,
    (group) => group.id === found.parent!.id,
    (group) => {
      const rules = [...group.rules]
      rules.splice(found.index, 1, ...dissolved.rules)
      return { ...group, rules }
    }
  ) as FilterQuery<V>
}

export function clearFilterQuery<V>(query: FilterQuery<V>): FilterQuery<V> {
  return query.rules.length === 0 ? query : { ...query, rules: [] }
}

export function pruneFilterQuery<V>(query: FilterQuery<V>): FilterQuery<V> {
  const prune = (node: FilterNode<V>): FilterNode<V> | null => {
    if (isFilterRule(node)) return node

    const rules: FilterNode<V>[] = []
    for (const child of node.rules) {
      const next = prune(child)
      if (next) rules.push(next)
    }

    if (rules.length === 0) return null
    if (rules.length === 1 && isFilterGroup(rules[0]!)) return rules[0]
    return { ...node, rules }
  }

  const rules: FilterNode<V>[] = []
  for (const child of query.rules) {
    const next = prune(child)
    if (next) rules.push(next)
  }
  return { ...query, rules }
}