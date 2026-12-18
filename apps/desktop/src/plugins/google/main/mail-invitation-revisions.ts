import type { MimeLocation } from './gmail-mime'
import type { fetchThreadCalendarPayloads } from './gmail-invitation-transport'
import type { parseCalendarMail } from './invite'
import type { InvitationAttempt } from './mail-invitation-store'
import type { MailInvitationIdentity } from './mail-invitation'

type Thread = Awaited<ReturnType<typeof fetchThreadCalendarPayloads>>
type Mail = Thread['messages'][number]
type Revision = InvitationAttempt['revision']
type Parsed = NonNullable<ReturnType<typeof parseCalendarMail>>
type EmbeddedOccurrence = Parsed['value']['embeddedOccurrences'][number]
export type Candidate = Parsed & {
  mail: Mail
  embedded?: EmbeddedOccurrence
  embeddedCancellation?: true
}
type RevisionSelection = {
  scopes: Incoming[]
  selectSeriesSlot: (series: Candidate, slot: string) => Incoming | false | null
}
type Incoming = {
  selected: Candidate
  provenParents: Set<string>
  possibleParents: Set<string>
  history: Candidate[]
  response: NonNullable<Revision['mailboxResponse']> | null
  barrier?: Revision
  reason?: string
  cancelledBy?: Candidate
}

export function sameGroup(a: Revision, b: Revision): boolean {
  return a.uid === b.uid && a.recurrenceId === b.recurrenceId
}

export function sameRevision(a: Revision, b: Revision): boolean {
  return (
    sameGroup(a, b) &&
    a.sequence === b.sequence &&
    a.dtstamp === b.dtstamp &&
    a.materialKey === b.materialKey
  )
}

export function sameInvitation(a: MailInvitationIdentity, b: MailInvitationIdentity): boolean {
  return a.messageId === b.messageId && sameRevision(a, b)
}

export const identityOf = ({ value }: Candidate) => value.details.identity
export const scopeKey = ({ uid, recurrenceId }: Revision) => JSON.stringify([uid, recurrenceId])

function sameMaterial(a: Candidate, b: Candidate): boolean {
  const first = identityOf(a)
  const second = identityOf(b)
  if (
    isCancellation(a) &&
    a.value.method === 'CANCEL' &&
    isCancellation(b) &&
    b.value.method === 'CANCEL'
  )
    return (
      a.value.details.organizer?.email === b.value.details.organizer?.email &&
      a.value.recurrenceRange === b.value.recurrenceRange
    )
  return (
    a.joinOnly === b.joinOnly &&
    a.value.method !== null &&
    a.value.method === b.value.method &&
    first.sequence === second.sequence &&
    first.materialKey !== null &&
    first.materialKey === second.materialKey
  )
}

function blocked(selected: Candidate, reason: string): Incoming {
  return {
    selected,
    reason,
    provenParents: new Set(),
    possibleParents: new Set(),
    history: [],
    response: null,
  }
}

function expandCancellations(candidate: Candidate, mailbox: string): Candidate[] {
  const { value } = candidate
  if (candidate.joinOnly) return [candidate]
  if (value.method === 'CANCEL' && value.embeddedOccurrences.length)
    return [candidate, ...embeddedCandidates(candidate)]
  if (!value.cancellations.length) return [candidate]
  return [
    ...(value.method === 'CANCEL' ? [] : [candidate]),
    ...value.cancellations
      .filter(({ eventCancelled, attendees }) => eventCancelled || attendees.includes(mailbox))
      .map(({ identity, organizer, recurrenceRange }): Candidate => ({
        ...candidate,
        ...(value.method === 'REQUEST' && !sameGroup(identity, value.details.identity)
          ? { embeddedCancellation: true }
          : {}),
        value: {
          ...value,
          method: 'CANCEL',
          recurrenceRange,
          details: {
            ...value.details,
            ...(sameGroup(identity, value.details.identity) ? {} : { start: null, end: null }),
            identity,
            organizer,
            cancelled: true,
            unavailableReason: 'This invitation was cancelled',
          },
          request: null,
        },
      })),
  ]
}

type AlternativePart = { alternatives: MimeLocation['alternatives']; signature: string | null }

