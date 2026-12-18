import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useAtomValue } from 'jotai'
import { ChevronsUpDown, CornerDownRight, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { trpc } from '@/lib/trpc'
import { DEFAULT_VAULT_NAME } from '@/state/onboarding-flow'
import { OwnerAvatar, type Owner } from './owner-avatar'
import { sessionAtom } from '@/state/session'
import { useVimField } from '@/hooks/use-vim-field'
import { VimFieldMode } from '@/composites/vim-field-mode'

interface Props {
  name: string
  owner: string
  slug: string
  error: string | null
  active: boolean
  onName: (name: string) => void
  onOwner: (owner: string) => void
  onJoin: () => void
}

export function NamingAct({ name, owner, slug, error, active, onName, onOwner, onJoin }: Props) {
  const session = useAtomValue(sessionAtom)
  const vim = useVimField('vault-name', name)
  const [orgs, setOrgs] = useState<Owner[]>([])
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void trpc.github.orgs
      .query()
      .then((list) => setOrgs(list.map((o) => ({ ...o, kind: 'org' as const }))))
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!active) return
    const t = setTimeout(() => nameRef.current?.focus(), 220)
    return () => clearTimeout(t)
  }, [active])

  const owners: Owner[] = session
    ? [
        { login: session.login, avatarUrl: session.avatarUrl, kind: 'personal' },
        ...orgs.filter((o) => o.login !== session.login),
      ]
    : orgs

  return (
    <>
      <div className="obrit-name-stage">
        <div className="obrit-eyebrow">Name your vault</div>
        <Input
          ref={nameRef}
          style={{ '--name-len': Math.max(name.length, 10) } as CSSProperties}
          value={name}
          {...vim.vimFieldProps}
          onChange={(e) => onName(e.target.value)}
          placeholder={DEFAULT_VAULT_NAME}
          aria-label="Vault name"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          maxLength={40}
        />
        <VimFieldMode mode={vim.vimFieldMode} />
        <div className="obrit-input-underline" />
        {}
        <div className="obrit-path" dir="ltr">
          <span>github.com</span>
          <span className="obrit-path-sep" aria-hidden>
            /
          </span>
          <OwnerSwitcher owners={owners} owner={owner} onOwner={onOwner} />
          <span className="obrit-path-sep" aria-hidden>
            /
          </span>
          <span className="obrit-slug-out" data-default={name.trim() === '' || undefined}>
            {slug}
          </span>
          <span className="obrit-path-private">
            <Lock aria-hidden className="size-3.5" />
            Private
          </span>
        </div>
      </div>

      <div className="obrit-name-actions">
        <Button variant="ghost" onClick={onJoin}>
          <CornerDownRight aria-hidden className="size-3.5 text-muted-foreground" />
          Join vaults in your accounts
        </Button>
        {error && <div className="obrit-error">{error}</div>}
      </div>
    </>
  )
}

function OwnerSwitcher({
  owners,
  owner,
  onOwner,
}: {
  owners: Owner[]
  owner: string
  onOwner: (owner: string) => void
}) {
  const current = owners.find((o) => o.login === owner)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="max-w-64 min-w-0 shrink font-mono text-foreground"
        >
          <span className="sr-only">Owner: </span>
          <OwnerAvatar owner={current ?? { login: owner, kind: 'personal' }} />
          <span className="truncate">{owner || 'owner'}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel>Create under</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={owner} onValueChange={onOwner}>
          {owners.map((o) => (
            <DropdownMenuRadioItem key={o.login} value={o.login}>
              <OwnerAvatar owner={o} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{o.login}</span>
                <span className="truncate type-caption">
                  {o.kind === 'personal' ? 'Personal account' : 'Organisation'}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
