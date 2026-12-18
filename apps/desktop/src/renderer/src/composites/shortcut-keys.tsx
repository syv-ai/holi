import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { isMac } from '@/lib/platform'

const APPLE_KEYS: Record<string, string> = {
  mod: '⌘',
  alt: '⌥',
  shift: '⇧',
}

const OTHER_KEYS: Record<string, string> = {
  mod: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
}

export function useShortcutLabel(keys: readonly string[]) {
  const apple = isMac()
  const names = apple ? APPLE_KEYS : OTHER_KEYS

  return keys.map((key) => names[key] ?? key).join(apple ? '' : '+')
}

export function ShortcutKeys({ keys }: { keys: readonly string[] }) {
  const names = isMac() ? APPLE_KEYS : OTHER_KEYS

  return (
    <KbdGroup>
      {keys.map((key) => (
        <Kbd key={key}>{names[key] ?? key}</Kbd>
      ))}
    </KbdGroup>
  )
}
