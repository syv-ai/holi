import { createHash } from 'node:crypto'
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

    expect(
      await uploads.choose(
        'owner/repo',
        target,
        async () => null,
        'revision-1',
        async () => undefined,
      ),
    ).toBeNull()
    await expect(
      uploads.choose(
        'owner/repo',
        target,
        async () => tooLarge,
        'revision-1',
        async () => undefined,
      ),
    ).rejects.toThrow('5,000,000')
    await expect(
      uploads.choose(
        'owner/repo',
        target,
        async () => join(secretDir, 'private.txt'),
        'revision-1',
        async () => undefined,
      ),
    ).rejects.toThrow('machine-local')
    await expect(
      uploads.choose(
        'owner/repo',
        target,
        async () => userData,
        'revision-1',
        async () => undefined,
      ),
    ).rejects.toThrow('regular file')

    const selection = await uploads.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-1',
      async () => undefined,
    )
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
    const selection = await uploads.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-1',
      async () => undefined,
    )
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
      'owner/repo',
      selection.operationId,
      target,
      api,
      validate,
      validate,
      'revision-1',
    )
    await generateEntered
    const inProgress = await uploads.status('owner/repo', target, api, validate, validate)
    expect(inProgress).toMatchObject({ pending: true, phase: 'staged' })
    await expect(
      uploads.submit(
        'owner/repo',
        selection.operationId,
        target,
        api,
        validate,
        validate,
        'revision-1',
      ),
    ).rejects.toThrow('already in progress')
    releaseGenerate()
    const result = await submitted
    expect(uploadCount).toBe(1)
    expect(receivedBinary).toBe(true)
    expect(result.upload).toBe('unknown')
    expect(result.driveUrl).toContain('pre-generated-id')

    const restarted = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const recovered = await restarted.status('owner/repo', target, api, validate, validate)
    expect(recovered?.upload).toBe('unknown')
    await expect(
      restarted.submit(
        'owner/repo',
        selection.operationId,
        target,
        api,
        validate,
        validate,
        'revision-1',
      ),
    ).resolves.toMatchObject({ upload: 'unknown' })
    const anotherSelection = await restarted.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-1',
      validate,
    )
    expect(anotherSelection).not.toBeNull()
    expect(uploadCount).toBe(1)
    await uploads.dispose()
    await restarted.dispose()
  })

  it('confirms the uploaded bytes before attaching the existing Drive file', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'meeting.bin')
    const bytes = Buffer.from([0, 0x80, 0xff, 0x41])
    const md5Checksum = createHash('md5').update(bytes).digest('hex')
    await writeFile(file, bytes)
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-1',
      async () => undefined,
    )
    if (!selection) throw new Error('native picker did not return the selected file')
    let attachments: Array<{ fileId: string; fileUrl: string }> = []
    let uploadedBody = false
    const api = new GoogleApi({
      accessToken: async () => 'test-token',
      fetch: async (input, init) => {
        const url = String(input)
        if (url.includes('/calendarList/')) return Response.json({ accessRole: 'owner' })
        if (url.includes('/events/event-1') && init?.method === 'PATCH') {
          attachments = (
            JSON.parse(String(init.body)) as { attachments: typeof attachments }
          ).attachments.map((item) => ({ ...item, fileId: 'drive-file-id' }))
          return Response.json({ id: 'event-1' })
        }
        if (url.includes('/events/event-1'))
          return Response.json({
            id: 'event-1',
            etag: '"v1"',
            organizer: { self: true },
            attachments,
          })
        if (url.includes('/generateIds')) return Response.json({ ids: ['drive-file-id'] })
        if (url.includes('/upload/drive/v3/files')) {
          const sent = Buffer.from(await new Response(init?.body).arrayBuffer())
          uploadedBody = sent.includes(bytes)
          return Response.json({ id: 'drive-file-id', size: String(bytes.length), md5Checksum })
        }
        if (url.includes('/drive/v3/files/drive-file-id'))
          return Response.json({
            id: 'drive-file-id',
            name: 'meeting.bin',
            mimeType: 'application/octet-stream',
            webViewLink: 'https://drive.google.com/file/d/drive-file-id',
            capabilities: { canShare: true },
          })
        throw new Error(`unexpected request: ${url}`)
      },
    })
    const result = await uploads.submit(
      'owner/repo',
      selection.operationId,
      target,
      api,
      async () => undefined,
      async () => undefined,
      'revision-1',
    )
    expect(uploadedBody).toBe(true)
    expect(result).toMatchObject({
      upload: 'confirmed',
      phase: 'complete',
      attachment: { attachmentStatus: 'attached', calendarWriteStatus: 'confirmed' },
    })
    expect(attachments).toEqual([
      {
        fileId: 'drive-file-id',
        fileUrl: 'https://drive.google.com/file/d/drive-file-id',
        title: 'meeting.bin',
        mimeType: 'application/octet-stream',
      },
    ])
    const observed = await uploads.status(
      'owner/repo',
      target,
      api,
      async () => undefined,
      async () => undefined,
    )
    expect(observed?.attachment).toEqual(result.attachment)
    expect(observed?.accessCheck).toMatchObject({ attachmentStatus: 'attached' })
    await uploads.dispose()
  })

  it('fails closed when a persisted recovery record is corrupt', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-1',
      async () => undefined,
    )
    if (!selection) throw new Error('native picker did not return the selected file')
    await uploads.dispose()
    await writeFile(
      join(userData, `google-local-event-upload-${selection.operationId}.json`),
      '{broken',
    )
    const restarted = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const api = new GoogleApi({ accessToken: async () => 'test-token' })
    await expect(
      restarted.status(
        'owner/repo',
        target,
        api,
        async () => undefined,
        async () => undefined,
      ),
    ).rejects.toThrow()
    await restarted.dispose()
  })

  it('checks Calendar editability before Drive dispatch and rejects malformed reserved IDs', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-1',
      async () => undefined,
    )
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
      uploads.submit(
        'owner/repo',
        selection.operationId,
        target,
        api,
        validate,
        validate,
        'revision-1',
      ),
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
      uploads.submit(
        'owner/repo',
        selection.operationId,
        target,
        editableApi,
        validate,
        validate,
        'revision-1',
      ),
    ).rejects.toThrow('valid Drive file ID')
    expect(uploadsDispatched).toBe(0)
    await uploads.dispose()
  })

  it('reserves the event during the native picker and retires a late picker result', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    let release!: (path: string) => void
    let entered!: () => void
    const pickerEntered = new Promise<void>((resolve) => {
      entered = resolve
    })
    const picked = new Promise<string>((resolve) => {
      release = resolve
    })
    const choosing = uploads.choose(
      'owner/repo',
      target,
      async () => {
        entered()
        return picked
      },
      'revision-1',
      async () => undefined,
    )
    await pickerEntered
    await expect(
      uploads.choose(
        'owner/repo',
        target,
        async () => file,
        'revision-1',
        async () => undefined,
      ),
    ).rejects.toThrow('already in progress')
    const disposing = uploads.dispose()
    await disposing
    await expect(choosing).rejects.toThrow('no longer available')
    release(file)
    await Promise.resolve()
  })

  it('cancels a preflight operation terminally so its reserved selection cannot dispatch', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-1',
      async () => undefined,
    )
    if (!selection) throw new Error('native picker did not return the selected file')
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let postCount = 0
    const api = new GoogleApi({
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
        if (url.includes('/generateIds')) {
          entered()
          await gate
          return Response.json({ ids: ['reserved-id'] })
        }
        if (url.includes('/upload/drive/v3/files')) postCount++
        throw new Error(`unexpected request: ${url}`)
      },
    })
    const validate = async () => undefined
    const submitted = uploads.submit(
      'owner/repo',
      selection.operationId,
      target,
      api,
      validate,
      validate,
      'revision-1',
    )
    await started
    await uploads.cancel('owner/repo', selection.operationId, target)
    await expect(submitted).rejects.toThrow()
    await expect(
      uploads.submit(
        'owner/repo',
        selection.operationId,
        target,
        api,
        validate,
        validate,
        'revision-1',
      ),
    ).rejects.toThrow('no longer available')
    release()
    expect(postCount).toBe(0)
    await uploads.dispose()
  })

  it('keeps disk and memory blocked after reservation persistence failures', async () => {
    for (const failedStage of ['before-write', 'before-rename', 'after-rename'] as const) {
      const userData = await temporaryDirectory()
      const file = join(userData, 'notes.txt')
      await writeFile(file, 'notes')
      let failNext = false
      let failed = false
      const uploads = createLocalEventUploads(
        userData,
        createPermissionReceipts(userData),
        async (stage) => {
          if (failNext && !failed && stage === failedStage) {
            failed = true
            throw new Error('injected storage failure')
          }
        },
      )
      const selection = await uploads.choose(
        'owner/repo',
        target,
        async () => file,
        'revision-1',
        async () => undefined,
      )
      if (!selection) throw new Error('native picker did not return the selected file')
      let postCount = 0
      const api = new GoogleApi({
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
          if (url.includes('/generateIds')) {
            failNext = true
            return Response.json({ ids: [`reserved-${failedStage}`] })
          }
          if (url.includes('/drive/v3/files/')) return new Response('not found', { status: 404 })
          if (url.includes('/upload/drive/v3/files')) postCount++
          throw new Error(`unexpected request: ${url}`)
        },
      })
      const validate = async () => undefined
      await expect(
        uploads.submit(
          'owner/repo',
          selection.operationId,
          target,
          api,
          validate,
          validate,
          'revision-1',
        ),
      ).rejects.toThrow()
      expect(failed).toBe(true)
      expect(postCount).toBe(0)
      await uploads.dispose()
      const restarted = createLocalEventUploads(userData, createPermissionReceipts(userData))
      const recovered = await restarted.status('owner/repo', target, api, validate, validate)
      expect(recovered?.cancelled || recovered?.upload === 'unknown').toBe(true)
      expect(postCount).toBe(0)
      await restarted.dispose()
    }
  })

  it('scopes journal lookup and cancellation to the trusted vault remote', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(
      'owner/first',
      target,
      async () => file,
      'revision-1',
      async () => undefined,
    )
    if (!selection) throw new Error('native picker did not return the selected file')
    const api = new GoogleApi({ accessToken: async () => 'test-token' })
    expect(
      await uploads.status(
        'owner/second',
        target,
        api,
        async () => undefined,
        async () => undefined,
      ),
    ).toBeNull()
    await uploads.cancel('owner/second', selection.operationId, target)
    expect(
      (
        await uploads.status(
          'owner/first',
          target,
          api,
          async () => undefined,
          async () => undefined,
        )
      )?.operationId,
    ).toBe(selection.operationId)
    await uploads.dispose()
  })

  it('will not submit a staged file through a replacement account binding', async () => {
    const userData = await temporaryDirectory()
    const file = join(userData, 'notes.txt')
    await writeFile(file, 'notes')
    const uploads = createLocalEventUploads(userData, createPermissionReceipts(userData))
    const selection = await uploads.choose(
      'owner/repo',
      target,
      async () => file,
      'revision-before-reconnect',
      async () => undefined,
    )
    if (!selection) throw new Error('native picker did not return the selected file')
    const api = new GoogleApi({
      accessToken: async () => 'test-token',
      fetch: async () => {
        throw new Error('must not dispatch')
      },
    })
    await expect(
      uploads.submit(
        'owner/repo',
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
