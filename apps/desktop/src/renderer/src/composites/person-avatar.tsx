import { useEffect, useState, type ComponentProps } from 'react'

import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { avatarUrl, initials } from '@/lib/planning'

export function PersonAvatar({
  login,
  size = 'sm',
  alt = login,
  image = true,
  className,
}: {
  login: string
  size?: 'sm' | 'default'
  alt?: string
  image?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <Avatar size={size} className={className}>
      {image && <AvatarImage src={avatarUrl(login)} alt={alt} />}
      <AvatarFallback>{initials(login)}</AvatarFallback>
    </Avatar>
  )
}

export interface Face {
  key: string
  name: string
  avatarUrl: string | null
}

export function FaceStack({
  people,
  max = 4,
  ...group
}: {
  people: readonly Face[]
  max?: number
} & ComponentProps<typeof AvatarGroup>): React.JSX.Element {
  return (
    <AvatarGroup {...group}>
      {people.slice(0, max).map((person) => (
        <Avatar key={person.key} size="sm">
          {person.avatarUrl ? <AvatarImage src={person.avatarUrl} alt={person.name} /> : null}
          <AvatarFallback>{initials(person.name)}</AvatarFallback>
        </Avatar>
      ))}
      {people.length > max ? <AvatarGroupCount>+{people.length - max}</AvatarGroupCount> : null}
    </AvatarGroup>
  )
}

export function PeopleStack({
  logins,
  max = 3,
  visible = true,
}: {
  logins: readonly string[]
  max?: number
  visible?: boolean
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])
  if (logins.length === 0) return null
  const shown = logins.slice(0, max)
  const hidden = logins.slice(max)
  return (
    <AvatarGroup aria-label={logins.join(', ')}>
      {shown.map((login) => (
        <PersonAvatar key={login} login={login} />
      ))}
      {hidden.length > 0 ? (
        <AvatarGroupCount>
          <Popover open={visible && open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`${hidden.length} more: ${hidden.join(', ')}`}
                className="h-full w-full tabular-nums"
              >
                +{hidden.length}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" size="fit">
              <div className="flex flex-col gap-2">
                <span className="type-eyebrow">Members</span>
                <ul className="flex flex-col gap-1.5">
                  {logins.map((login) => (
                    <li key={login} className="flex items-center gap-2">
                      <PersonAvatar login={login} alt="" />
                      <span className="text-sm">{login}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </PopoverContent>
          </Popover>
        </AvatarGroupCount>
      ) : null}
    </AvatarGroup>
  )
}
