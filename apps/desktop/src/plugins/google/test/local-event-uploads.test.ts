import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { createLocalEventUploads } from '../main/local-event-uploads'
import { createPermissionReceipts } from '../main/permission-receipts'
import type { EventAttachmentTarget } from '../shared/event-attachments'

const target: EventAttachmentTarget = {
  expectedAccountSub: 'account-1',
  calendarId: 'primary',
  eventId: 'event-1',
}

const roots: string[] = []
async function temporaryDirectory() {
  const path = await mkdtemp(join(tmpdir(), 'holi-local-event-upload-'))
  roots.push(path)
  return path
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('local Calendar file uploads', () => {
  it('stages an explicit regular file, keeps cancellation inert, and refuses secret or oversized files', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    const tooLarge = join(userData, 'large.bin')
    const secretDir = join(userData, 'machine.local.folder')
    await mkdir(secretDir)
    await writeFile(file, 'meeting notes')
    await writeFile(tooLarge, Buffer.alloc(5_000_001))
    await writeFile(join(secretDir, 'private.txt'), 'private')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))

    expect(await uploads.choose(target, null, 'revision-1')).toBeNull()
    await expect(uploads.choose(target, tooLarge, 'revision-1')).rejects.toThrow('5,000,000')
    await expect(
      uploads.choose(target, join(secretDir, 'private.txt'), 'revision-1'),
    ).rejects.toThrow('machine-local')
    await expect(uploads.choose(target, userData, 'revision-1')).rejects.toThrow('regular file')

    const selection = await uploads.choose(target, file, 'revision-1')
    expect(selection).toMatchObject({ name: 'notes.txt', size: 13 })
    expect(selection?.operationId).toMatch(/^[0-9a-f-]{36}$/i)
    await uploads.dispose()
  })

  it('sends exact binary multipart bytes once and treats an unreadable success as uncertain', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'payload.bin')
    const bytes = Buffer.from([0, 0x80, 0xff, 0x41, 0x0d, 0x0a])
    await writeFile(file, bytes)
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(target, file, 'revision-1')
    if (!selection) throw new Error('native picker did not return the selected file')

    let uploadCount = 0
    let receivedBinary = false
    let releaseGenerate!: () => void
    let signalGenerateEntered!: () => void
    const generateGate = new Promise<void>((resolve) => {
      releaseGenerate = resolve
    })
    const generateEntered = new Promise<void>((resolve) => {
      signalGenerateEntered = resolve
    })
    const api = new GoogleApi({
      accessToken: async () => 'test-token',
      fetch: async (input, init) => {
        const url = String(input)
        if (url.includes('/calendarList/')) return Response.json({ accessRole: 'owner' })
        if (url.includes('/events/event-1'))
          return Response.json({
            id: 'event-1',
            etag: '"v1"',
            organizer: { self: true },
            attachments: [],
          })
        if (url.includes('/generateIds')) {
          signalGenerateEntered()
          await generateGate
          return new Response(JSON.stringify({ ids: ['pre-generated-id'] }), { status: 200 })
        }
        if (url.includes('/upload/drive/v3/files')) {
          uploadCount++
          expect(init?.headers).toMatchObject({
            Authorization: 'Bearer test-token',
          })
          expect(String(new Headers(init?.headers).get('Content-Type'))).toMatch(
            /^multipart\/related; boundary=/,
          )
          const sent = Buffer.from(await new Response(init?.body).arrayBuffer())
          receivedBinary = sent.includes(bytes)
          // A 2xx with malformed JSON may represent a completed write.
          return new Response('{not json', { status: 200 })
        }
        throw new Error(`unexpected request: ${url}`)
      },
    })
    const validate = async () => undefined
    const submitted = uploads.submit(
      selection.operationId,
      target,
      api,
      validate,
      validate,
      'revision-1',
    )
    await generateEntered
    await expect(
      uploads.submit(selection.operationId, target, api, validate, validate, 'revision-1'),
    ).rejects.toThrow('already in progress')
    releaseGenerate()
    const result = await submitted
    expect(uploadCount).toBe(1)
    expect(receivedBinary).toBe(true)
    expect(result.upload).toBe('unknown')
    expect(result.driveUrl).toContain('pre-generated-id')

    const restarted = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const recovered = await restarted.status(target, api, validate)
    expect(recovered?.upload).toBe('unknown')
    expect(uploadCount).toBe(1)
    await uploads.dispose()
    await restarted.dispose()
  })

  it('fails closed when a persisted recovery record is corrupt', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(target, file, 'revision-1')
    if (!selection) throw new Error('native picker did not return the selected file')
    await uploads.dispose()
    await writeFile(
      join(userData, `google-local-event-upload-${selection.operationId}.json`),
      '{broken',
    )
    const restarted = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const api = new GoogleApi({ accessToken: async () => 'test-token' })
    await expect(restarted.status(target, api, async () => undefined)).rejects.toThrow()
    await restarted.dispose()
  })

  it('checks Calendar editability before Drive dispatch and rejects malformed reserved IDs', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(target, file, 'revision-1')
    if (!selection) throw new Error('native picker did not return the selected file')
    let uploadsDispatched = 0
    let refuse = true
    const api = new GoogleApi({
      accessToken: async () => 'test-token',
      fetch: async (input) => {
        const url = String(input)
        if (url.includes('/calendarList/')) return Response.json({ accessRole: 'reader' })
        if (url.includes('/events/event-1'))
          return Response.json({
            id: 'event-1',
            etag: '"v1"',
            organizer: { self: true },
            attachments: [],
          })
        if (url.includes('/generateIds'))
          return Response.json({ ids: [refuse ? 'unused' : 'bad id'] })
        if (url.includes('/upload/drive/v3/files')) uploadsDispatched++
        throw new Error(`unexpected request: ${url}`)
      },
    })
    const validate = async () => undefined
    await expect(
      uploads.submit(selection.operationId, target, api, validate, validate, 'revision-1'),
    ).rejects.toThrow('cannot be changed')
    expect(uploadsDispatched).toBe(0)

    refuse = false
    const editableApi = new GoogleApi({
      accessToken: async () => 'test-token',
      fetch: async (input) => {
        const url = String(input)
        if (url.includes('/calendarList/')) return Response.json({ accessRole: 'owner' })
        if (url.includes('/events/event-1'))
          return Response.json({
            id: 'event-1',
            etag: '"v1"',
            organizer: { self: true },
            attachments: [],
          })
        if (url.includes('/generateIds')) return Response.json({ ids: ['bad id'] })
        if (url.includes('/upload/drive/v3/files')) uploadsDispatched++
        throw new Error(`unexpected request: ${url}`)
      },
    })
    await expect(
      uploads.submit(selection.operationId, target, editableApi, validate, validate, 'revision-1'),
    ).rejects.toThrow('valid Drive file ID')
    expect(uploadsDispatched).toBe(0)
    await uploads.dispose()
  })

  it('will not submit a staged file through a replacement account binding', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(target, file, 'revision-before-reconnect')
    if (!selection) throw new Error('native picker did not return the selected file')
    const api = new GoogleApi({
      accessToken: async () => 'test-token',
      fetch: async () => {
        throw new Error('must not dispatch')
      },
    })
    await expect(
      uploads.submit(
        selection.operationId,
        target,
        api,
        async () => undefined,
        async () => undefined,
        'revision-after-reconnect',
      ),
    ).rejects.toThrow('earlier Google connection')
    await uploads.dispose()
  })
})
