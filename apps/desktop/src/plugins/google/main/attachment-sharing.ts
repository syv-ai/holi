import type { AttachmentSharingResult } from '../shared/event-attachments'
import {
  GoogleApiError,
  googleReconnectNeeded,
  isUncertainGoogleWrite,
  untilGoogleAbort,
  type GoogleApi,
} from './api'
import type { PermissionReceipt, PermissionReceipts } from './permission-receipts'

const DRIVE = 'https://www.googleapis.com/drive/v3'
const ACCESS_ROLES = new Set([
  'reader',
  'commenter',
  'writer',
  'organizer',
  'fileOrganizer',
  'owner',
])

const blockedSharing = {
  status: 'blocked',
  message: 'Holi cannot grant access to this file while a previous sharing request is unconfirmed.',
} as const

type Validate = () => Promise<void>
type Permission = {
  id?: string
  type?: string
  emailAddress?: string
  role?: string
  deleted?: boolean
  expirationTime?: string
}
type Page = { permissions?: Permission[]; nextPageToken?: string }

async function permissions(
  api: GoogleApi,
  url: string,
  { signal, validate }: SharingOptions,
): Promise<Permission[]> {
  const all: Permission[] = []
  const seen = new Set<string>()
  let pageToken: string | undefined
  do {
    const query = new URLSearchParams({
      fields: 'nextPageToken,permissions(id,emailAddress,type,role,deleted,expirationTime)',
      supportsAllDrives: 'true',
      pageSize: '100',
    })
    if (pageToken) query.set('pageToken', pageToken)
    const page = (await api.request('GET', `${url}?${query}`, undefined, validate, {
      signal,
    })) as Page | null
    if (
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      (page.permissions !== undefined &&
        (!Array.isArray(page.permissions) ||
          page.permissions.some((permission) => typeof permission?.type !== 'string'))) ||
      (page.nextPageToken !== undefined && typeof page.nextPageToken !== 'string')
    )
      throw new Error('Could not read the file permissions.')
    all.push(...(page.permissions ?? []))
    pageToken = page.nextPageToken
    if (pageToken) {
      if (seen.has(pageToken) || seen.size >= 99) throw new Error('Incomplete file permissions.')
      seen.add(pageToken)
    }
  } while (pageToken)
  await untilGoogleAbort(signal, validate)
  return all
}

function access(list: Permission[], guest: string): Permission | 'absent' | 'unverified' {
  const now = Date.now()
  let unverified = false
  for (const permission of list) {
    if (permission.type !== 'user' || permission.deleted === true) continue
    const email = permission.emailAddress
    if (typeof email === 'string' && email.toLowerCase() !== guest.toLowerCase()) continue
    const expiry =
      permission.expirationTime === undefined ? Infinity : Date.parse(permission.expirationTime)
    if (expiry <= now) continue
    if (email && ACCESS_ROLES.has(permission.role ?? '') && expiry > now) return permission
    unverified = true
  }
  return unverified ? 'unverified' : 'absent'
}

function message(error?: unknown, phase?: 'read' | 'grant'): string {
  if (error instanceof GoogleApiError && error.status === 403 && error.code !== 'rate-limit') {
    if (phase === 'read') return 'Google denied permission to check access to this file.'
    if (phase === 'grant') return 'Google denied permission to share this file.'
  }
  return 'Could not confirm file access.'
}

type SharingOptions = {
  receipts: PermissionReceipts
  signal: AbortSignal
  validate: Validate
  validateGuest?: (guest: string, fileId: string) => Promise<void>
  readOnlyFileIds?: ReadonlySet<string>
}

const fileQueues = new Map<string, Promise<void>>()

async function withFilePermissions(
  fileId: string,
  signal: AbortSignal,
  work: (holdUntil: (mutation: Promise<void>) => void) => Promise<void>,
): Promise<void> {
  let mutation: Promise<void> | undefined
  const previous = fileQueues.get(fileId) ?? Promise.resolve()
  let release!: () => void
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => done)
  fileQueues.set(fileId, tail)
  void tail.then(() => {
    if (fileQueues.get(fileId) === tail) fileQueues.delete(fileId)
  })
  try {
    await untilGoogleAbort(signal, () => previous)
    signal.throwIfAborted()
    await work((pending) => {
      mutation = pending
    })
  } finally {
    if (mutation) void mutation.then(release, release)
    else release()
  }
}