function alternativeBranches<T extends AlternativePart>(parts: T[]) {
  type Known = T & { signature: string }
  const groups = new Map<string, Map<number, Known[]>>()
  for (const part of parts) {
    const { signature } = part
    if (signature === null) continue
    for (const { group, branch } of part.alternatives) {
      const branches = groups.get(group) ?? new Map<number, Known[]>()
      const renditions = branches.get(branch) ?? []
      renditions.push({ ...part, signature })
      branches.set(branch, renditions)
      groups.set(group, branches)
    }
  }
  return [...groups.values()]
}

function representationsDiffer([first, ...others]: Set<string>[]): boolean {
  return Boolean(
    first &&
    others.some(
      (branch) => branch.size !== first.size || [...branch].some((key) => !first.has(key)),
    ),
  )
}

export function hasConflictingAlternatives(parts: AlternativePart[]): boolean {
  return alternativeBranches(parts).some((branches) =>
    representationsDiffer(
      [...branches.values()].map((parts) => new Set(parts.map(({ signature }) => signature))),
    ),
  )
}

export function disputedEmbeddedAlternatives(
  parts: (AlternativePart & { candidate: Candidate | null })[],
  mailbox: string,
): EmbeddedOccurrence[] {
  const disputed: EmbeddedOccurrence[] = []
  type SlotEvidence = { occurrence: EmbeddedOccurrence; signature: string }
  for (const branches of alternativeBranches(parts)) {
    if (branches.size < 2) continue
    const slots = new Map<string, Map<number, SlotEvidence[]>>()
    for (const [branch, renditions] of branches) {
      for (const { signature, candidate } of renditions) {
        for (const occurrence of candidate?.value.embeddedOccurrences ?? []) {
          const { recurrenceId, sequence, dtstamp, materialKey } = occurrence.details.identity
          const states = occurrence.fields?.attendeeStates
          const response = states && Object.hasOwn(states, mailbox) ? states[mailbox] : null
          const key = JSON.stringify([signature, recurrenceId])
          const byBranch = slots.get(key) ?? new Map<number, SlotEvidence[]>()
          const evidence = byBranch.get(branch) ?? []
          evidence.push({
            occurrence,
            signature: JSON.stringify([
              sequence,
              dtstamp,
              materialKey,
              occurrence.recurrenceRange,
              Boolean(occurrence.fields),
              response,
            ]),
          })
          byBranch.set(branch, evidence)
          slots.set(key, byBranch)
        }
      }
    }
    for (const byBranch of slots.values()) {
      const evidence = [...branches.keys()].map((branch) => byBranch.get(branch) ?? [])
      if (
        representationsDiffer(
          evidence.map((items) => new Set(items.map(({ signature }) => signature))),
        )
      ) {
        for (const items of evidence) for (const { occurrence } of items) disputed.push(occurrence)
      }
    }
  }
  return disputed
}

export function representationOf(candidate: Candidate, mailbox: string): string {
  const { value, joinOnly } = candidate
  return JSON.stringify([
    joinOnly,
    value.method,
    identityOf(candidate),
    responseOf(candidate, mailbox),
    value.cancellations
      .map(({ identity, organizer, recurrenceRange, eventCancelled, attendees }) =>
        JSON.stringify([
          identity,
          organizer?.email,
          recurrenceRange,
          eventCancelled,
          [...attendees].sort(),
        ]),
      )
      .sort(),
  ])
}

function isCancellation({ value, joinOnly }: Candidate): boolean {
  return !joinOnly && value.details.cancelled
}

function matchingOrganizerCancellations(group: Candidate[]): Candidate[] {
  const isCancellationDelivery = (candidate: Candidate) =>
    candidate.value.method === 'CANCEL' ||
    isCancellation(candidate) ||
    candidate.value.unusableCancellations.some(({ identity }) =>
      sameGroup(identity, identityOf(candidate)),
    )
  const requests = group.filter((candidate) => !isCancellationDelivery(candidate))
  if (!requests.length) return group
  const organizers = new Set(requests.map(({ value }) => value.details.organizer?.email))
  return group.filter(
    (candidate) =>
      !isCancellationDelivery(candidate) ||
      organizers.has(candidate.value.details.organizer?.email),
  )
}

function embeddedCandidates(parent: Candidate): Candidate[] {
  return parent.value.embeddedOccurrences.map((embedded) => ({
    ...parent,
    embedded,
    value: {
      ...parent.value,
      recurrenceRange: embedded.recurrenceRange,
      details: {
        ...embedded.details,
        organizer: parent.value.details.organizer,
      },
      revisionMaterial: embedded.revisionMaterial,
      embeddedOccurrences: [],
      cancellations: [],
      request: null,
    },
  }))
}

