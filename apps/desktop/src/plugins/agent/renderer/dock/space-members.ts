/**
 * Which space each of the agent's session rows sits in: its orb is drawn
 * inside that space's pill in the dock. Kept on this machine, by session row
 * key. Pure: the dock draws what `spaceOf` says and changes it only through
 * `assign` and `adopt`, each of which returns the members it was given when
 * nothing changes.
 *
 * **Nothing here takes a row out of a space it was put in.** The rows the
 * dock holds can be another vault's for a moment (a vault switch shows the
 * new vault's spaces before its sessions have answered), so a rule that
 * dropped or moved what it does not recognise would undo the person's
 * placing. A row whose space has been closed is drawn in the vault's first
 * space instead (`spaceOf`), and stays there once it is moved by hand.
 */
import { atom } from 'jotai'

/** Session row key → the id of the space the row sits in, oldest first. */
export type SpaceMembers = Readonly<Record<string, string>>

/** How many rows' spaces are kept, so what is stored does not grow with
 *  every session there ever was. Past it the oldest rows that are not open
 *  go; an open row goes only when more than this many are open at once. */
const KEPT = 300

/** A row moved to a space. */
export function assign(members: SpaceMembers, key: string, space: string): SpaceMembers {
  return members[key] === space ? members : { ...members, [key]: space }
}

/** The members with every one of `keys`, the open rows, in a space: a row
 *  that has none yet joins `active`, the space in front when it was first
 *  seen. */
export function adopt(
  members: SpaceMembers,
  keys: readonly string[],
  active: string,
): SpaceMembers {
  const fresh = keys.filter((key) => members[key] === undefined)
  if (fresh.length === 0) return members
  const all = [...Object.entries(members), ...fresh.map((key): [string, string] => [key, active])]
  const open = new Set(keys)
  const closed = all.filter(([key]) => !open.has(key)).map(([key]) => key)
  const dropped = new Set(closed.slice(0, Math.max(0, all.length - KEPT)))
  return Object.fromEntries(all.filter(([key]) => !dropped.has(key)).slice(-KEPT))
}

/** The space a row sits in, among the vault's `spaces`: where it was put,
 *  or the first when that space is no longer one of them. Undefined for a
 *  row no space has adopted yet. */
export function spaceOf(
  members: SpaceMembers,
  key: string,
  spaces: readonly string[],
): string | undefined {
  const space = members[key]
  if (space === undefined) return undefined
  return spaces.includes(space) ? space : spaces[0]
}

const STORED = 'holi.agent-dock.spaces'

/** What this machine stored: its string values, or nothing when what is
 *  stored is not an object. */
function readMembers(): SpaceMembers {
  try {
    const raw = localStorage.getItem(STORED)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    )
  } catch {
    return {}
  }
}

function writeMembers(members: SpaceMembers): void {
  try {
    localStorage.setItem(STORED, JSON.stringify(members))
  } catch {
    // Storage off (a private window): the orbs' spaces last the session only.
  }
}

/** The members as changed since launch. Until the first change they are read
 *  from storage. */
const changedMembersAtom = atom<SpaceMembers | null>(null)

/** Where each session row sits. Written with what `assign` or `adopt` made of
 *  the members; the same members back write nothing. */
export const spaceMembersAtom = atom(
  (get): SpaceMembers => get(changedMembersAtom) ?? readMembers(),
  (get, set, change: (members: SpaceMembers) => SpaceMembers): void => {
    const members = get(changedMembersAtom) ?? readMembers()
    const next = change(members)
    if (next === members) return
    set(changedMembersAtom, next)
    writeMembers(next)
  },
)
