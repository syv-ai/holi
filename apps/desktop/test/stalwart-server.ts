import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { Duplex } from 'node:stream'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

import type { TestContext } from 'vitest'

const image =
  'stalwartlabs/stalwart:v0.15.5@sha256:dcf575db2d53d9ef86d6ced8abe4ba491984659a0f8862cc6079ee7b41c3c568'
const docker = async (...args: string[]) =>
  (await promisify(execFile)('docker', args, { timeout: 60000 })).stdout.trim()

export async function startStalwart({
  signal,
  onTestFinished,
}: Pick<TestContext, 'signal' | 'onTestFinished'>) {
  const cert = await readFile(
    new URL('../src/plugins/open-standards/test/fixtures/server.crt', import.meta.url),
  )
  const key = await readFile(
    new URL('../src/plugins/open-standards/test/fixtures/server.key', import.meta.url),
  )
  const password = randomUUID()
  const bobPassword = randomUUID()
  const admin = randomUUID()
  let count = 0
  signal.throwIfAborted()
  const creation = docker(
    'create',
    '--network',
    'none',
    '--entrypoint',
    '/usr/local/bin/stalwart',
    image,
    '--config',
    '/tmp/server.toml',
  )
  let removing: Promise<void> | undefined
  const remove = () =>
    (removing ??= creation.then(async (id) => {
      await docker('rm', '-fv', id)
    }))
  onTestFinished(remove)
  const container = await creation
  signal.throwIfAborted()
  function backend(method: string, path: string, headers: http.OutgoingHttpHeaders, body: Buffer) {
    return new Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }>(
      (resolve, reject) => {
        const child = spawn(
          'docker',
          [
            'exec',
            '-i',
            container,
            'bash',
            '-c',
            'exec 3<>/dev/tcp/127.0.0.1/8080 || exit 1; cat <&3 & cat >&3; wait',
          ],
          { timeout: 12000, signal },
        )
        const socket = Duplex.from({ readable: child.stdout, writable: child.stdin })
        child.on('error', reject)
        const req = http.request(
          {
            method,
            path,
            headers: { ...headers, connection: 'close' },
            createConnection: () => socket,
          },
          (res) => {
            const parts: Buffer[] = []
            res
              .on('data', (chunk) => parts.push(chunk))
              .on('error', reject)
              .on('end', () =>
                resolve({
                  status: res.statusCode!,
                  headers: res.headers,
                  body: Buffer.concat(parts),
                }),
              )
          },
        )
        req
          .on('finish', () => child.stdin.end())
          .on('error', reject)
          .end(body)
      },
    )
  }
  const server = https.createServer({ key, cert }, async (req, res) => {
    count++
    try {
      const parts: Buffer[] = []
      for await (const chunk of req) parts.push(chunk)
      const reply = await backend(req.method!, req.url!, req.headers, Buffer.concat(parts))

      res.writeHead(reply.status, reply.headers).end(reply.body)
    } catch {
      res.destroy()
    }
  })
  const original = https.globalAgent.options.ca
  const close = async () => {
    https.globalAgent.options.ca = original
    server.closeAllConnections()
    server.close()
    await remove()
  }
  onTestFinished(close)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing port')
    const origin = 'https://localhost:' + address.port
    https.globalAgent.options.ca = cert
    const config = `[server]
hostname = "mail.example.org"
[http]
url = "'${origin}'"
[server.listener.http]
protocol = "http"
bind = "127.0.0.1:8080"
[storage]
data = "rocksdb"
fts = "rocksdb"
blob = "rocksdb"
lookup = "rocksdb"
directory = "internal"
[store.rocksdb]
type = "rocksdb"
path = "/tmp/data"
[directory.internal]
type = "internal"
store = "rocksdb"
[authentication.fallback-admin]
user = "admin"
secret = "${admin}"
`
    const dir = await mkdtemp(join(tmpdir(), 'holi-stalwart-'))
    try {
      await writeFile(join(dir, 'server.toml'), config, { mode: 0o600 })
      await docker('cp', join(dir, 'server.toml'), container + ':/tmp/server.toml')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    const ready = async () => {
      const deadline = Date.now() + 10000
      while (Date.now() < deadline) {
        signal.throwIfAborted()
        try {
          const r = await backend(
            'GET',
            '/.well-known/jmap',
            { host: 'localhost' },
            Buffer.alloc(0),
          )
          if (r.status === 307) return
        } catch {}
        await delay(200, undefined, { signal })
      }
      throw Error('Stalwart failed to start')
    }
    signal.throwIfAborted()
    await docker('start', container)
    await ready()
    async function manage(method: string, path: string, data: unknown) {
      signal.throwIfAborted()
      const body = Buffer.from(JSON.stringify(data))
      const response = await backend(
        method,
        '/api/principal' + path,
        {
          authorization: 'Basic ' + Buffer.from('admin:' + admin).toString('base64'),
          'content-type': 'application/json',
          'content-length': body.length,
        },
        body,
      )
      if (response.status !== 200 || JSON.parse(response.body.toString()).error)
        throw Error(
          'Stalwart provisioning failed: ' + method + ' ' + path + ' (' + response.status + ')',
        )
    }
    await manage('POST', '', { type: 'domain', name: 'example.org' })
    for (const name of ['alice@example.org', 'bob@example.org'])
      await manage('POST', '', {
        type: 'individual',
        name,
        emails: [name],
        secrets: [name === 'alice@example.org' ? password : bobPassword],
        roles: ['user'],
      })
    const restart = async () => {
      await docker('restart', '-t', '3', container)
      await ready()
    }
    return {
      origin,
      password,
      bobPassword,
      requests: () => count,
      restart,
      async rotateAlice() {
        const next = randomUUID()
        await manage('PATCH', '/alice@example.org', [
          { action: 'set', field: 'secrets', value: [next] },
        ])
        return next
      },
      async putContact(name: string) {
        const body = Buffer.from(
          [
            'BEGIN:VCARD',
            'VERSION:3.0',
            'UID:test',
            'FN:' + name,
            'EMAIL:contact@example.org',
            'END:VCARD',
            '',
          ].join('\r\n'),
        )
        const r = await backend(
          'PUT',
          '/dav/card/alice%40example.org/default/contact.vcf',
          {
            authorization:
              'Basic ' + Buffer.from('alice@example.org:' + password).toString('base64'),
            'content-type': 'text/vcard',
            'content-length': body.length,
          },
          body,
        )
        if (r.status >= 300) throw Error('CardDAV PUT ' + r.status)
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
