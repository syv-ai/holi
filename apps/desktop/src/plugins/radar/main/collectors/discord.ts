/**
 * Discord (docs/features/radar.md, Sources), through a bot the person adds
 * to their server, with its own token: Discord lets no program read a
 * person's own messages, so a bot is the way in.
 *
 * - A message that mentions me, in any channel the bot can see.
 * - Every message in the bot's direct messages: a coworker handing me
 *   something, or a message I forwarded to the bot (Forward is how a DM
 *   between two people, which no bot can read, reaches Radar).
 *
 * Holi holds a gateway connection while it runs, so these arrive at once.
 * After Holi was closed, each sweep reads back through the channels named
 * in settings and the bot's DMs it knows, from where it left off (the
 * cursor). A mention goes when I write in that channel after it; anything
 * else stays until Done.
 *
 * The bot needs the Message Content intent switched on in Discord's
 * Developer Portal, or every message arrives empty.
 */
import { TRIAGE_TEXT_LIMIT } from '../../shared/triage'
import { MINUTE, why, type Collector } from './types'

const API = 'https://discord.com/api/v10'

/** GUILDS, GUILD_MESSAGES, DIRECT_MESSAGES, MESSAGE_CONTENT. */
const INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15)

/** How long an item from Discord stays when nothing closes it. */
const KEEP_MS = 14 * 24 * 60 * MINUTE

interface Author {
  id: string
  username: string
  global_name?: string | null
  bot?: boolean
}

/** The parts of a Discord message Radar reads.
 *  @public exported for its test */
export interface DiscordMessage {
  id: string
  channel_id: string
  guild_id?: string
  author: Author
  content: string
  timestamp: string
  mentions?: { id: string }[]
  message_snapshots?: { message: { content?: string } }[]
}

/** Where each channel was read up to, and the DM channels known. */
interface Cursor {
  after: Record<string, string>
  dms: string[]
}

function readCursor(raw: string | undefined): Cursor {
  try {
    const c = JSON.parse(raw ?? '') as Partial<Cursor>
    return {
      after: typeof c.after === 'object' && c.after !== null ? c.after : {},
      dms: Array.isArray(c.dms) ? c.dms.filter((d) => typeof d === 'string') : [],
    }
  } catch {
    return { after: {}, dms: [] }
  }
}

/** Snowflakes compare by time. */
const later = (a: string, b: string): boolean => BigInt(a) > BigInt(b)

const nameOf = (a: Author): string => a.global_name ?? a.username

/** A message's words, a forward's included.
 *  @public exported for its test */
export function messageText(m: DiscordMessage): string {
  const forwarded = (m.message_snapshots ?? [])
    .map((s) => s.message.content ?? '')
    .filter((t) => t !== '')
  return [m.content, ...forwarded.map((t) => `Forwarded:\n${t}`)]
    .filter((t) => t.trim() !== '')
    .join('\n\n')
}

/** The minimal WebSocket Radar uses: the platform's own. */
interface Socket {
  send(data: string): void
  close(code?: number): void
  addEventListener(type: 'message', cb: (e: { data: unknown }) => void): void
  addEventListener(type: 'close', cb: (e: { code: number }) => void): void
  addEventListener(type: 'error', cb: () => void): void
}

export interface DiscordDeps {
  token(): Promise<string | null>
  userId(): Promise<string>
  channels(): Promise<readonly string[]>
  fetch: typeof fetch
  socket?(url: string): Socket
  /** A message arrived on the gateway: sweep Discord soon. */
  heard(): void
  log(message: string): void
}

export interface DiscordCollector extends Collector {
  /** Close the gateway. */
  stop(): void
}

