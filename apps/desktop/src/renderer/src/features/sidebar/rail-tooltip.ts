import { isMac } from '@/lib/platform'
import { shortcutCaps } from '@/lib/shortcuts'

export function railLabel(title: string, status: string | undefined): string {
  return status === undefined ? title : `${title}, ${status}`
}

export function railTooltip(title: string, status: string | undefined, shortcutId?: string) {
  return {
    title,
    shortcut: shortcutId === undefined ? undefined : shortcutCaps(shortcutId, isMac()),
    body: status,
    'aria-label': railLabel(title, status),
    hidden: false,
  }
}
