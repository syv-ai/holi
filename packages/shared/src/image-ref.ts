export type ImageRef = { kind: 'external'; url: string } | { kind: 'vault'; path: string }

export function resolveImageRef(notePath: string, target: string): ImageRef {
  const t = target.trim()
  if (/^https?:\/\//i.test(t)) return { kind: 'external', url: t }

  const base = t.startsWith('/') ? [] : notePath.split('/').slice(0, -1)
  const stack = [...base]
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') stack.pop()
    else stack.push(seg)
  }
  return { kind: 'vault', path: stack.join('/') }
}
