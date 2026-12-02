/**
 * The case notes in the vault (`shared/cases.ts`): listed and read fresh for
 * every payload, made when the person says yes to a suggested case, and
 * changed under the file's lock, by the person's click or the keeper's
 * answer, so two writers never lose each other's lines.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { CapabilityError, lockPath, withFileLock, writeAtomic } from '../../../main/plugin-api'
import {
  CASES_FOLDER,
  editCase,
  isCasePath,
  parseCase,
  type CaseChange,
  type CaseFile,
} from '../shared/cases'

const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'

export interface CaseFiles {
  list(): Promise<CaseFile[]>
  edit(path: string, change: CaseChange): Promise<void>
  /** Write a new case; refused when one is already at `path`. */
  create(path: string, text: string): Promise<void>
}

export function caseFiles(root: string, log: (message: string) => void): CaseFiles {
  const locked = async (path: string) => {
    if (!isCasePath(path)) throw new CapabilityError('BAD_REQUEST', `${path} is not a case`)
    const rel = vaultRelPath(path)
    return { rel, abs: await lockPath(root, rel) }
  }
  return {
    async list() {
      let names: string[]
      try {
        names = await readdir(join(root, CASES_FOLDER))
      } catch (e) {
        if (missing(e)) return []
        throw e
      }
      const out: CaseFile[] = []
      for (const name of names.filter((n) => n.endsWith('.md')).sort()) {
        const path = `${CASES_FOLDER}/${name}`
        try {
          out.push(parseCase(path, await readFile(join(root, path), 'utf8')))
        } catch (e) {
          // One unreadable note does not hide the others.
          log(`Radar: could not read ${path}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      return out
    },
    async edit(path, change) {
      const { rel, abs } = await locked(path)
      await withFileLock(abs, async () => {
        let text: string
        try {
          text = await readFile(abs, 'utf8')
        } catch (e) {
          if (missing(e)) throw new CapabilityError('NOT_FOUND', `no case at ${path}`)
          throw e
        }
        await writeAtomic(root, rel, editCase(text, change))
      })
    },
    async create(path, text) {
      const { rel, abs } = await locked(path)
      await withFileLock(abs, async () => {
        const there = await readFile(abs, 'utf8').then(
          () => true,
          (e: unknown) => {
            if (missing(e)) return false
            throw e
          },
        )
        if (there) throw new CapabilityError('CONFLICT', `there is already a case at ${path}`)
        await writeAtomic(root, rel, text)
      })
    },
  }
}
