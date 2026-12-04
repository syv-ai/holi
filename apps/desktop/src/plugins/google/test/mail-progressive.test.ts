import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { GoogleApi } from '../main/api'
import { openGoogleCache, type GoogleCache } from '../main/cache'
import { createGoogleData } from '../main/data'

let directory: string
let cache: GoogleCache
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'holi-progressive-'))
  cache = openGoogleCache(join(directory, 'mail.db'))
  cache.ensureShape()
})
afterEach(async () => {
  cache.close()
  await rm(directory, { recursive: true, force: true })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function server() {
  const requests: URL[] = []
  const labels = deferred<Response>()
  const labelsStarted = deferred<void>()
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    requests.push(url)
    const endpoint = url.pathname.split('/users/me/')[1]
    if (endpoint === 'profile') return Response.json({ historyId: '100' })
    if (endpoint === 'settings/sendAs')
      return Response.json({ sendAs: [{ sendAsEmail: 'me@example.test' }] })
    if (endpoint === 'labels') {
      labelsStarted.resolve()
      return labels.promise
    }
    if (endpoint === 'threads') {
      if (url.searchParams.get('q')?.startsWith('has:attachment'))
        return Response.json({ threads: [] })
      return Response.json(
        url.searchParams.has('pageToken')
          ? { threads: [{ id: 'a2' }] }
          : { threads: [{ id: 'a1' }], nextPageToken: 'next' },
      )
    }
    if (endpoint?.startsWith('threads/')) {
      const id = endpoint.slice('threads/'.length)
      return Response.json({
        id,
        messages: [
          {
            id: id === 'a1' ? 'b1' : 'b2',
            threadId: id,
            internalDate: '1700000000000',
            labelIds: ['INBOX', 'Label_1'],
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'Subject', value: 'A readable message' },
                { name: 'From', value: 'Ada <ada@example.test>' },
                { name: 'To', value: 'me@example.test' },
                { name: 'Date', value: 'Tue, 14 Nov 2023 22:13:20 +0000' },
              ],
            },
          },
        ],
      })
    }
    throw new Error('Unexpected request: ' + url)
  }
  const data = createGoogleData({
    api: () => new GoogleApi({ accessToken: async () => 'fixture', fetch }),
    cache,
  })
  return { data, requests, labels, labelsStarted }
}

test('basic mail is usable before labels and aliases, then details reuse the metadata', async () => {
  const rig = server()
  const first = await rig.data.threads(
    { limit: 3 },
    { basic: true, uiList: { owner: 'test', request: { loadedIds: [] } } },
  )
  expect(first.threads).toMatchObject([
    {
      id: 'a1',
      subject: 'A readable message',
      labels: [],
      detailsPending: true,
      automationUnknown: true,
    },
  ])
  expect(rig.requests.every((url) => !/labels|sendAs|messages/.test(url.pathname))).toBe(true)
  const pending = rig.data.mailListDetails(['a1'])
  await rig.labelsStarted.promise
  rig.labels.resolve(Response.json({ labels: [{ id: 'Label_1', type: 'user', name: 'Projects' }] }))
  await expect(pending).resolves.toMatchObject([
    { id: 'a1', labels: ['Projects'], addressedAs: 'to', detailsPending: false },
  ])
  expect(rig.requests.filter((url) => url.pathname.endsWith('/threads/a1'))).toHaveLength(1)
})

test('a resized viewport can continue the same basic list', async () => {
  const rig = server()
  const first = await rig.data.threads(
    { limit: 3 },
    { basic: true, uiList: { owner: 'test', request: { loadedIds: [] } } },
  )
  const second = await rig.data.threads(
    { limit: 8, pageToken: first.nextPageToken! },
    {
      basic: true,
      uiList: { owner: 'test', request: { loadedIds: ['a1'], cursor: first.uiList!.cursor } },
    },
  )
  expect(second.threads.map(({ id }) => id)).toEqual(['a2'])
  expect(second.nextPageToken).toBeNull()
  expect(
    rig.requests
      .filter((url) => url.pathname.endsWith('/threads'))
      .map((url) => url.searchParams.get('maxResults')),
  ).toEqual(['3', '8'])
})

test('details cannot publish after their account binding changes', async () => {
  const rig = server()
  await rig.data.threads({}, { basic: true, uiList: { owner: 'test', request: { loadedIds: [] } } })
  let current = true
  const pending = rig.data.mailListDetails(['a1'], () => {
    if (!current) throw new Error('account changed')
  })
  await rig.labelsStarted.promise
  current = false
  rig.labels.resolve(Response.json({ labels: [] }))
  await expect(pending).rejects.toThrow('account changed')
})
