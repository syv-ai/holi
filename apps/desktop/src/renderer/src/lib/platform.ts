export function stampPlatform(): void {
  if (navigator.userAgent.includes('Mac')) document.documentElement.dataset.platform = 'mac'
}

export function isMac(): boolean {
  return document.documentElement.dataset.platform === 'mac'
}

export function fileManagerName(): string {
  if (isMac()) return 'Finder'
  if (navigator.userAgent.includes('Windows')) return 'Explorer'
  return 'file manager'
}
