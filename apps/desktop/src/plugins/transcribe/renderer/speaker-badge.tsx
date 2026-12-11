import { Badge } from '@/components/ui/badge'
import { speakerName } from '../shared/meeting'

export function SpeakerBadge({ speaker }: { speaker: string }): React.JSX.Element {
  return (
    <Badge variant={speaker === 'Me' ? 'info' : 'secondary'} className="shrink-0">
      {speakerName(speaker)}
    </Badge>
  )
}