function deliveryOrder(a: Candidate, b: Candidate): number {
  return (
    Number(a.mail.sent) - Number(b.mail.sent) ||
    b.mail.timestamp - a.mail.timestamp ||
    a.mail.messageId.localeCompare(b.mail.messageId)
  )
}

export function selectInvitationRevisions(
  deliveries: Candidate[],
  mailbox: string,
  owners: Thread['owners'],
  disputedEmbedded: ReadonlySet<EmbeddedOccurrence>,
): RevisionSelection {
  const candidates = deliveries
    .flatMap((candidate) => expandCancellations(candidate, mailbox))
    .sort(deliveryOrder)
  const requestScopes = new Set(
    candidates
      .filter((candidate) => candidate.value.method === 'REQUEST' && identityOf(candidate).uid)
      .map((candidate) => scopeKey(identityOf(candidate))),
  )
  const supersededJoins = new Set(
    candidates.filter(
      (candidate) => candidate.joinOnly && requestScopes.has(scopeKey(identityOf(candidate))),
    ),
  )
  const revisions = candidates.filter((candidate) => !supersededJoins.has(candidate))
  const unknown = revisions.find((candidate) => !identityOf(candidate).materialKey)
  if (unknown)
    return {
      scopes: [
        blocked(
          unknown,
          unknown.value.details.unavailableReason ??
            'Gmail could not identify a revision in this conversation',
        ),
      ],
      selectSeriesSlot: () => null,
    }
  const groups = new Map<string, Candidate[]>()
  for (const candidate of revisions) {
    const key = scopeKey(identityOf(candidate))
    const group = groups.get(key) ?? []
    group.push(candidate)
    groups.set(key, group)
  }
  const scoped = [...groups.values()].map(matchingOrganizerCancellations)
  const eligible = scoped.flat()
  const cancellations = eligible.filter(
    (candidate) =>
      isCancellation(candidate) &&
      candidate.value.details.organizer &&
      (identityOf(candidate).recurrenceId === null ||
        candidate.value.recurrenceRange === 'THISANDFUTURE'),
  )
  const unusableCancellations = [
    ...new Set(
      eligible.flatMap(({ value, joinOnly }) => (joinOnly ? [] : value.unusableCancellations)),
    ),
  ].filter(
    ({ identity, recurrenceRange, eventCancelled, attendees }) =>
      (eventCancelled || attendees.includes(mailbox)) &&
      (identity.recurrenceId === null || recurrenceRange === 'THISANDFUTURE'),
  )
  const embeddedIn = (series: Candidate, identity: Revision) =>
    series.value.cancellations.some((item) => item.identity === identity)
  const suppresses = (series: Candidate, cancellation: Revision) =>
    revisionOrder(cancellation, identityOf(series)) !== -1 || embeddedIn(series, cancellation)
  const equivalent = (candidate: Candidate, other: Candidate) =>
    sameMaterial(candidate, other) &&
    responseMatches(responseOf(candidate, mailbox), responseOf(other, mailbox))
  const verifyCancellation = (cancel: Candidate) =>
    !eligible.some(
      (other) =>
        sameGroup(identityOf(other), identityOf(cancel)) &&
        (revisionOrder(identityOf(other), identityOf(cancel)) ?? 0) === 0 &&
        !equivalent(cancel, other),
    )
  const coveringCancellation = (
    revision: Revision,
    organizer: string | undefined,
    series?: Candidate,
  ) => {
    let barrier: Revision | undefined
    const unusable = unusableCancellations.filter(
      (cancel) => cancel.organizer?.email === organizer && covers(cancel.identity, revision, true),
    )
    const unresolved = unusable.filter(({ identity }) => revisionOrder(identity, revision) !== -1)
    for (const cancel of cancellations) {
      const cancellation = identityOf(cancel)
      if (cancel.value.details.organizer?.email !== organizer || !covers(cancellation, revision))
        continue
      const order = revisionOrder(cancellation, revision)
      const embedded = series && (cancel.embeddedCancellation || embeddedIn(series, cancellation))
      if (!embedded && (order === null || order === 0)) return { conflict: true }
      if (embedded || order === 1) {
        if (unresolved.some(({ identity }) => revisionOrder(cancellation, identity) !== 1)) continue
        return verifyCancellation(cancel) ? { cancelledBy: cancel } : { conflict: true }
      }
      if (!barrier || revisionOrder(cancellation, barrier) !== -1) barrier = cancellation
    }
    if (unresolved.length) return { conflict: true }
    for (const { identity } of unusable) {
      if (!barrier || revisionOrder(identity, barrier) !== -1) barrier = identity
    }
    return { barrier }
  }
  const slots = scoped.map((group) => ({
    group,
    entry: selectScope(group, eligible, mailbox, owners, equivalent, coveringCancellation),
    organizers: new Set(group.map(({ value }) => value.details.organizer?.email)),
  }))
  const bySlot = new Map(slots.map((slot) => [scopeKey(identityOf(slot.entry.selected)), slot]))
  const embeddedBySeries = new Map<string, Candidate[]>()
  function embeddedFor(slot: Revision, organizer: string, method: Candidate['value']['method']) {
    const master = scopeKey({ ...slot, recurrenceId: null })
    const key = JSON.stringify([master, organizer, method])
    let embedded = embeddedBySeries.get(key)
    if (!embedded) {
      embedded = (groups.get(master) ?? [])
        .filter(
          ({ value }) =>
            value.method === method &&
            !value.details.cancelled &&
            value.details.organizer?.email === organizer,
        )
        .flatMap(embeddedCandidates)
      embeddedBySeries.set(key, embedded)
    }
    return embedded
  }

  function resolveSlot(
    slot: Revision & { recurrenceId: string },
    organizer: string,
    embedded: Candidate[],
  ) {
    if (
      embedded.some(
        (candidate) =>
          slotKind(identityOf(candidate).recurrenceId!) !== slotKind(slot.recurrenceId),
      )
    )
      return false
    const key = scopeKey(slot)
    const atSlot = embedded.filter((candidate) => sameGroup(identityOf(candidate), slot))
    const separate = bySlot.get(key)
    let occurrence = separate?.organizers.has(organizer) ? separate.entry : undefined
    if (atSlot.length) {
      const combined = [...(groups.get(key) ?? []), ...atSlot].sort(deliveryOrder)
      const requests = combined.some(({ value }) => value.method === 'REQUEST')
      const group = matchingOrganizerCancellations(
        requests ? combined.filter(({ joinOnly }) => !joinOnly) : combined,
      )
      occurrence = selectScope(group, group, mailbox, owners, equivalent, coveringCancellation)
    }
    const newerThan = (candidate: Candidate) =>
      occurrence && revisionOrder(identityOf(occurrence.selected), identityOf(candidate)) === 1
    if (
      embedded.some((candidate) => {
        const coversSlot =
          candidate.value.recurrenceRange === 'THISANDFUTURE' && covers(identityOf(candidate), slot)
        return (
          (coversSlot && !newerThan(candidate)) ||
          (candidate.embedded &&
            disputedEmbedded.has(candidate.embedded) &&
            (coversSlot || sameGroup(identityOf(candidate), slot)) &&
            (!newerThan(candidate) || occurrence?.selected.mail === candidate.mail))
        )
      })
    )
      return false
    return { occurrence, hasEmbeddedAtSlot: atSlot.length > 0 }
  }

  return {
    scopes: slots.flatMap(({ entry, group }) => {
      const { selected } = entry
      const revision = identityOf(selected)
      const { method, details } = selected.value
      const organizer = details.organizer?.email
      const recurrenceId = revision.recurrenceId
      if (recurrenceId === null) return [entry]
      const direct = group.filter(
        (candidate) => !candidate.embeddedCancellation && !candidate.embedded,
      )
      if (!direct.length) return []
      const displayed = selected.embeddedCancellation
        ? selectScope(direct, eligible, mailbox, owners, equivalent, coveringCancellation).selected
        : selected
      if (!organizer) return [entry]
      const requestExceptions = embeddedFor(revision, organizer, 'REQUEST')
      const embedded = selected.joinOnly
        ? [...requestExceptions, ...embeddedFor(revision, organizer, method)]
        : requestExceptions
      const resolved = resolveSlot({ ...revision, recurrenceId }, organizer, embedded)
      const canonical = resolved === false ? undefined : resolved.occurrence
      if (resolved === false || !canonical || canonical.reason)
        return [
          {
            ...blocked(
              displayed,
              canonical?.reason ?? 'This occurrence has conflicting invitation revisions',
            ),
            cancelledBy: canonical?.cancelledBy,
          },
        ]
      if (canonical.selected.embeddedCancellation)
        return [
          {
            ...blocked(displayed, 'This invitation was cancelled'),
            cancelledBy: canonical.selected,
          },
        ]
      if (canonical.selected.embedded)
        return [blocked(displayed, 'This occurrence was updated in the series invitation')]
      return [canonical]
    }),
    selectSeriesSlot(series: Candidate, recurrenceId: string) {
      const revision = identityOf(series)
      const organizer = series.value.details.organizer?.email
      const slot = { ...revision, recurrenceId }
      if (!organizer) return false
      const resolved = resolveSlot(
        slot,
        organizer,
        embeddedFor(revision, organizer, series.value.method),
      )
      if (resolved === false) return false
      const { occurrence, hasEmbeddedAtSlot } = resolved
      if (occurrence) {
        const { value, embedded } = occurrence.selected
        if (value.details.organizer?.email !== organizer) return false
        const cancellation =
          occurrence.cancelledBy ??
          (!occurrence.reason && value.details.cancelled ? occurrence.selected : null)
        if (
          cancellation &&
          (hasEmbeddedAtSlot ||
            cancellation.embeddedCancellation ||
            suppresses(series, identityOf(cancellation)))
        )
          return false
        if (!cancellation) {
          if (occurrence.reason || !(embedded ? embedded.fields : value.request)) return false
          if (embedded || value.method === 'REQUEST') return occurrence
        }
      }
      const covering = coveringCancellation(slot, organizer, series)
      return covering.conflict || covering.cancelledBy ? false : null
    },
  }
}

