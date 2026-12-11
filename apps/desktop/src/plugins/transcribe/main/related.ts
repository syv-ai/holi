import type { Segment } from '../shared/meeting'

export interface Related {
  lines: number[]
  start: number
  end: number
  text: string
  score: number
}

const WINDOW_S = 20
const PREFIX = 5
const TOP = 5
const K1 = 1.2
const B = 0.75

const STOP = new Set(
  `og i at det en den til er som på de med han af for ikke der var mig sig men et har om vi min havde
ham hun nu over da fra du ud sin dem os op man hans hvor eller hvad skal selv her alle vil blev kunne
ind når være dog noget ville jo deres efter ned skulle denne end dette mit også under have dig anden
hende mine alt meget sit sine vor mod disse hvis din nogle hos blive mange ad bliver hendes været
thi jer sådan øh øhm mh ja nej okay altså så lige godt bare kan få gør gøre ik jeg
lidt sige siger tror tænker ved nogen hele helt rigtig rigtigt fordi egentlig jamen
nå nåh yes mhm hm sgu vel nok mere måske faktisk`.split(/\s+/),
)

function terms(text: string): string[] {
  return (text.toLowerCase().match(/[a-zæøåéü0-9]+/g) ?? [])
    .filter((t) => t.length >= 2 && !STOP.has(t))
    .map((t) => t.slice(0, PREFIX))
}

function windows(segments: readonly Segment[]): Segment[][] {
  const out: Segment[][] = []
  let cur: Segment[] = []
  for (const s of segments) {
    const first = cur[0]
    const prev = cur.at(-1)
    if (first !== undefined && (s.start >= first.start + WINDOW_S || s.i !== prev!.i + 1)) {
      out.push(cur)
      cur = []
    }
    cur.push(s)
  }
  if (cur.length > 0) out.push(cur)
  return out
}

export function relatedWindows(
  segments: readonly Segment[],
  query: string,
  exclude: ReadonlySet<number> = new Set(),
): Related[] {
  const q = [...new Set(terms(query))]
  if (q.length === 0) return []
  const ws = windows(segments.filter((s) => !exclude.has(s.i)))
  const docs = ws.map((w) => terms(w.map((s) => s.text).join(' ')))
  const n = docs.length
  if (n === 0) return []
  const avg = docs.reduce((a, d) => a + d.length, 0) / n
  const df = new Map<string, number>()
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1)
  const idf = (t: string) => {
    const c = df.get(t) ?? 0
    return Math.log(1 + (n - c + 0.5) / (c + 0.5))
  }
  const scored = docs.map((d, k) => {
    const tf = new Map<string, number>()
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1)
    let score = 0
    for (const t of q) {
      const f = tf.get(t)
      if (f === undefined) continue
      score += (idf(t) * f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.length) / (avg || 1)))
    }
    return { k, score }
  })
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.k - b.k)
    .slice(0, TOP)
    .map(({ k, score }) => {
      const w = ws[k]!
      return {
        lines: w.map((s) => s.i),
        start: w[0]!.start,
        end: w.at(-1)!.end,
        text: w.map((s) => s.text.trim()).join(' '),
        score: Math.round(score * 1000) / 1000,
      }
    })
}
