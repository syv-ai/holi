import { SaxesParser } from 'saxes'

export type DavElement = { component?: string; name: string; text: string; children: DavElement[] }

export function parseDav(
  xml: string,
  rootName: 'multistatus' | 'error' = 'multistatus',
): DavElement {
  const parser = new SaxesParser({ xmlns: true })
  const root: DavElement = { name: '', text: '', children: [] }
  const stack = [root]
  parser.on('opentag', (tag) => {
    if (stack.length > 64) throw new Error('Invalid DAV response')
    const item = {
      component: tag.attributes.name?.value,
      name: `${tag.uri}|${tag.local}`,
      text: '',
      children: [] as DavElement[],
    }
    stack.at(-1)!.children.push(item)
    stack.push(item)
  })
  parser.on('text', (text) => {
    stack.at(-1)!.text += text
  })
  parser.on('closetag', () => {
    stack.pop()
  })
  try {
    parser.write(xml).close()
  } catch {
    throw new Error('Invalid DAV response')
  }
  if (root.children[0]?.name !== `DAV:|${rootName}`) throw new Error('Invalid DAV response')
  return root.children[0]
}

export function davChild(node: DavElement, namespace: string, name: string) {
  return node.children.find((item) => item.name === `${namespace}|${name}`)
}

export function davDescendants(node: DavElement, namespace: string, name: string): DavElement[] {
  return [
    ...(node.name === `${namespace}|${name}` ? [node] : []),
    ...node.children.flatMap((item) => davDescendants(item, namespace, name)),
  ]
}

export function davProps(response: DavElement): DavElement[] {
  return response.children
    .filter((item) => item.name === 'DAV:|propstat')
    .filter((item) =>
      /^HTTP\/\S+\s+2\d\d(?:\s|$)/i.test(davChild(item, 'DAV:', 'status')?.text.trim() ?? ''),
    )
    .flatMap((item) => item.children.filter((entry) => entry.name === 'DAV:|prop'))
}

export function davHref(element: DavElement | undefined) {
  return element && davChild(element, 'DAV:', 'href')?.text.trim()
}
