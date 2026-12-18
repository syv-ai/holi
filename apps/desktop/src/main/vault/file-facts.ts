import type { Commit } from '../git'

export interface CommitFact {
  date: string
  author: string
}

export interface FileHistory {
  last: CommitFact
  first: CommitFact
  revisions: number
}

export function fileHistory(commits: readonly Commit[]): FileHistory | null {
  const last = commits[0]
  const first = commits.at(-1)
  if (last === undefined || first === undefined) return null
  return {
    last: { date: last.date, author: last.author },
    first: { date: first.date, author: first.author },
    revisions: commits.length,
  }
}
