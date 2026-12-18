import { randomBytes } from 'node:crypto'
import { MDX_RESOURCE_PURPOSE, type MdxExternalResourceState } from '@holi/shared'
import type { MdxConsentStore } from './mdx-consent'

type Scope = Parameters<MdxConsentStore['listGrants']>[0]
type Owner = {
  current(): boolean
  recheck(): Promise<boolean>
  generation(): number
  graphCurrent(): boolean
  abortCompile(): void
}
type Offer = {
  origin: string
  discoveryOrigins: Set<string>
}
type Member = {
  owner: Owner
  offers: Map<string, Offer>
  grantIds: Map<string, string>
}
type ScopedConsent = {
  members: Set<Member>
  grantRevision: number
  approvals: Set<string>
  changed: boolean
}

const opaqueId = () => randomBytes(32).toString('hex')
const ownerKey = (scope: Scope) =>
  JSON.stringify([scope.root, scope.remote, scope.accountId, MDX_RESOURCE_PURPOSE])

export function createMdxConsentCoordinator(external?: {
  consent: MdxConsentStore
  changed?(remote: string): void
}) {
  const scopes = new Map<string, ScopedConsent>()
  const knownOrigins = new Map<string, Set<string>>()
  const unsubscribe = external?.consent.onRevocationSaved((scope) => {
    const key = ownerKey(scope)
    const known = knownOrigins.get(key)
    if (known?.delete(scope.origin) && !known.size) knownOrigins.delete(key)
    const scoped = scopes.get(key)
    if (!scoped) return
    scoped.grantRevision++
    for (const member of scoped.members) {
      for (const [id, origin] of member.grantIds) {
        if (origin === scope.origin) member.grantIds.delete(id)
      }
    }
  })
  return {
    close() {
      unsubscribe?.()
      knownOrigins.clear()
    },
    attach(scope: Scope, owner: Owner) {
      const key = ownerKey(scope)
      const scoped = scopes.get(key) ?? {
        members: new Set<Member>(),
        grantRevision: 0,
        approvals: new Set<string>(),
        changed: false,
      }
      scopes.set(key, scoped)
      const member: Member = { owner, offers: new Map(), grantIds: new Map() }
      scoped.members.add(member)
      const releaseScope = () => {
        if (scoped.members.size === 0 && scoped.approvals.size === 0) scopes.delete(key)
      }
      const assertOwner = () => {
        if (!owner.current()) throw new Error('MDX lease unavailable')
      }
      const grantChanged = (origin: string, change: 'approval' | 'revocation') => {
        scoped.grantRevision++
        for (const other of scoped.members) {
          other.owner.abortCompile()
          for (const [id, offer] of other.offers) {
            if (
              offer.origin === origin ||
              (change === 'revocation' && offer.discoveryOrigins.has(origin))
            )
              other.offers.delete(id)
          }
        }
        if (scoped.approvals.size) scoped.changed = true
        else external?.changed?.(scope.remote)
      }
      return {
        newSource() {
          const empty = new Map<string, Offer>()
          member.offers = empty
          const discoveries = new Map<string, ReadonlySet<string>[]>()
          return {
            discover(origin: string, through: ReadonlySet<string>) {
              const paths = discoveries.get(origin) ?? []
              paths.push(through)
              discoveries.set(origin, paths)
            },
            publish() {
              if (member.offers !== empty) return
              const offers = new Map<string, Offer>()
              for (const [origin, paths] of discoveries) {
                const discoveryOrigins = new Set<string>()
                for (const path of paths) for (const hop of path) discoveryOrigins.add(hop)
                offers.set(opaqueId(), { origin, discoveryOrigins })
              }
              member.offers = offers
            },
          }
        },
        async list(): Promise<MdxExternalResourceState> {
          assertOwner()
          const revision = scoped.grantRevision
          const offers = member.offers
          const { grants, complete } = (await external?.consent.listGrants(scope)) ?? {
            grants: [],
            complete: true,
          }
          if (!(await owner.recheck()) || scoped.grantRevision !== revision || !owner.current())
            throw new Error('MDX context changed')

          const ids = new Map([...member.grantIds].map(([id, origin]) => [origin, id]))
          const listed = new Map(grants.map((grant) => [grant.origin, grant]))
          const known = (complete ? undefined : knownOrigins.get(key)) ?? new Set<string>()
          for (const origin of listed.keys()) known.add(origin)
          if (known.size) knownOrigins.set(key, known)
          else knownOrigins.delete(key)
          const approved: MdxExternalResourceState['approved'] = [...known]
            .sort()
            .map((origin) => ({
              ...listed.get(origin),
              id: ids.get(origin) ?? opaqueId(),
              origin,
              purpose: MDX_RESOURCE_PURPOSE,
            }))
          member.grantIds = new Map(approved.map(({ id, origin }) => [id, origin]))
          const blocked = new Set(
            grants.filter((grant) => grant.revocationPending).map((grant) => grant.origin),
          )
          return {
            generation: owner.generation(),
            pending:
              complete && offers === member.offers && owner.graphCurrent()
                ? [...offers].flatMap(([id, { origin }]) =>
                    blocked.has(origin) ? [] : [{ id, origin, purpose: MDX_RESOURCE_PURPOSE }],
                  )
                : [],
            approved,
            ...(!complete && { listError: 'Could not read the full MDX resource grant list' }),
          }
        },
        async approve(id: string): Promise<{ ok: true }> {
          assertOwner()
          const offer = member.offers.get(id)
          if (!external || !offer || !owner.graphCurrent())
            throw new Error('MDX resource request unavailable')
          const { origin } = offer
          if (scoped.approvals.has(origin))
            throw new Error('MDX resource approval already in progress')
          scoped.approvals.add(origin)
          const stillOwned = () =>
            member.offers.get(id) === offer && owner.current() && owner.graphCurrent()
          try {
            if (!(await owner.recheck()) || !stillOwned()) throw new Error('MDX context changed')
            await external.consent.grant({ ...scope, origin }, stillOwned).catch(() => {
              throw new Error(
                stillOwned()
                  ? 'Could not save MDX resource approval'
                  : 'MDX resource request unavailable',
              )
            })
            grantChanged(origin, 'approval')
            return { ok: true }
          } finally {
            scoped.approvals.delete(origin)
            releaseScope()
            if (scoped.approvals.size === 0 && scoped.changed) {
              scoped.changed = false
              external.changed?.(scope.remote)
            }
          }
        },
        reject(id: string): { ok: true } {
          assertOwner()
          if (!owner.graphCurrent() || !member.offers.delete(id))
            throw new Error('MDX resource request unavailable')
          return { ok: true }
        },
        async revoke(id: string): Promise<{ ok: true }> {
          assertOwner()
          const origin = member.grantIds.get(id)
          if (!external || !origin) throw new Error('MDX resource grant unavailable')
          const removal = external.consent.revoke({ ...scope, origin })
          grantChanged(origin, 'revocation')
          await removal.catch(() => {
            throw new Error(
              'MDX resource access was blocked for this run, but revocation could not be saved',
            )
          })
          external.changed?.(scope.remote)
          return { ok: true }
        },
        close() {
          member.offers = new Map()
          member.grantIds.clear()
          scoped.members.delete(member)
          releaseScope()
        },
      }
    },
  }
}
