export interface FilterRule {
  id: string
  type: 'rule'
  path: string[]
  operator: string
  value: unknown
  negated?: boolean
}

interface FilterGroupNode {
  id: string
  type: 'group'
  combinator: 'and' | 'or'
  rules: FilterNode[]
}

export type FilterNode = FilterRule | FilterGroupNode

export type FilterQuery = FilterGroupNode

export function emptyFilterQuery(): FilterQuery {
  return { id: 'root', type: 'group', combinator: 'and', rules: [] }
}

export function filterRule(input: {
  id: string
  path: string[]
  operator: string
  value?: unknown
}): FilterRule {
  return {
    id: input.id,
    type: 'rule',
    path: input.path,
    operator: input.operator,
    value: input.value,
  }
}