function selectScope(
  group: Candidate[],
  candidates: Candidate[],
  mailbox: string,
  owners: Thread['owners'],
  equivalent: (candidate: Candidate, other: Candidate) => boolean,
  coveringCancellation: (
    revision: Revision,
    organizer: string | undefined,
  ) => { conflict?: boolean; cancelledBy?: Candidate; barrier?: Revision },
): Incoming {
  const sequence = Math.max(...group.map((candidate) => identityOf(candidate).sequence))
  const history = group.filter((candidate) => identityOf(candidate).sequence === sequence)
  const stamps = [...new Set(history.flatMap((candidate) => identityOf(candidate).dtstamp ?? []))]
    .sort()
    .reverse()
  const newest = stamps[0] ?? null
  const unknownOrder = history.filter((candidate) => identityOf(candidate).dtstamp === null)
  const latest = history.filter((candidate) => identityOf(candidate).dtstamp === newest)
  const selected =
    latest.find(({ embedded, embeddedCancellation }) => !embedded && !embeddedCancellation) ??
    latest[0]!
  const response = responseOf(selected, mailbox)
  const organizer = selected.value.details.organizer?.email
  if (group.some((candidate) => candidate.value.details.organizer?.email !== organizer))
    return blocked(selected, 'This occurrence has conflicting organizers')
  if (
    (newest !== null && unknownOrder.length) ||
    latest.some((candidate) => candidate !== selected && !equivalent(candidate, selected))
  )
    return blocked(selected, 'This conversation contains conflicting invitation revisions')

  if (
    selected.value.unusableCancellations.some(({ identity }) =>
      sameGroup(identity, identityOf(selected)),
    )
  )
    return blocked(
      selected,
      selected.value.details.unavailableReason ??
        'This invitation has an unusable cancellation revision',
    )

  const { conflict, cancelledBy, barrier } = coveringCancellation(identityOf(selected), organizer)
  if (conflict) return blocked(selected, 'This occurrence conflicts with a series cancellation')
  if (cancelledBy) return { ...blocked(selected, 'This invitation was cancelled'), cancelledBy }
  const newerThanCancellation = (candidate: Candidate) =>
    !barrier || revisionOrder(identityOf(candidate), barrier) === 1
  const lineage = [...latest]
  for (const stamp of stamps.slice(1)) {
    const deliveries = history.filter((candidate) => identityOf(candidate).dtstamp === stamp)
    if (
      !deliveries.every(
        (candidate) => equivalent(candidate, selected) && newerThanCancellation(candidate),
      )
    )
      break
    lineage.push(...deliveries)
  }
  const provenParents = new Set<string>()
  const possibleParents = new Set<string>()
  for (const candidate of lineage) {
    if (candidate.embedded || !candidate.value.request) continue
    for (const claim of candidate.mail.claims) possibleParents.add(claim)
    const parent = candidate.mail.replyHeaders?.inReplyTo
    if (
      parent &&
      owners.get(parent) === candidate.mail.messageId &&
      candidates.every(
        (other) =>
          other.mail.messageId !== candidate.mail.messageId ||
          !sameGroup(identityOf(candidate), identityOf(other)) ||
          (sameRevision(identityOf(candidate), identityOf(other)) && equivalent(candidate, other)),
      )
    )
      provenParents.add(parent)
  }
  return { selected, history, provenParents, possibleParents, response, barrier }
}

