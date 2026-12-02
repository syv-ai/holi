import { isMac } from '@/lib/platform'
import { shortcutCaps } from '@/lib/shortcuts'

/** A rail button's accessible name: its title and, when it has one, its status. */
export function railLabel(title: string, status: string | undefined): string {
  return status === undefined ? title : `${title}, ${status}`
}

/**
 * A rail button's rich tooltip (`TooltipContent`'s `title` form): its title,
 * the key that runs it from the shortcut table, and its status line, with the
 * accessible name as what a screen reader announces. Always shown: on the rail
 * the button's own label is hidden.
 */
export function railTooltip(title: string, status: string | undefined, shortcutId?: string) {
  return {
    title,
    shortcut: shortcutId === undefined ? undefined : shortcutCaps(shortcutId, isMac()),
    body: status,
    'aria-label': railLabel(title, status),
    hidden: false,
  }
}
