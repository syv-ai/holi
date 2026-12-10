import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGit } from '../../../../main/plugin-api'

export async function worktreeEnd(root: string): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), 'holi-turn-'))
  const index = join(dir, 'index')
  try {
    const real = await runGit(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])
    const sourceStat = await stat(real, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (sourceStat) {
      await copyFile(real, index)
      const mtimeMs = Number(sourceStat.mtimeNs / 1_000_000n)
      await utimes(index, Number(sourceStat.atimeMs) / 1000, mtimeMs / 1000)
    }
    const env = { GIT_INDEX_FILE: index }
    await runGit(root, ['add', '--all'], { env })
    const tree = await runGit(root, ['write-tree'], { env })
    const head = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '')
    if (head !== '') {
      const headTree = await runGit(root, ['rev-parse', `${head}^{tree}`])
      if (headTree === tree) return head
    }
    return tree
  } catch {
    return null
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