function covers(cancel: Revision, selected: Revision, possible = false): boolean {
  const first = cancel.recurrenceId
  const slot = selected.recurrenceId
  if (cancel.uid !== selected.uid || !slot || first === slot) return false
  if (!first) return true
  return slotKind(first) === slotKind(slot) ? slot > first : possible
}

function slotKind(id: string) {
  return id.length === 10 ? 'date' : id.endsWith('Z') ? 'instant' : 'floating'
}

export function revisionOrder(a: Revision, b: Revision): -1 | 0 | 1 | null {
  if (a.sequence !== b.sequence) return a.sequence > b.sequence ? 1 : -1
  if (a.dtstamp === b.dtstamp) return 0
  if (!a.dtstamp || !b.dtstamp) return null
  return a.dtstamp > b.dtstamp ? 1 : -1
}

function responseOf(
  candidate: Candidate,
  mailbox: string,
): NonNullable<Revision['mailboxResponse']> | null {
  const states = (candidate.embedded?.fields ?? candidate.value.request)?.attendeeStates
  return states && Object.hasOwn(states, mailbox) ? states[mailbox]! : null
}

function responseMatches(a: Revision['mailboxResponse'], b: Revision['mailboxResponse']): boolean {
  return a?.responseStatus === b?.responseStatus && a?.rsvp === b?.rsvp
}

