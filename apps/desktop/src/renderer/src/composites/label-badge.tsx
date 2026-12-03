import type { ComponentProps } from 'react'
import { Badge } from '@/components/ui/badge'

type Hue = NonNullable<ComponentProps<typeof Badge>['hue']>

const HUES = [
  'amber',
  'lime',
  'teal',
  'cyan',
  'indigo',
  'purple',
  'fuchsia',
  'rose',
] as const satisfies readonly Hue[]

/** A label's colour: categorical identity, the same for a label wherever it
 *  shows and on every machine, because it follows from the name. */
function labelHue(name: string): Hue {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return HUES[hash % HUES.length]!
}

/** A label a person named (a task's tag, a mail label), in its own colour. */
export function LabelBadge({
  name,
  size,
}: {
  name: string
  size?: ComponentProps<typeof Badge>['size']
}): React.JSX.Element {
  return (
    <Badge size={size} hue={labelHue(name)}>
      {name}
    </Badge>
  )
}