export async function ensureGuestViewers(
  api: GoogleApi,
  fileIds: readonly string[],
  guests: readonly string[],
  options: SharingOptions,
): Promise<{ sharing: AttachmentSharingResult[]; reconnect: boolean }> {
  const { signal, receipts, validate } = options
  const sharing: AttachmentSharingResult[] = []
  let reconnect = false
  for (const fileId of fileIds) {
    if (!guests.length) break
    const validateGuest = options.readOnlyFileIds?.has(fileId) ? undefined : options.validateGuest
    const url = `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions`
    let index = 0
    let pendingGuest: string | null = null
    try {
      if (!reconnect && !signal.aborted) {
        await withFilePermissions(fileId, signal, async (holdUntil) => {
          let list: Permission[] | undefined
          let receipt: PermissionReceipt | undefined
          const persist = (next: PermissionReceipt) => {
            receipt = undefined
            const saving = receipts.write(fileId, next).then(() => {
              receipt = next
              pendingGuest = next.pending
            })
            holdUntil(saving)
            return saving
          }
          for (; index < guests.length && !signal.aborted && !reconnect; index++) {
            const guest = guests[index]!
            const target = { fileId, guest }
            const recipient = guest.toLowerCase()
            let unconfirmed = false
            let blocked = false
            let phase: 'read' | 'grant' | undefined
            try {
              const before = (receipt ??= await untilGoogleAbort(signal, () =>
                receipts.read(fileId),
              ))
              pendingGuest = before.pending
              const acknowledged = before.acknowledged.includes(recipient)
              unconfirmed = pendingGuest === recipient || acknowledged
              blocked = pendingGuest !== null && pendingGuest !== recipient
              phase = 'read'
              list ??= await permissions(api, url, options)
              phase = undefined
              const existing = access(list, recipient)
              if (typeof existing !== 'string') {
                sharing.push({ ...target, status: 'already-accessible' })
                if (acknowledged && validateGuest) {
                  await untilGoogleAbort(signal, () =>
                    persist({
                      ...before,
                      acknowledged: before.acknowledged.filter((email) => email !== recipient),
                    }),
                  ).catch(() => {})
                }
                continue
              }
              if (blocked) {
                sharing.push({ ...target, ...blockedSharing })
                continue
              }
              if (unconfirmed || existing === 'unverified') {
                sharing.push({ ...target, status: 'unknown', message: message() })
                continue
              }
              if (!validateGuest) {
                sharing.push({
                  ...target,
                  status: 'failed',
                  message: 'No viewer access was found.',
                })
                continue
              }

              signal.throwIfAborted()
              const saving = persist({ ...before, pending: recipient })
              try {
                await untilGoogleAbort(signal, () => saving)
              } catch (error) {
                if (signal.aborted) holdUntil(saving.then(() => receipts.write(fileId, before)))
                throw error
              }
              unconfirmed = true
              let createdId: unknown
              let acknowledgedWrite = false
              try {
                const permission = (await api.request(
                  'POST',
                  `${url}?supportsAllDrives=true&sendNotificationEmail=true&fields=id`,
                  { type: 'user', role: 'reader', emailAddress: guest },
                  async () => {
                    await validateGuest(guest, fileId)
                    await validate()
                    phase = 'grant'
                  },
                  { signal },
                )) as { id?: string } | null
                acknowledgedWrite = true
                createdId = permission?.id
              } catch (error) {
                if (!isUncertainGoogleWrite(error)) {
                  reconnect ||= googleReconnectNeeded(error)
                  unconfirmed = false
                  const restored = persist(before)
                  await untilGoogleAbort(signal, () => restored).catch(() => {})
                  throw error
                }
              }

              let verified: ReturnType<typeof access> = 'unverified'
              try {
                phase = 'read'
                list = undefined
                list = await permissions(api, url, options)
                verified = access(list, recipient)
              } finally {
                if (acknowledgedWrite) {
                  const settled = persist(
                    typeof verified === 'string'
                      ? { ...before, acknowledged: [...before.acknowledged, recipient] }
                      : before,
                  )
                  await untilGoogleAbort(signal, () => settled).catch(() => {})
                }
              }
              if (typeof verified !== 'string') {
                const matched =
                  typeof createdId === 'string' &&
                  verified.id === createdId &&
                  verified.role === 'reader'
                sharing.push({ ...target, status: matched ? 'granted' : 'already-accessible' })
              } else {
                sharing.push({ ...target, status: 'unknown', message: message() })
              }
            } catch (error) {
              reconnect ||= googleReconnectNeeded(error)
              sharing.push({
                ...target,
                ...(blocked
                  ? blockedSharing
                  : {
                      status: unconfirmed ? 'unknown' : 'failed',
                      message: signal.aborted
                        ? 'The guest access check timed out.'
                        : message(error, phase),
                    }),
              })
            }
          }
        })
      }
    } catch (error) {
      if (!signal.aborted) throw error
    }
    for (; index < guests.length; index++) {
      const guest = guests[index]!
      const uncertain = pendingGuest === guest.toLowerCase()
      sharing.push({
        fileId,
        guest,
        ...(pendingGuest !== null && !uncertain
          ? blockedSharing
          : {
              status: uncertain ? 'unknown' : 'failed',
              message: uncertain ? message() : 'Guest access was not checked.',
            }),
      })
    }
  }
  return { sharing, reconnect }
}
