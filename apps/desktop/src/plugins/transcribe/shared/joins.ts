import type { Topic } from './meeting'

function rootOf(byId: ReadonlyMap<string, Topic>, id: string): string {
  const seen = new Set<string>()
  let at = id
  for (;;) {
    const next = byId.get(at)?.joinedTo
    if (next === undefined || !byId.has(next) || seen.has(next)) return at
    seen.add(at)
    at = next
  }
}

export function tidyJoins(topics: readonly Topic[]): Topic[] {
  const byId = new Map(topics.map((t) => [t.id, t]))
  const sets = new Map<string, Topic[]>()
  for (const t of topics) {
    if (t.open) continue
    const root = rootOf(byId, t.id)
    if (byId.get(root)?.open === true) continue
    sets.set(root, [...(sets.get(root) ?? []), t])
  }
  const headOf = new Map<string, string>()
  for (const members of sets.values()) {
    if (members.length < 2) continue
    const head = members.reduce((a, b) => (b.start < a.start ? b : a))
    for (const m of members) if (m !== head) headOf.set(m.id, head.id)
  }
  return topics.map((t) => {
    const head = headOf.get(t.id)
    if (head === t.joinedTo) return t
    if (head === undefined) {
      const { joinedTo: _gone, ...rest } = t
      return rest
    }
    return { ...t, joinedTo: head }
  })
}

export function joinedSets(topics: readonly Topic[]): Topic[][] {
  const members = new Map<string, Topic[]>()
  for (const t of topics) {
    if (t.joinedTo !== undefined) members.set(t.joinedTo, [...(members.get(t.joinedTo) ?? []), t])
  }
  return topics
    .filter((t) => t.joinedTo === undefined)
    .map((t) => [t, ...(members.get(t.id) ?? [])])
}

export function asOne(topics: readonly Topic[], t: Topic): Topic {
  const head = t.joinedTo ?? t.id
  const set = joinedSets(topics).find((s) => s[0]!.id === head)
  return set === undefined || set.length < 2 ? t : merged(set)
}

export function merged(set: readonly Topic[]): Topic {
  const [first] = set as readonly [Topic, ...Topic[]]
  const all = <T>(pick: (x: Topic) => readonly T[]): T[] => [...new Set(set.flatMap(pick))]
  return {
    ...first,
    lines: all((x) => x.lines).sort((a, b) => a - b),
    summary: all((x) => x.summary),
    keywords: all((x) => x.keywords),
    decisions: all((x) => x.decisions),
    questions: all((x) => x.questions),
    suggestions: set.flatMap((x) => x.suggestions),
    end: Math.max(...set.map((x) => x.end)),
  }
}
