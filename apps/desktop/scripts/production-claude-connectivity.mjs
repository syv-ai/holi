import { createServer } from 'node:http'
import { connect as connectSocket } from 'node:net'
import { lstat } from 'node:fs/promises'

const destinations = new Map([
  ['api.anthropic.com:443', 'api.anthropic.com'],
  ['platform.claude.com:443', 'platform.claude.com'],
])
const port = 443
const timeoutMs = 5000

function listen(server, options) {
  return new Promise((resolve, reject) => {
    const failed = (error) => reject(error)
    server.once('error', failed)
    server.listen(options, () => {
      server.removeListener('error', failed)
      resolve()
    })
  })
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) return resolve()
    server.close(() => resolve())
  })
}

function reject(socket, status = 403) {
  socket.end(`HTTP/1.1 ${status} Forbidden\r\nConnection: close\r\n\r\n`)
}

function connectHandler({ authenticate, dial }) {
  return async (request, client, head) => {
    if (request.method !== 'CONNECT' || !destinations.has(request.url)) {
      reject(client, 400)
      return
    }
    if (!authenticate(request)) {
      reject(client, 403)
      return
    }
    try {
      const upstream = await dial(destinations.get(request.url))
      if (client.destroyed) {
        upstream.destroy()
        return
      }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      client.pipe(upstream)
      upstream.pipe(client)
      const close = () => {
        client.destroy()
        upstream.destroy()
      }
      client.once('close', close)
      upstream.once('close', close)
    } catch {
      reject(client, 502)
    }
  }
}

function createLifecycle(server, active, counters) {
  let closing
  const close = () => {
    if (closing) return closing
    closing = (async () => {
      for (const socket of active) socket.destroy()
      await closeServer(server)
    })()
    return closing
  }
  return {
    close,
    get receipt() {
      return { accepted: counters.accepted, rejected: counters.rejected }
    },
  }
}

export async function startClaudeEndpoint({ path, token }) {
  if (typeof path !== 'string' || path.length === 0 || typeof token !== 'string' || !token)
    throw new Error('Claude endpoint configuration is invalid')
  await lstat(path).then(
    () => {
      throw new Error('Claude endpoint socket path already exists')
    },
    (error) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  const active = new Set()
  const counters = { accepted: 0, rejected: 0 }
  const server = createServer({ maxHeaderSize: 4096 }, (_request, response) =>
    response.writeHead(403, { Connection: 'close' }).end(),
  )
  server.on('connection', (socket) => {
    socket.on('error', () => socket.destroy())
    if (active.size >= 32) return socket.destroy()
    active.add(socket)
    socket.once('close', () => active.delete(socket))
    socket.setTimeout(timeoutMs, () => socket.destroy())
  })
  server.on(
    'connect',
    connectHandler({
      authenticate: (request) => {
        const valid = request.headers['x-holi-connect-token'] === token
        if (valid) counters.accepted += 1
        else counters.rejected += 1
        return valid
      },
      dial: (host) =>
        new Promise((resolve, rejectDial) => {
          const upstream = connectSocket({ host, port })
          active.add(upstream)
          upstream.once('close', () => active.delete(upstream))
          upstream.setTimeout(timeoutMs, () => upstream.destroy(new Error('timeout')))
          upstream.once('connect', () => resolve(upstream))
          upstream.once('error', rejectDial)
        }),
    }),
  )
  const lifecycle = createLifecycle(server, active, counters)
  try {
    await listen(server, path)
  } catch (error) {
    await lifecycle.close()
    throw error
  }
  return {
    close: lifecycle.close,
    get receipt() {
      return lifecycle.receipt
    },
  }
}

export async function startClaudeLoginProxy({ path, token, authorize, proxyPort = 0 }) {
  if (typeof path !== 'string' || typeof token !== 'string' || typeof authorize !== 'function')
    throw new Error('Claude login proxy configuration is invalid')
  const active = new Set()
  const counters = { accepted: 0, rejected: 0 }
  const server = createServer({ maxHeaderSize: 4096 }, (_request, response) =>
    response.writeHead(403, { Connection: 'close' }).end(),
  )
  server.on('connection', (socket) => {
    socket.on('error', () => socket.destroy())
    if (active.size >= 32) return socket.destroy()
    active.add(socket)
    socket.once('close', () => active.delete(socket))
    socket.setTimeout(timeoutMs, () => socket.destroy())
  })
  server.on('connect', async (request, client, head) => {
    if (request.method !== 'CONNECT' || !destinations.has(request.url)) {
      counters.rejected += 1
      reject(client, 400)
      return
    }
    try {
      if ((await authorize(client)) !== true || client.destroyed) {
        counters.rejected += 1
        reject(client)
        return
      }
      const upstream = connectSocket(path)
      active.add(upstream)
      upstream.once('close', () => active.delete(upstream))
      upstream.setTimeout(timeoutMs, () => upstream.destroy(new Error('timeout')))
      await new Promise((resolve, rejectConnect) => {
        upstream.once('connect', resolve)
        upstream.once('error', rejectConnect)
      })
      if (client.destroyed) {
        upstream.destroy()
        return
      }
      upstream.write(
        `CONNECT ${request.url} HTTP/1.1\r\nHost: ${request.url}\r\nX-Holi-Connect-Token: ${token}\r\n\r\n`,
      )
      let header = ''
      const onData = (chunk) => {
        header += chunk.toString('latin1')
        if (header.length > 4096) return upstream.destroy()
        const end = header.indexOf('\r\n\r\n')
        if (end < 0) return
        upstream.removeListener('data', onData)
        const status = header.slice(0, end).split('\r\n', 1)[0]
        if (!/^HTTP\/1\.1 200\b/.test(status)) {
          counters.rejected += 1
          reject(client, 502)
          upstream.destroy()
          return
        }
        counters.accepted += 1
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        const trailing = Buffer.from(header.slice(end + 4), 'latin1')
        if (head.length) upstream.write(head)
        if (trailing.length) client.write(trailing)
        client.pipe(upstream)
        upstream.pipe(client)
      }
      upstream.on('data', onData)
      upstream.once('close', () => {
        if (!client.destroyed) client.destroy()
      })
      client.once('close', () => upstream.destroy())
    } catch {
      counters.rejected += 1
      reject(client, 502)
    }
  })
  const lifecycle = createLifecycle(server, active, counters)
  await listen(server, { host: '127.0.0.1', port: proxyPort })
  return {
    port: server.address().port,
    close: lifecycle.close,
    get receipt() {
      return lifecycle.receipt
    },
  }
}
