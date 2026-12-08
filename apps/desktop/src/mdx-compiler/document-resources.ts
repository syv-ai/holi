type Node = Record<string, any>

export interface ResourceEdge {
  specifier: string
  binding: string
  line: number
  column: number
  kind: 'asset' | 'media'
}

const internalPrefix = 'holi:document-resource:'
const maxResourceEdges = 64
const resourceTags = new Set(['img', 'source', 'audio', 'video'])
const unsupportedResourceTags = new Set(['iframe', 'object', 'track', 'embed'])

export function compileDocumentResources(tree: Node, sourceOffset = 0): ResourceEdge[] {
  const edges: ResourceEdge[] = []
  const locals: string[] = []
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
  const fail = (node: Node, message: string): never => {
    throw Object.assign(new SyntaxError(message), { loc: node.loc })
  }
  const freshName = (index: number) => {
    let name = `__holiDocumentResource${index}`
    while (names.has(name)) name += '_'
    names.add(name)
    return name
  }
  const identifier = (name: string): Node => ({ type: 'Identifier', name })
  const add = (attribute: Node, specifier: string, kind: ResourceEdge['kind']): Node => {
    if (edges.length >= maxResourceEdges) fail(attribute, 'Document resource limit exceeded.')
    const index = edges.length
    const binding = `${internalPrefix}${index}`
    const local = freshName(index)
    locals.push(local)
    edges.push({
      specifier,
      binding,
      line: Math.max(1, (attribute.loc?.start?.line ?? 1) - sourceOffset),
      column: (attribute.loc?.start?.column ?? 0) + 1,
      kind,
    })
    return identifier(local)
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
  const expression = (attribute: Node, value: Node): void => {
    attribute.value = {
      type: 'JSXExpressionContainer',
      expression: value,
    }
  }
  const process = (opening: Node, context: string[]): void => {
    const tagNode = opening.name
    const tag =
      tagNode?.type === 'JSXIdentifier'
        ? tagNode.name
        : tagNode?.type === 'JSXMemberExpression' &&
            tagNode.object?.type === 'JSXIdentifier' &&
            tagNode.object.name === '_components' &&
            tagNode.property?.type === 'JSXIdentifier'
          ? tagNode.property.name
          : undefined
    if (unsupportedResourceTags.has(tag)) {
      const attrs = tag === 'object' ? new Set(['data']) : new Set(['src'])
      for (const attribute of opening.attributes ?? [])
        if (attrs.has(attribute.name?.name))
          fail(attribute, 'Resource attributes on this element are unsupported.')
      return
    }
    if (!resourceTags.has(tag)) return
    const attributes = opening.attributes ?? []
    if (attributes.some((attribute: Node) => attribute.type === 'JSXSpreadAttribute'))
      fail(opening, 'Spread attributes on document resources are unsupported.')
    const inMedia = context.includes('audio') || context.includes('video')
    const inPicture = context.includes('picture')
    for (const attribute of attributes) {
      const name = attribute.name?.name
      if (name === 'srcSet' || name === 'srcset') {
        if (tag === 'audio' || tag === 'video')
          fail(attribute, 'srcSet on audio and video elements is unsupported.')
        if (tag !== 'img' && !(tag === 'source' && inPicture && !inMedia))
          fail(attribute, 'srcSet requires an img or picture source.')
        if (!attribute.value) fail(attribute, 'Document srcSet values must be static strings.')
        const source = literal(attribute.value)
        if (source === undefined)
          fail(attribute, 'Computed document srcSet values are unsupported.')
        const candidates = source.split(',')
        if (candidates.length === 0) fail(attribute, 'Invalid document srcSet candidate.')
        const candidatesAst: Node[] = []
        let descriptorKind: 'x' | 'w' | undefined
        const densities = new Set<string>()
        const widths = new Set<string>()
        for (const candidate of candidates) {
          const parts = candidate.trim().split(/\s+/)
          if (!parts[0] || parts.length > 2 || !/^\S+$/.test(parts[0]))
            fail(attribute, 'Invalid document srcSet candidate.')
          const descriptor = parts[1] ?? ''
          let kind: 'x' | 'w' = 'x'
          if (descriptor) {
            if (/^(?:\d+(?:\.\d+)?|\.\d+)x$/.test(descriptor)) {
              const density = Number(descriptor.slice(0, -1))
              if (!Number.isFinite(density) || density <= 0)
                fail(attribute, 'Invalid document srcSet candidate.')
              kind = 'x'
              if (densities.has(String(density)))
                fail(attribute, 'Duplicate document srcSet density.')
              densities.add(String(density))
            } else if (/^[1-9]\d*w$/.test(descriptor)) {
              kind = 'w'
              if (widths.has(descriptor)) fail(attribute, 'Duplicate document srcSet width.')
              widths.add(descriptor)
            } else fail(attribute, 'Invalid document srcSet candidate.')
          }
          if (descriptorKind && descriptorKind !== kind)
            fail(attribute, 'Document srcSet candidates cannot mix descriptor types.')
          descriptorKind = kind
          if (kind === 'x' && !descriptor) {
            if (densities.has('1')) fail(attribute, 'Duplicate default document srcSet density.')
            densities.add('1')
          }
          const resource = add(attribute, parts[0]!, 'asset')
          const suffix = descriptor ? ` ${descriptor}` : ''
          candidatesAst.push({
            type: 'BinaryExpression',
            operator: '+',
            left: resource,
            right: { type: 'Literal', value: suffix, raw: JSON.stringify(suffix) },
          })
        }
        let joined = candidatesAst[0]!
        for (const candidate of candidatesAst.slice(1)) {
          joined = {
            type: 'BinaryExpression',
            operator: '+',
            left: joined,
            right: {
              type: 'BinaryExpression',
              operator: '+',
              left: { type: 'Literal', value: ', ', raw: JSON.stringify(', ') },
              right: candidate,
            },
          }
        }
        expression(attribute, joined)
      } else if (name === 'src' || (tag === 'video' && name === 'poster')) {
        if (!attribute.value) fail(attribute, 'Document resource sources must be static strings.')
        const source = literal(attribute.value)
        if (source === undefined)
          fail(attribute, 'Computed document resource sources are unsupported.')
        if (tag === 'source' && !inMedia && !inPicture)
          fail(attribute, 'source requires an audio, video, or picture parent.')
        if (tag === 'source' && inMedia && inPicture)
          fail(attribute, 'Ambiguous source resource context.')
        const kind =
          tag === 'video' && name === 'poster'
            ? 'asset'
            : tag === 'audio' || tag === 'video' || (tag === 'source' && inMedia)
              ? 'media'
              : 'asset'
        expression(attribute, add(attribute, source, kind))
      }
    }
  }
  const visit = (node: Node, ancestors: string[] = []): void => {
    if (!node || typeof node !== 'object') return
    const opening =
      node.type === 'JSXOpeningElement'
        ? node
        : node.type === 'JSXElement'
          ? node.openingElement
          : undefined
    if (opening) {
      const name = opening.name
      const tag =
        name?.type === 'JSXIdentifier'
          ? name.name
          : name?.type === 'JSXMemberExpression' &&
              name.object?.type === 'JSXIdentifier' &&
              name.object.name === '_components' &&
              name.property?.type === 'JSXIdentifier'
            ? name.property.name
            : undefined
      const context = [...ancestors, ...(typeof tag === 'string' ? [tag] : [])]
      process(opening, ancestors)
      for (const [key, value] of Object.entries(node)) {
        if (['loc', 'start', 'end', 'openingElement'].includes(key)) continue
        if (Array.isArray(value))
          value.forEach((child) => child && typeof child === 'object' && visit(child, context))
        else if (value && typeof value === 'object') visit(value, context)
      }
      return
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end'].includes(key)) continue
      if (Array.isArray(value))
        value.forEach((child) => child && typeof child === 'object' && visit(child, ancestors))
      else if (value && typeof value === 'object') visit(value, ancestors)
    }
  }
  visit(tree)
  const declarations = tree.body as Node[] | undefined
  if (declarations) {
    declarations.unshift(
      ...edges.map((edge, index) => ({
        type: 'ImportDeclaration',
        specifiers: [{ type: 'ImportDefaultSpecifier', local: identifier(locals[index]!) }],
        source: { type: 'Literal', value: edge.binding, raw: JSON.stringify(edge.binding) },
      })),
    )
  }
  return edges
}
