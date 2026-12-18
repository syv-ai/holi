export interface LinkPreview {
  url: string
  title?: string
  description?: string
  image?: string
  siteName?: string
  icon?: string
}

export function isWebUrl(s: string): boolean {
  if (!/^https?:\/\//i.test(s)) return false
  try {
    new URL(s)
    return true
  } catch {
    return false
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}
