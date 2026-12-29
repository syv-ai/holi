import { SaxesParser } from 'saxes'
import { URL } from 'node:url'
import { DiscoveryError, request } from './http'

const propfind =
  '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:prop><d:current-user-principal/><c:calendar-home-set/><a:addressbook-home-set/></d:prop></d:propfind>'

type Element = { name: string; text: string; children: Element[] }
function parse(xml: string): Element {
  const parser = new SaxesParser({ xmlns: true })
  const root: Element = { name: '', text: '', children: [] }
  const stack = [root]
  parser.on('opentag', (tag) => {
    const namespace =
      tag.local === 'calendar-home-set'
        ? 'urn:ietf:params:xml:ns:caldav'
        : tag.local === 'addressbook-home-set'
          ? 'urn:ietf:params:xml:ns:carddav'
          : 'DAV:'
    const item = {
      name: tag.uri === namespace ? tag.local : '',
      text: '',
      children: [] as Element[],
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
    throw new DiscoveryError('invalid-response')
  }
  return root
}
function child(node: Element, name: string): Element | undefined {
  return node.children.find((item) => item.name === name)
}
function descendant(node: Element, name: string): Element | undefined {
  if (node.name === name) return node
  for (const item of node.children) {
    const found = descendant(item, name)
    if (found) return found
  }
  return undefined
}
function href(node: Element | undefined): string | undefined {
  return node && child(node, 'href')?.text.trim()
}
function successfulProps(response: Element | undefined): Element[] {
  return (response?.children ?? [])
    .filter((item) => item.name === 'propstat')
    .filter((item) => {
      const status = child(item, 'status')?.text ?? ''
      return /^HTTP\/[\d.]+\s+2\d\d(?:\s|$)/i.test(status.trim())
    })
    .flatMap((item) => item.children.filter((entry) => entry.name === 'prop'))
}
function location(base: URL, path: string): URL {
  let result: URL
  try {
    result = new URL(path, base)
  } catch {
    throw new DiscoveryError('invalid-response')
  }
  if (
    result.origin !== base.origin ||
    result.protocol !== 'https:' ||
    result.username ||
    result.password
  )
    throw new DiscoveryError('unsafe-redirect')
  return result
}
export async function discoverDav(
  start: URL,
  username: string,
  password: string,
  signal: AbortSignal,
  kind: 'calendar' | 'contacts',
): Promise<URL> {
  const first = await request(start, username, password, signal, 'PROPFIND', propfind)
  const root = parse(first.body)
  const response = descendant(root, 'response')
  if (!response) throw new DiscoveryError('invalid-response')
  const props = successfulProps(response)
  if (!props.length) throw new DiscoveryError('missing')
  const setName = kind === 'calendar' ? 'calendar-home-set' : 'addressbook-home-set'
  const direct = props.map((prop) => href(child(prop, setName))).find(Boolean)
  if (direct) return location(first.url, direct)
  const principal = props.map((prop) => href(child(prop, 'current-user-principal'))).find(Boolean)
  if (!principal) throw new DiscoveryError('missing')
  const principalUrl = location(first.url, principal)
  const result = await request(principalUrl, username, password, signal, 'PROPFIND', propfind)
  const principalRoot = parse(result.body)
  const principalResponse = descendant(principalRoot, 'response')
  const principalProps = successfulProps(principalResponse)
  const path = principalProps.map((prop) => href(child(prop, setName))).find(Boolean)
  if (!path) throw new DiscoveryError('invalid-response')
  return location(result.url, path)
}
