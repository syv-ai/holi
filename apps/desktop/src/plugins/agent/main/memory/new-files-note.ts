import { readFile, rm } from 'node:fs/promises'
import { MEMORY_DIR, vaultRelPath } from '@holi/shared'
import { exactPath, exactPathSync } from '@holi/shared/path-safety-node'
import { readVaultSettings, writeAtomic } from '../../../../main/plugin-api'

/** @public */
export const NEW_FILES_NOTE = vaultRelPath(`${MEMORY_DIR}/new-files-start-local.local.md`)

const NOTE = `---
type: preference
title: Read before you create a file, new documents get .local. in their name
description: Read this note before you create a file here. A new document gets .local. before its extension (plan.local.md). Memory, tasks, skills, settings and any file a tool or another file finds by name do not
---

Holi keeps this note while New files start local is on in this vault's settings on this machine. Holi rewrites it and removes it with the setting, so do not edit it. An edit is overwritten.

The person wants a new file to stay on this machine until they decide to share it. A file with \`.local.\` in its name is never committed or synced.

When you create a new document or other file for the person in this vault (a note, a draft, a deck, an export):

- Put \`.local.\` before its extension. \`notes/plan.md\` becomes \`notes/plan.local.md\`, and \`exports/clients.csv\` becomes \`exports/clients.local.csv\`.
- Tell the person the file is local. It is on this machine only, Holi keeps no backup and no history of it, and they share it in Holi from the file's menu, Share with the vault.

Some files keep the name they would have had:

- A file whose name a tool or another file depends on: \`package.json\`, \`Makefile\`, a script or module that something else imports or runs, a daily note found by its date, a file with no extension. Create it under its real name and tell the person it will sync.
- A file whose name something else decides: a task, a skill, a setting, an app, or anything else under \`.holi/\` or \`.claude/\`. Follow that file's own rule. A memory about one person is \`.local.\` as ever, and a shared memory stays shared.
- A file that is already shared. Edit it in place, under the name it has.

Sharing is the person's act. Do not rename a \`.local.\` file to share it unless they ask you to.
`

export async function reconcileNewFilesNote(
  root: string,
  options: {
    active?: () => boolean
    readSettings?: typeof readVaultSettings
  } = {},
): Promise<void> {
  const active = options.active ?? (() => true)
  if (!active()) return
  const abs = await exactPath(root, NEW_FILES_NOTE)
  if (abs === null) return
  const assertOwned = async (): Promise<void> => {
    const current = await exactPath(root, NEW_FILES_NOTE)
    if (!active() || current !== abs || exactPathSync(root, NEW_FILES_NOTE) !== abs)
      throw new Error('New files note path is not owned by vault')
  }
  await assertOwned()
  const settings = await (options.readSettings ?? readVaultSettings)(root)
  if (settings.localFault !== undefined) return
  await assertOwned()
  const wanted = settings.newFilesStartLocal && settings.agentMemory ? NOTE : null
  const current = await readFile(abs, 'utf8').catch(() => null)
  await assertOwned()
  if (current === wanted) return
  if (wanted === null) await rm(abs, { force: true })
  else await writeAtomic(root, NEW_FILES_NOTE, wanted, assertOwned)
}
