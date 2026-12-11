import { orderChildren } from './tree-order'

export const ROOT_ID = '__root__'

export interface TreeItemData {
  name: string
  isFolder: boolean
  isDocument: boolean
  children: string[]
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function buildTreeData(
  paths: string[],
  folders: string[] = [],
  isDocument: (folder: string, has: (path: string) => boolean) => boolean = () => false,
  order: Readonly<Record<string, readonly string[]>> = {},
): Record<string, TreeItemData> {
  const root: TreeItemData = { name: '', isFolder: true, isDocument: false, children: [] }
  const present = new Set(paths)
  const has = (path: string) => present.has(path)
  const data: Record<string, TreeItemData> = { [ROOT_ID]: root }

  const ensureFolder = (path: string): TreeItemData => {
    const existing = data[path]
    if (existing) return existing
    const node: TreeItemData = {
      name: baseName(path),
      isFolder: true,
      isDocument: isDocument(path, has),
      children: [],
    }
    data[path] = node
    const slash = path.lastIndexOf('/')
    const parent = slash === -1 ? root : ensureFolder(path.slice(0, slash))
    parent.children.push(path)
    return node
  }

  for (const folder of folders) ensureFolder(folder)

  for (const path of paths) {
    const slash = path.lastIndexOf('/')
    const parent = slash === -1 ? root : ensureFolder(path.slice(0, slash))
    data[path] = { name: path.slice(slash + 1), isFolder: false, isDocument: false, children: [] }
    parent.children.push(path)
  }

  const nameOf = (id: string): string => data[id]?.name ?? ''

  const rank = (id: string) => (data[id]?.isFolder && !data[id]?.isDocument ? 0 : 1)
  const byDefault = (a: string, b: string) =>
    rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b))
  for (const [id, item] of Object.entries(data)) {
    item.children = orderChildren(item.children, order[id === ROOT_ID ? '' : id], byDefault)
  }

  return data
}
