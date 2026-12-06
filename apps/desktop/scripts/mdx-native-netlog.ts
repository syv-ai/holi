import assert from 'node:assert/strict'
import { app, BrowserWindow, session, netLog } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const transportNames =
  /^(HOST_RESOLVER|DNS_TRANSACTION|TCP_CONNECT|SSL_CONNECT|HTTP_TRANSACTION_(?:HTTP2_)?SEND_REQUEST|HTTP2_SESSION_SEND_HEADERS|SOCKET_BYTES_SENT|UDP_(?:CONNECT|BYTES_SENT|SEND)|P2P_.*(?:CONNECT|SEND|STUN)|QUIC_SESSION)/
const readTraffic = async (file: string) => {
  const log = JSON.parse(await readFile(file, 'utf8')) as {
    constants: { logEventTypes: Record<string, number> }
    events: Array<{ type: number; source: { id: number } }>
  }
  const names = new Map(Object.entries(log.constants.logEventTypes).map(([name, id]) => [id, name]))
  const transport = log.events.flatMap((event) => {
    const name = names.get(event.type)
    return name && transportNames.test(name) ? [{ name, source: event.source.id }] : []
  })
  return {
    events: log.events.length,
    transport,
    eventTypes: [...new Set(log.events.map((event) => names.get(event.type)))],
  }
}
export async function startMdxNativeTraffic(phase: string, url: string) {
  assert(!netLog.currentlyLogging, 'Another NetLog capture is already active')
  const guestLog = join(app.getPath('userData'), 'guest-network-' + randomUUID() + '.json')
  await netLog.startLogging(guestLog, { captureMode: 'default' })
  return async () => {
    await netLog.stopLogging()
    const guest = await readTraffic(guestLog)
    assert(guest.events > 0, `Chromium observer missed the ${phase} phase`)
    const controlLog = join(app.getPath('userData'), 'control-network-' + randomUUID() + '.json')
    await netLog.startLogging(controlLog, { captureMode: 'default' })
    const controlSession = session.fromPartition('mdx-network-control-' + randomUUID(), {
      cache: false,
    })
    const control = new BrowserWindow({
      show: false,
      webPreferences: {
        session: controlSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        control.loadURL(url),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Native network positive control timed out')),
            5000,
          )
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
      control.destroy()
      await netLog.stopLogging()
      await controlSession.clearStorageData()
      await controlSession.clearCache()
      await controlSession.closeAllConnections()
    }
    const positive = await readTraffic(controlLog)
    assert(
      positive.transport.some((event) =>
        /^HTTP_TRANSACTION_(?:HTTP2_)?SEND_REQUEST_HEADERS$/.test(event.name),
      ),
      'Chromium observer missed actual HTTP positive-control transmission: ' +
        JSON.stringify(positive),
    )
    assert.deepEqual(guest.transport, [], `${phase} phase reached Chromium transport`)
    return {
      source: 'Chromium NetLog, default capture mode',
      coverage: `Chromium network-stack events during ${phase} phase; not packet-level or all-OS evidence`,
      guest,
      positiveControl: { transportProtocol: new URL(url).protocol, ...positive },
      positiveControlObserved: true,
      deniedTransportEvents: guest.transport,
    }
  }
}
