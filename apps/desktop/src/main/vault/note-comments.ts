import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import {
  anchorAt,
  commentThreads,
  commentsPathFor,
  COMMENTS_DIR,
  emptyCommentsFile,
  formatCommentsFile,
  locateAnchor,
  mergeCommentsText,
  newMentions,
  notePathOfComments,
  parseCommentsFile,
  vaultRelPath,
  withReply,
  withStatus,
  withThread,
  type CommentAnchor,
  type CommentMention,
  type CommentsFile,
  type LocatedThread,
  type NoteComment,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { changedBetween, tryGit } from '../git'
import type { StagedChanges } from './hooks/staged'
import type { TransformResult } from './hooks/relink'
import {
  absPathFor,
  listFiles,
  lockPath,
  moveDocFile,
  withFileLock,
  writeAtomic,
} from './vault-files'

const commentId = (): string => randomBytes(4).toString('hex')

export class UnreadableComments extends Error {}

async function readText(root: string, rel: string): Promise<string | null> {
  return readFile(absPathFor(root, vaultRelPath(rel)), 'utf8').catch(() => null)
}

async function sidecarFile(root: string, rel: string): Promise<string> {
  const abs = await exactPath(root, rel)
  if (abs === null) throw new UnreadableComments(`${rel} is not a plain file in the vault`)
  return abs
}

export async function readNoteComments(root: string, notePath: string): Promise<CommentsFile> {
  return (await readStored(root, notePath)).file
}

async function readStored(
  root: string,
  notePath: string,
): Promise<{ text: string | null; file: CommentsFile }> {
  const abs = await sidecarFile(root, commentsPathFor(notePath))
  const text = await readFile(abs, 'utf8').catch(() => null)
  if (text === null) return { text, file: emptyCommentsFile() }
  const file = parseCommentsFile(text)
  if (file === null) {
    throw new UnreadableComments(`${commentsPathFor(notePath)} is not a comments file`)
  }
  return { text, file }
}

/** @public */
export async function changeNoteComments(
  root: string,
  notePath: string,
  edit: (file: CommentsFile) => CommentsFile | null,
): Promise<CommentsFile | null> {
  const rel = vaultRelPath(commentsPathFor(notePath))
  return withFileLock(await lockPath(root, rel), async () => {
    const read = await readStored(root, notePath)
    const next = edit(read.file)
    if (next === null) return null
    const abs = await sidecarFile(root, rel)
    let text = formatCommentsFile(next)
    const now = await readFile(abs, 'utf8').catch(() => null)
    if (now !== read.text && now !== null) {
      const merged = mergeCommentsText(read.text, text, now)
      if (!merged.ok) {
        throw new UnreadableComments(`${rel} changed while this comment was written: try again`)
      }
      text = merged.text
    }
    await writeAtomic(root, rel, text)
    return parseCommentsFile(text) ?? next
  })
}

export interface CommentAuthor {
  login: string
  agent: boolean
}

const MAX_COMMENT_LENGTH = 10_000

export function commentBody(raw: string): string | { refused: string } {
  const body = raw.trim()
  if (body === '') return { refused: 'the comment is empty' }
  if (body.length > MAX_COMMENT_LENGTH) {
    return { refused: `a comment is at most ${MAX_COMMENT_LENGTH} characters` }
  }
  return body
}

function newComment(author: CommentAuthor, body: string, now: Date): NoteComment {
  return {
    id: commentId(),
    author: author.login,
    ...(author.agent ? { agent: true as const } : {}),
    at: now.toISOString(),
    body,
  }
}

export async function addThread(
  root: string,
  notePath: string,
  anchor: CommentAnchor,
  author: CommentAuthor,
  body: string,
  now = new Date(),
): Promise<string> {
  const id = commentId()
  await changeNoteComments(root, notePath, (file) =>
    withThread(file, id, anchor, newComment(author, body, now)),
  )
  return id
}

export async function addReply(
  root: string,
  notePath: string,
  threadId: string,
  author: CommentAuthor,
  body: string,
  now = new Date(),
): Promise<boolean> {
  const out = await changeNoteComments(root, notePath, (file) =>
    withReply(file, threadId, newComment(author, body, now)),
  )
  return out !== null
}

export async function setResolved(
  root: string,
  notePath: string,
  threadId: string,
  resolved: boolean,
  by: string,
  now = new Date(),
): Promise<boolean> {
  const out = await changeNoteComments(root, notePath, (file) =>
    withStatus(file, threadId, { resolved, by, at: now.toISOString() }),
  )
  return out !== null
}

export async function commentedNotes(root: string): Promise<string[]> {
  return (await listFiles(root, COMMENTS_DIR))
    .map(notePathOfComments)
    .filter((p): p is string => p !== null)
    .sort()
}

export function locate(text: string, file: CommentsFile): LocatedThread[] {
  return commentThreads(file).map((t) => {
    const range = locateAnchor(text, t.anchor)
    return { ...t, line: range === null ? null : anchorAt(text, range.from, range.to).line }
  })
}

export async function moveNoteComments(
  root: string,
  moves: readonly { from: string; to: string }[],
): Promise<string[]> {
  const planned: { was: string; now: string; text: string }[] = []
  for (const { from, to } of moves) {
    if (from === to || notePathOfComments(from) !== null || notePathOfComments(to) !== null) {
      continue
    }
    const text = await readSidecarText(root, commentsPathFor(from))
    if (text !== null) planned.push({ was: commentsPathFor(from), now: commentsPathFor(to), text })
  }
  const leaving = new Set(planned.map((p) => p.was))
  const writes: { was: string; now: string; text: string }[] = []
  for (const p of planned) {
    const there = leaving.has(p.now) ? null : await readSidecarText(root, p.now)
    if (there === null) {
      writes.push(p)
      continue
    }
    const merged = mergeCommentsText(null, there, p.text)
    if (merged.ok) writes.push({ ...p, text: merged.text })
  }
  for (const w of writes) await rm(absPathFor(root, vaultRelPath(w.was)), { force: true })
  for (const w of writes) await writeAtomic(root, vaultRelPath(w.now), w.text)
  return writes.flatMap((w) => [w.was, w.now])
}

async function readSidecarText(root: string, rel: string): Promise<string | null> {
  const abs = await exactPath(root, rel)
  return abs === null ? null : readFile(abs, 'utf8').catch(() => null)
}

export async function followNoteComments(
  root: string,
  staged: StagedChanges,
): Promise<TransformResult> {
  const changed: string[] = []
  const notes: string[] = []
  const exists = async (rel: string) => (await readText(root, rel)) !== null

  for (const { from, to } of staged.renamed) {
    if (notePathOfComments(from) !== null || notePathOfComments(to) !== null) continue
    const was = commentsPathFor(from)
    const now = commentsPathFor(to)
    if (!(await exists(was)) || (await exists(now))) continue
    await moveDocFile(root, vaultRelPath(was), vaultRelPath(now))
    changed.push(was, now)
    notes.push(`relink: moved the comments of ${from} to ${to}`)
  }
  return { changed, notes }
}

export async function pulledMentions(
  root: string,
  from: string,
  to: string,
  login: string,
): Promise<{ notePath: string; mention: CommentMention }[]> {
  const changes = await changedBetween(root, from, to, COMMENTS_DIR)
  const show = async (rev: string, path: string) => {
    const r = await tryGit(root, ['show', `${rev}:${path}`])
    return r.ok ? parseCommentsFile(r.stdout) : null
  }
  const out: { notePath: string; mention: CommentMention }[] = []
  for (const { was, path } of changes) {
    const notePath = notePathOfComments(path)
    if (notePath === null) continue
    const after = await show(to, path)
    if (after === null) continue
    for (const mention of newMentions(await show(from, was), after, login)) {
      out.push({ notePath, mention })
    }
  }
  return out
}
