/**
 * Writes the record of finished work into the vault (`shared/done-log.ts`):
 * each line onto the end of this machine's file for its month, under the
 * file's lock, so Holi's sync commits it like any other change.
 */
import { readFile } from 'node:fs/promises'
import { vaultRelPath } from '@holi/shared'
import { lockPath, withFileLock, writeAtomic } from '../../../main/plugin-api'
import { doneLogPath, type DoneLine } from '../shared/done-log'

export function doneLogWriter(root: string, machine: string) {
  return async (lines: readonly DoneLine[]): Promise<void> => {
    const byFile = new Map<string, DoneLine[]>()
    for (const line of lines) {
      const file = doneLogPath(line.at, machine)
      byFile.set(file, [...(byFile.get(file) ?? []), line])
    }
    for (const [file, written] of byFile) {
      const rel = vaultRelPath(file)
      const abs = await lockPath(root, rel)
      await withFileLock(abs, async () => {
        const text = await readFile(abs, 'utf8').catch(() => '')
        const lead = text === '' || text.endsWith('\n') ? text : `${text}\n`
        await writeAtomic(root, rel, `${lead}${written.map((l) => JSON.stringify(l)).join('\n')}\n`)
      })
    }
  }
}
