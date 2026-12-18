import { createServer } from 'node:http'
import { CLOSE_PAGE, type LoopbackServer } from './loopback-flow'

export function listenLoopback(): Promise<LoopbackServer> {
  return new Promise((resolve, reject) => {
    let deliver: ((params: Record<string, string>) => void) | null = null
    let pending: Record<string, string> | null = null

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const params: Record<string, string> = {}
      for (const [k, v] of url.searchParams) params[k] = v

      if (Object.keys(params).length === 0) {
        res.writeHead(204).end()
        return
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html><meta charset="utf-8"><title>Holi</title><p>${CLOSE_PAGE}</p>`)

      if (deliver !== null) deliver(params)
      else pending = params
    })

    server.once('error', reject)

    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        reject(new Error('the loopback listener did not report a port'))
        return
      }

      resolve({
        port: address.port,
        waitForRedirect: () =>
          new Promise<Record<string, string>>((resolveRedirect) => {
            if (pending !== null) resolveRedirect(pending)
            else deliver = resolveRedirect
          }),
        close: () => {
          server.closeAllConnections()
          server.close()
        },
      })
    })
  })
}