export function onLineage(incoming: Incoming, revision: Revision, mailbox: string): boolean {
  const current = identityOf(incoming.selected)
  if (incoming.reason || (incoming.barrier && revisionOrder(revision, incoming.barrier) !== 1))
    return false
  if (sameRevision(current, revision))
    return (
      revision.mailboxResponse === undefined ||
      responseMatches(incoming.response, revision.mailboxResponse)
    )
  if (
    !sameGroup(current, revision) ||
    current.sequence !== revision.sequence ||
    current.materialKey !== revision.materialKey ||
    revision.mailboxResponse === undefined ||
    !responseMatches(incoming.response, revision.mailboxResponse) ||
    !current.dtstamp ||
    !revision.dtstamp ||
    current.dtstamp <= revision.dtstamp
  )
    return false
  const anchor = revision.dtstamp
  return incoming.history.every((candidate) => {
    const stamp = identityOf(candidate).dtstamp
    return (
      stamp !== null &&
      (stamp < anchor ||
        (sameMaterial(candidate, incoming.selected) &&
          responseMatches(responseOf(candidate, mailbox), incoming.response)))
    )
  })
}

export function supersedes(incoming: Incoming, revision: Revision, mailbox: string): boolean {
  const current = identityOf(incoming.selected)
  if (incoming.reason || !incoming.selected.value.request || !sameGroup(current, revision))
    return false
  if (revisionOrder(current, revision) !== 1) return false
  if (current.sequence !== revision.sequence) return true
  if (onLineage(incoming, revision, mailbox)) return false
  const prevStamp = revision.dtstamp!
  return (
    (revision.mailboxResponse !== undefined &&
      (current.materialKey !== revision.materialKey ||
        !responseMatches(incoming.response, revision.mailboxResponse))) ||
    Boolean(incoming.barrier && revisionOrder(incoming.barrier, revision) === 1) ||
    incoming.history.some((candidate) => {
      const prior = identityOf(candidate)
      return (
        prior.dtstamp !== null &&
        prior.dtstamp >= prevStamp &&
        (!sameMaterial(candidate, incoming.selected) ||
          !responseMatches(responseOf(candidate, mailbox), incoming.response))
      )
    })
  )
}
