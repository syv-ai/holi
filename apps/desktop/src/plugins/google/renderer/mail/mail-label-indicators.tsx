import {
  BellIcon,
  CheckSquareIcon,
  FileTextIcon,
  InfoIcon,
  MessageCircleMoreIcon,
  ShoppingBagIcon,
  type LucideIcon,
} from 'lucide-react'
import { MAIL_LABEL_NAMES, type MailLabelId } from '../../shared/mail-labels'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const LABEL_ICONS: Record<MailLabelId, LucideIcon> = {
  'reply-needed': MessageCircleMoreIcon,
  'action-needed': CheckSquareIcon,
  'decision-needed': FileTextIcon,
  subscriptions: ShoppingBagIcon,
  notification: BellIcon,
  fyi: InfoIcon,
}

export function MailLabelIndicators({
  labels,
  visible,
}: {
  labels: MailLabelId[]
  visible: boolean
}) {
  if (labels.length === 0) return null

  return (
    <div className="flex max-w-2/3 min-w-0 shrink-0 flex-wrap items-center gap-0.5">
      {labels.map((label) => {
        const Icon = LABEL_ICONS[label]
        const name = MAIL_LABEL_NAMES[label]
        const color =
          label === 'reply-needed' || label === 'action-needed' || label === 'decision-needed'
            ? 'text-destructive'
            : 'text-muted-foreground'
        return (
          <Tooltip key={`${label}:${visible}`}>
            <TooltipTrigger asChild>
              <span
                aria-label={name}
                className={`${color} focus-visible:ring-ring flex size-4 shrink-0 cursor-help items-center justify-center rounded-sm outline-none focus-visible:ring-1`}
                role="img"
                tabIndex={0}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <Icon aria-hidden="true" className="size-3" />
              </span>
            </TooltipTrigger>
            {visible && <TooltipContent>{name}</TooltipContent>}
          </Tooltip>
        )
      })}
    </div>
  )
}
