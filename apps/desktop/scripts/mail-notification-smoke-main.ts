import { app } from 'electron'
import { mkdir, access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMailAttention } from '../src/plugins/google/main/mail-attention'
import { GoogleApi } from '../src/plugins/google/main/api'
import { showNotification } from '../src/main/notifications'

const runtime = process.env.HOLI_MAIL_SMOKE_RUNTIME!
const userData = join(runtime, 'user-data')

const response = (data: unknown): Response =>
  new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

const waitForFile = async (name: string): Promise<void> => {
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    try {
      await access(join(runtime, name))
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${name}`)
}

const run = async (): Promise<void> => {
  await mkdir(userData, { recursive: true, mode: 0o700 })
  app.setPath('userData', userData)
  await app.whenReady()
  const session = { accountSub: 'synthetic-mail-account' }
  const grant = {}
  let arrivals: string[] = []
  let sequence = 0
  let cursor = 0
  let latestNotice = 0
  let noticeSequence = 0
  const api = new GoogleApi({
    accessToken: async () => 'synthetic-token',
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/labels/INBOX'))
        return response({ threadsUnread: 6, threadsTotal: 6 })
      if (url.pathname.endsWith('/profile')) return response({ historyId: String(cursor) })
      if (url.pathname.endsWith('/history')) {
        const start = Number(url.searchParams.get('startHistoryId'))
        const ids = arrivals.filter((id) => Number(id.slice(1)) > start)
        cursor = sequence
        return response({
          historyId: String(cursor),
          history: ids.map((id) => ({ id: id.slice(1), messagesAdded: [{ message: { id } }] })),
        })
      }
      const match = url.pathname.match(/\/messages\/(m\d+)$/u)
      if (match)
        return response({
          id: match[1],
          labelIds: ['INBOX', 'UNREAD'],
          payload: {
            headers: [
              { name: 'From', value: 'Ada Holm <ada@example.test>' },
              { name: 'Subject', value: 'Synthetic subject' },
            ],
          },
        })
      throw new Error(`Unexpected synthetic Google request: ${url}`)
    },
  })
  const attention = createMailAttention({
    sessionFor: async () => session,
    grantFor: () => grant,
    bindingFor: async () => ({ revision: 'synthetic-binding', isCurrent: () => true }),
    apiFor: () => api,
    schedule: () => () => {},
    log: (message) => console.error(message),
  })
  const lease = await attention.subscribe({
    remote: 'synthetic/vault',
    notifications: async () => ({ enabled: true, anonymize: false }),
    changed: () => {},
    notify: ({ title, body, replaceKey, onRetire }) => {
      const candidate = ++noticeSequence
      latestNotice = candidate
      showNotification({
        title,
        body,
        replaceKey,
        onRetire: () => {
          if (candidate === latestNotice)
            void writeFile(join(runtime, 'retired-current'), String(candidate)).catch((error) => {
              console.error(error)
              app.exit(1)
            })
          onRetire?.()
        },
      })
      return true
    },
  })
  let stopped = false
  try {
    await attention.refresh()
    await writeFile(join(runtime, 'ready'), 'ready', { flag: 'wx' })
    await waitForFile('continue-1')
    arrivals = ['m1']
    sequence = 1
    await attention.refresh()
    await waitForFile('continue-2')
    arrivals = ['m1', 'm2']
    sequence = 2
    await attention.refresh()
    await waitForFile('continue-3')
    arrivals = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']
    sequence = 6
    await attention.refresh()
    await waitForFile('continue-dismiss')
    await waitForFile('retired-current')
    arrivals = ['m7']
    sequence = 7
    await attention.refresh()
    await waitForFile('finish')
    await lease.stop()
    stopped = true
    await writeFile(join(runtime, 'completed'), 'success', { flag: 'wx' })
  } finally {
    if (!stopped) await lease.stop()
  }
}

run().then(
  () => app.quit(),
  (error: unknown) => {
    console.error(error)
    process.exitCode = 1
    app.quit()
  },
)
