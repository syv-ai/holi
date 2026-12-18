import { useAtomValue, useSetAtom } from 'jotai'
import type { ColorScheme } from '@holi/shared'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { COLOR_SCHEMES, colorSchemeAtom, writeColorSchemeAtom } from '@/state/color-scheme'

export function ColorSchemeToggle() {
  const current = useAtomValue(colorSchemeAtom)
  const setScheme = useSetAtom(writeColorSchemeAtom)

  return (
    <ToggleGroup
      type="single"
      value={current}
      onValueChange={(value) => value && void setScheme(value as ColorScheme)}
      variant="outline"
      spacing={0}
      size="sm"
      aria-label="Theme"
    >
      {COLOR_SCHEMES.map(({ value, label, icon: Icon }) => (
        <ToggleGroupItem key={value} value={value} aria-label={label}>
          <Icon aria-hidden="true" />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
