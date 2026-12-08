type Node = Record<string, any>

export interface ResourceEdge {
  specifier: string
  binding: string
  line: number
  column: number
  kind: 'media'
}

const internalPrefix = 'holi:document-resource:'
const resourceTags = new Set(['img', 'source', 'audio', 'video'])
const resourceAttributes = new Set(['src', 'poster'])

export function compileDocumentResources(tree: Node, sourceOffset = 0): ResourceEdge[] {
  const edges: ResourceEdge[] = []
  let count = 0
  const visit = (node: Node): void => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'JSXOpeningElement' && resourceTags.has(node.name?.name)) {
      if (node.attributes?.some((attribute: Node) => attribute.type === 'JSXSpreadAttribute'))
        throw Object.assign(
          new SyntaxError('Spread attributes on document media are unsupported.'),
          {
            loc: node.loc,
          },
        )
      for (const attribute of node.attributes ?? []) {
        if (!resourceAttributes.has(attribute.name?.name)) continue
        const value = attribute.value
        const literal =
          value?.type === 'Literal'
            ? value.value
            : value?.type === 'JSXExpressionContainer' && value.expression?.type === 'Literal'
              ? value.expression.value
              : undefined
        if (typeof literal !== 'string') {
          if (value)
            throw Object.assign(
              new SyntaxError('Computed document media sources are unsupported.'),
              { loc: attribute.loc },
            )
          continue
        }
        edges.push(addImport(attribute, literal, count++))
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end'].includes(key)) continue
      if (Array.isArray(value))
        value.forEach((child) => child && typeof child === 'object' && visit(child))
      else if (value && typeof value === 'object') visit(value as Node)
    }
  }
  visit(tree)
  const imports = edges.map((edge) => ({
    type: 'ImportDeclaration',
    specifiers: [
      {
        type: 'ImportDefaultSpecifier',
        local: { type: 'Identifier', name: `resource${edge.binding.slice(internalPrefix.length)}` },
      },
    ],
    source: { type: 'Literal', value: edge.binding, raw: JSON.stringify(edge.binding) },
  }))
  tree.body.unshift(...imports)
  return edges.map((edge) => ({ ...edge, line: Math.max(1, edge.line - sourceOffset) }))
}

function addImport(attribute: Node, specifier: string, index: number): ResourceEdge {
  if (index >= 500) throw new Error('Document media resource limit exceeded.')
  const binding = `${internalPrefix}${index}`
  const identifier = { type: 'Identifier', name: `resource${index}` }
  const original = attribute.value
  attribute.value =
    original.type === 'JSXExpressionContainer'
      ? { ...original, expression: identifier }
      : { type: 'JSXExpressionContainer', expression: identifier }
  return {
    specifier,
    binding,
    line: attribute.loc?.start?.line ?? 1,
    column: (attribute.loc?.start?.column ?? 0) + 1,
    kind: 'media',
  }
}
