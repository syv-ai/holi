function splitName(path: string): { dir: string; stem: string; ext: string } {
  const slash = path.lastIndexOf('/')
  const base = path.slice(slash + 1)
  const dir = slash === -1 ? '' : path.slice(0, slash)
  const localExt = /\.local\.[^.]+$/.exec(base)
  const leadingLocal = localExt?.index === 0
  const dot = leadingLocal ? base.lastIndexOf('.') : (localExt?.index ?? base.lastIndexOf('.'))
  const stem = leadingLocal ? `${base.slice(0, dot)}.` : dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  return { dir, stem, ext }
}

export const freeCopyPath = (taken: (p: string) => boolean, path: string): string => {
  if (!taken(path)) return path
  const { dir, stem, ext } = splitName(path)
  for (let n = 1; n < 1000; n++) {
    const name = `${stem}${n === 1 ? ' copy' : ` copy ${n}`}${ext}`
    const candidate = dir ? `${dir}/${name}` : name
    if (!taken(candidate)) return candidate
  }
  return path
}

export const numberedPath = (path: string, n: number): string => {
  if (n <= 1) return path
  const { dir, stem, ext } = splitName(path)
  const name = `${stem} ${n}${ext}`
  return dir ? `${dir}/${name}` : name
}
