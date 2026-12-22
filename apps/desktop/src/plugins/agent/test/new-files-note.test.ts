import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyVaultSnapshot, MEMORY_INDEX, SETTINGS_FILE, SETTINGS_LOCAL_FILE } from '@holi/shared'
import { cleanupFixtures, makeClone, makeRemote } from '../../../../test/helpers/git-fixtures'
import { openRepo } from '../../../main/git'
import { writeMemoryIndex } from '../../../main/vault/hooks/memory-index'
import { NEW_FILES_NOTE, reconcileNewFilesNote } from '../main/memory/new-files-note'
import { A, rig } from './activation-fixture'

let root: string

beforeEach(async () => {
  root = await makeClone(await makeRemote(), 'new-files-note')
})

afterAll(cleanupFixtures)

async function write(rel: string, text: string): Promise<void> {
  await mkdir(join(root, rel, '..'), { recursive: true })
  await writeFile(join(root, rel), text, 'utf8')
}

const read = (rel: string) => readFile(join(root, rel), 'utf8').catch(() => null)

describe('reconcileNewFilesNote', () => {
  it('writes a missing note and restores an edited one while the setting is on', async () => {
    await write(SETTINGS_LOCAL_FILE, 'newFilesStartLocal: true\n')

    await reconcileNewFilesNote(root)
    const note = await read(NEW_FILES_NOTE)
    expect(note).not.toBeNull()

    await write(NEW_FILES_NOTE, 'edited by hand\n')
    await reconcileNewFilesNote(root)
    expect(await read(NEW_FILES_NOTE)).toBe(note)
  })

  it('removes a note left behind once the setting is off or memory is', async () => {
    await write(SETTINGS_LOCAL_FILE, 'newFilesStartLocal: false\n')
    await write(NEW_FILES_NOTE, 'left behind\n')
    await reconcileNewFilesNote(root)
    expect(await read(NEW_FILES_NOTE)).toBeNull()

    await write(SETTINGS_LOCAL_FILE, 'newFilesStartLocal: true\n')
    await write(SETTINGS_FILE, 'agentMemory: false\n')
    await write(NEW_FILES_NOTE, 'left behind\n')
    await reconcileNewFilesNote(root)
    expect(await read(NEW_FILES_NOTE)).toBeNull()
  })

  it('leaves the note as it is when this machine’s settings cannot answer', async () => {
    await write(SETTINGS_LOCAL_FILE, 'newFilesStartLocal: maybe\n')
    await write(NEW_FILES_NOTE, 'as it was\n')
    await reconcileNewFilesNote(root)
    expect(await read(NEW_FILES_NOTE)).toBe('as it was\n')

    await rm(join(root, NEW_FILES_NOTE))
    await reconcileNewFilesNote(root)
    expect(await read(NEW_FILES_NOTE)).toBeNull()
  })

  it.each([true, false])(
    'protects outside memory during a directory swap with new files local %s',
    async (enabled) => {
      await write(SETTINGS_LOCAL_FILE, 'newFilesStartLocal: ' + enabled + '\n')
      const outside = join(root, '..', 'new-files-start-local.local.md')
      await writeFile(outside, 'sentinel\n', 'utf8')
      let entered!: () => void
      const settingsEntered = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release!: () => void
      const pending = new Promise<void>((resolve) => {
        release = resolve
      })
      const reconciliation = reconcileNewFilesNote(root, {
        readSettings: async (vaultRoot) => {
          entered()
          await pending
          return (await import('../../../main/plugin-api')).readVaultSettings(vaultRoot)
        },
      })
      await settingsEntered
      await rm(join(root, '.holi/memory'), { recursive: true, force: true })
      await symlink(join(root, '..'), join(root, '.holi/memory'), 'dir')
      release()
      await reconciliation.catch(() => undefined)
      expect(await readFile(outside, 'utf8').catch(() => null)).toBe('sentinel\n')
      await rm(outside, { force: true })
    },
  )

  it('is never committed', async () => {
    await write(SETTINGS_LOCAL_FILE, 'newFilesStartLocal: true\n')
    await reconcileNewFilesNote(root)

    expect(await openRepo(root).commitAll('save', [NEW_FILES_NOTE])).toBeNull()
  })

  it('does not change the shared memory index', async () => {
    await write(
      '.holi/memory/shell.md',
      '---\ntype: environment\ndescription: bare node is broken\n---\n\nThe fact.\n',
    )
    await writeMemoryIndex(root)
    const index = await read(MEMORY_INDEX)
    await write(SETTINGS_LOCAL_FILE, 'newFilesStartLocal: true\n')

    await reconcileNewFilesNote(root)

    expect(await writeMemoryIndex(root)).toMatchObject({ changed: false })
    expect(await read(MEMORY_INDEX)).toBe(index)
  })
})

describe('the agent plugin', () => {
  it('writes the note when a vault opens, and follows the settings at each snapshot', async () => {
    const { enter, host, roots } = await rig()
    const at = (rel: string) => join(roots[A], rel)
    const note = () => readFile(at(NEW_FILES_NOTE), 'utf8').catch(() => null)
    await writeFile(at(SETTINGS_LOCAL_FILE), 'newFilesStartLocal: true\n', 'utf8')

    await enter(A)
    expect(await note()).not.toBeNull()

    await writeFile(at(SETTINGS_FILE), 'agentMemory: false\n', 'utf8')
    host.snapshot(A, emptyVaultSnapshot())
    await vi.waitFor(async () => expect(await note()).toBeNull())

    await writeFile(at(SETTINGS_FILE), 'agentMemory: true\n', 'utf8')
    host.snapshot(A, emptyVaultSnapshot())
    await vi.waitFor(async () => expect(await note()).not.toBeNull())
  })
})
