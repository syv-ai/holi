import { isMac } from '@/lib/platform'
import { shortcutCaps, SHORTCUTS, type Shortcut } from '@/lib/shortcuts'

export function railLabel(title: string, status: string | undefined): string {
  return status === undefined ? title : `${title}, ${status}`
}

export function railTooltip(
  title: string,
  status: string | undefined,
  shortcutId?: string,
  table: readonly Shortcut[] = SHORTCUTS,
) {
  return {
    title,
    shortcut: shortcutId === undefined ? undefined : shortcutCaps(shortcutId, isMac(), table),
    body: status,
    'aria-label': railLabel(title, status),
    hidden: false,
  }
}
