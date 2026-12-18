const SPELLED: Readonly<Record<string, string>> = { æ: 'ae', ø: 'oe', å: 'aa', ß: 'ss' }

export function fileSlug(
  title: string,
  { max = 60, fallback }: { max?: number; fallback: string },
): string {
  const slug = title
    .toLowerCase()
    .replace(/[æøåß]/g, (c) => SPELLED[c]!)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const cut =
    slug.length <= max ? slug : slug.slice(0, max + 1).replace(/-[^-]*$/, '') || slug.slice(0, max)
  const tidy = cut.replace(/-+$/, '')
  return tidy === '' ? fallback : tidy
}
