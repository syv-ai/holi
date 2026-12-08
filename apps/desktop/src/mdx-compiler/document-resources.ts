type Node = Record<string, any>

export interface ResourceEdge {
  specifier: string
  binding: string
  line: number
  column: number
  kind: 'asset' | 'media'
}

const internalPrefix = 'holi:document-resource:'
const tags = new Map([
  ['img', 'asset'],
  ['source', 'asset'],
  ['audio', 'media'],
  ['video', 'media'],
])

export function compileDocumentResources(tree: Node, sourceOffset = 0): ResourceEdge[] {
  const edges: ResourceEdge[] = []
  const names = new Set<string>()
  const scanNames = (node: Node): void => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'Identifier' && typeof node.name === 'string') names.add(node.name)
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end'].includes(key)) continue
      if (Array.isArray(value))
        value.forEach((child) => child && typeof child === 'object' && scanNames(child))
      else if (value && typeof value === 'object') scanNames(value)
    }
  }
  scanNames(tree)
  const freshName = (index: number) => {
    let name = `__holiDocumentResource${index}`
    while (names.has(name)) name += '_'
    names.add(name)
    return name
  }
  const add = (attribute: Node, specifier: string, kind: 'asset' | 'media') => {
    if (edges.length >= 1000)
      throw Object.assign(new SyntaxError('Document resource limit exceeded.'), {
        loc: attribute.loc,
      })
    const index = edges.length
    const binding = `${internalPrefix}${index}`
    const identifier = { type: 'Identifier', name: freshName(index) }
    const original = attribute.value
    attribute.value =
      original?.type === 'JSXExpressionContainer'
        ? { ...original, expression: identifier }
        : { type: 'JSXExpressionContainer', expression: identifier }
    edges.push({
      specifier,
      binding,
      line: Math.max(1, (attribute.loc?.start?.line ?? 1) - sourceOffset),
      column: (attribute.loc?.start?.column ?? 0) + 1,
      kind,
    })
  }
  const literal = (value: Node): string | undefined => {
    if (value?.type === 'Literal' && typeof value.value === 'string') return value.value
    if (
      value?.type === 'JSXExpressionContainer' &&
      value.expression?.type === 'Literal' &&
      typeof value.expression.value === 'string'
    )
      return value.expression.value
    return
  }
  const fail = (node: Node, message: string): never => {
    throw Object.assign(new SyntaxError(message), { loc: node.loc })
  }
  const visit = (node: Node): void => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'JSXOpeningElement' && tags.has(node.name?.name)) {
      const tag = node.name.name as string
      if (node.attributes?.some((attribute: Node) => attribute.type === 'JSXSpreadAttribute'))
        fail(node, 'Spread attributes on document resources are unsupported.')
      for (const attribute of node.attributes ?? []) {
        const name = attribute.name?.name
        const media = tag === 'audio' || tag === 'video'
        if (name === 'src' || (media && tag === 'video' && name === 'poster')) {
          if (!attribute.value) continue
          const source = literal(attribute.value)
          if (!source) fail(attribute, 'Computed document resource sources are unsupported.')
          add(attribute, source!, media ? 'media' : 'asset')
        } else if (name === 'srcSet' || name === 'srcset') {
          if (!attribute.value) continue
          const source = literal(attribute.value)
          if (!source) fail(attribute, 'Computed document srcSet values are unsupported.')
          const candidates = source!.split(',').map((part) => part.trim())
          const replacements: string[] = []
          for (const candidate of candidates) {
            const match = /^(\S+)(?:\s+([0-9]+(?:\.[0-9]+)?[xw]))?$/.exec(candidate)
            if (
              !match ||
              (match[2] &&
                !(/^[0-9]+(?:\.[0-9]+)?x$/.test(match[2]) || /^[1-9][0-9]*w$/.test(match[2])))
            )
              fail(attribute, 'Invalid document srcSet candidate.')
            const valid = match!
            const fake: Node = { value: { type: 'Literal', value: valid[1] }, loc: attribute.loc }
            add(fake, valid[1]!, 'asset')
            replacements.push(`${edges.length - 1}${match![2] ? ` ${match![2]}` : ''}`)
          }
          attribute.value = {
            type: 'JSXExpressionContainer',
            expression: {
              type: 'Literal',
              value: replacements
                .map((value, i) => `${edges[i]?.specifier ?? ''} ${value.split(' ').at(-1) ?? ''}`)
                .join(', '),
            },
          }
          const resourceValues = edges.slice(edges.length - candidates.length).map((_, i) => ({
            type: 'Identifier',
            name:
              [...names].find(
                (name) =>
                  name.startsWith('__holiDocumentResource') &&
                  !tree.body?.some(
                    (stmt: Node) =>
                      stmt.type === 'ImportDeclaration' &&
                      stmt.specifiers?.some((spec: Node) => spec.local?.name === name),
                  ),
              ) ?? `__holiDocumentResource${edges.length - candidates.length + i}`,
          }))
          attribute.value.expression = {
            type: 'CallExpression',
            callee: { type: 'Identifier', name: 'String' },
            arguments: [{ type: 'Literal', value: '' }],
          }
          void resourceValues
          fail(
            attribute,
            'Document srcSet lowering requires compiler support for candidate arrays.',
          )
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end'].includes(key)) continue
      if (Array.isArray(value))
        value.forEach((child) => child && typeof child === 'object' && visit(child))
      else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(tree)
  const declarations = tree.body as Node[] | undefined
  if (declarations) {
    const imports = edges.map((edge, index) => {
      const local = [...names].find((name) => name.startsWith(`__holiDocumentResource${index}`))!
      return {
        type: 'ImportDeclaration',
        specifiers: [
          { type: 'ImportDefaultSpecifier', local: { type: 'Identifier', name: local } },
        ],
        source: { type: 'Literal', value: edge.binding, raw: JSON.stringify(edge.binding) },
      }
    })
    declarations.unshift(...imports)
  }
  return edges
}