export function discordCollector(deps: DiscordDeps): DiscordCollector {
  const socketOf =
    deps.socket ??
    ((url: string) =>
      new (globalThis as unknown as { WebSocket: new (u: string) => Socket }).WebSocket(url))
  /** What the gateway delivered since the last sweep. */
  let heard: DiscordMessage[] = []
  let ws: Socket | null = null
  let beat: ReturnType<typeof setInterval> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let connectedWith: string | null = null
  let gatewayError: string | null = null
  /** The token the gateway refused, which is not tried again. */
  let refused: string | null = null
  let stopped = false
  let me: string | null = null

  const rest = async <T>(token: string, path: string, init: RequestInit = {}): Promise<T> => {
    const res = await deps.fetch(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    if (res.status === 401) throw new Error('Discord refused the bot token')
    if (res.status === 403) throw new Error(`the bot may not read ${path.split('/')[2] ?? path}`)
    if (!res.ok) throw new Error(`Discord answered ${res.status}`)
    return (await res.json()) as T
  }

  function close(): void {
    if (beat !== null) clearInterval(beat)
    beat = null
    ws?.close(1000)
    ws = null
  }

  function connect(token: string): void {
    close()
    connectedWith = token
    let seq: number | null = null
    void (async () => {
      try {
        const { url } = await rest<{ url: string }>(token, '/gateway/bot')
        if (stopped || connectedWith !== token) return
        const socket = socketOf(`${url}/?v=10&encoding=json`)
        ws = socket
        socket.addEventListener('message', (e) => {
          const msg = JSON.parse(String(e.data)) as {
            op: number
            d: unknown
            s: number | null
            t: string | null
          }
          if (msg.s !== null) seq = msg.s
          if (msg.op === 10) {
            const every = (msg.d as { heartbeat_interval: number }).heartbeat_interval
            beat = setInterval(() => socket.send(JSON.stringify({ op: 1, d: seq })), every)
            socket.send(
              JSON.stringify({
                op: 2,
                d: {
                  token,
                  intents: INTENTS,
                  properties: { os: 'macos', browser: 'holi', device: 'holi' },
                },
              }),
            )
          } else if (msg.op === 1) {
            socket.send(JSON.stringify({ op: 1, d: seq }))
          } else if (msg.op === 7 || msg.op === 9) {
            socket.close(4000)
          } else if (msg.op === 0 && msg.t === 'READY') {
            gatewayError = null
            me = (msg.d as { user: { id: string } }).user.id
          } else if (msg.op === 0 && msg.t === 'MESSAGE_CREATE') {
            heard.push(msg.d as DiscordMessage)
            deps.heard()
          }
        })
        socket.addEventListener('close', (e) => {
          if (beat !== null) clearInterval(beat)
          beat = null
          if (ws === socket) ws = null
          if (stopped || connectedWith !== token) return
          if (e.code === 4004 || e.code === 4014) {
            gatewayError =
              e.code === 4004
                ? 'Discord refused the bot token'
                : 'Turn on the Message Content intent for the bot in the Discord Developer Portal'
            refused = token
            connectedWith = null
            return
          }
          retry = setTimeout(() => connect(token), 30_000)
        })
        socket.addEventListener('error', () => deps.log('Discord gateway error'))
      } catch (e) {
        gatewayError = why(e)
        if (!stopped) retry = setTimeout(() => connect(token), 5 * MINUTE)
      }
    })()
  }

  return {
    source: 'discord',
    everyMs: 5 * MINUTE,
    stop() {
      stopped = true
      if (retry !== null) clearTimeout(retry)
      connectedWith = null
      close()
    },
    async sweep({ cursor: raw, previous, now }) {
      const token = await deps.token()
      if (token === null) {
        if (connectedWith !== null) {
          connectedWith = null
          close()
        }
        return { ok: false, off: 'No Discord bot token on this machine' }
      }
      const userId = (await deps.userId()).trim()
      if (userId === '') return { ok: false, off: 'Your Discord user id is not set' }
      if (connectedWith !== token && refused !== token) {
        gatewayError = null
        connect(token)
      }
      try {
        me ??= (await rest<{ id: string }>(token, '/users/@me')).id
        const cursor = readCursor(raw)
        // The bot's DM with me always exists: opening it is how forwards are
        // read back after Holi was closed.
        const mine = await rest<{ id: string }>(token, '/users/@me/channels', {
          method: 'POST',
          body: JSON.stringify({ recipient_id: userId }),
        })
        const dms = new Set([...cursor.dms, mine.id])
        const fresh = heard
        heard = []
        for (const m of fresh) if (m.guild_id === undefined) dms.add(m.channel_id)

        const read: DiscordMessage[] = [...fresh]
        for (const channel of new Set([...(await deps.channels()), ...dms])) {
          const after = cursor.after[channel]
          const page = await rest<DiscordMessage[]>(
            token,
            `/channels/${channel}/messages?limit=100${after === undefined ? '' : `&after=${after}`}`,
          ).catch((e: unknown) => {
            deps.log(`Discord channel ${channel}: ${why(e)}`)
            return []
          })
          read.push(...page)
        }

        const open = new Map(previous.map((s) => [s.id, s]))
        for (const m of read.sort((a, b) => (later(a.id, b.id) ? 1 : -1))) {
          const top = cursor.after[m.channel_id]
          if (top === undefined || later(m.id, top)) cursor.after[m.channel_id] = m.id
          if (m.author.id === me) continue
          const dm = m.guild_id === undefined
          if (!dm && m.author.id === userId) {
            // I wrote in this channel: what mentioned me before is answered.
            for (const id of open.keys()) {
              const [, channel, msg] = id.split(':')
              if (channel === m.channel_id && msg !== undefined && later(m.id, msg)) open.delete(id)
            }
            continue
          }
          if (!dm && !(m.mentions ?? []).some((x) => x.id === userId)) continue
          const text = messageText(m)
          if (text === '') continue
          const id = `discord:${m.channel_id}:${m.id}`
          const fromMe = m.author.id === userId
          open.set(id, {
            id,
            source: 'discord',
            kind: 'message',
            title: text.replace(/\s+/g, ' ').slice(0, 100),
            url: `https://discord.com/channels/${m.guild_id ?? '@me'}/${m.channel_id}/${m.id}`,
            at: m.timestamp,
            version: '1',
            channel: m.channel_id,
            text: text.slice(0, TRIAGE_TEXT_LIMIT),
            // A forward of mine is somebody else's message I want handled.
            ...(fromMe
              ? { detail: 'Forwarded by you' }
              : { who: nameOf(m.author), blocking: true }),
          })
        }
        const signals = [...open.values()].filter((s) => now - Date.parse(s.at) < KEEP_MS)
        const next: Cursor = { after: cursor.after, dms: [...dms] }
        if (gatewayError !== null) {
          // Read again next time, from where this sweep began.
          heard = [...fresh, ...heard]
          return { ok: false, error: gatewayError }
        }
        return { ok: true, signals, cursor: JSON.stringify(next) }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    },
  }
}
