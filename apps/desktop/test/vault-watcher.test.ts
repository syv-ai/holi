import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { watchVault, type VaultWatcher } from '../src/main/vault/watcher'
import { cleanupFixtures, plainGit, tmp } from './helpers/git-fixtures'

afterAll(cleanupFixtures)

const DEBOUNCE = 30
const SETTLE = 400

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function vault(): Promise<string> {
  const root = await tmp('holi-watch-')
  await plainGit(root, ['init', '-b', 'main', '.'])
  await writeFile(join(root, 'README.md'), '# Vault\n', 'utf8')
  await sleep(150)
  return root
}

function recorder() {
  let count = 0
  let wake: (() => void) | null = null
  return {
    onChange: () => {
      count++
      wake?.()
      wake = null
    },
    get count() {
      return count
    },
    next(): Promise<void> {
      return new Promise((resolve) => {
        wake = resolve
      })
    },
    withinSettle(fired: Promise<void>): Promise<void> {
      let timer: ReturnType<typeof setTimeout>
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('watcher never fired')), SETTLE)
      })
      return Promise.race([fired, deadline]).finally(() => clearTimeout(timer))
    },
  }
}

const open: VaultWatcher[] = []
afterAll(async () => {
  for (const w of open) await w.close().catch(() => {})
})

async function start(root: string, onChange: () => void): Promise<VaultWatcher> {
  const w = await watchVault({ root, onChange, debounceMs: DEBOUNCE })
  open.push(w)
  return w
}

describe('watchVault', () => {
  it('fires when a file is added', async () => {
    const root = await vault()
    const rec = recorder()
    await start(root, rec.onChange)

    const fired = rec.next()
    await writeFile(join(root, 'note.md'), 'hi\n', 'utf8')
    await rec.withinSettle(fired)
    expect(rec.count).toBe(1)
  })

  it('fires when a file is changed', async () => {
    const root = await vault()
    const rec = recorder()
    await start(root, rec.onChange)

    const fired = rec.next()
    await writeFile(join(root, 'README.md'), '# Changed\n', 'utf8')
    await rec.withinSettle(fired)
  })

  it('fires when a file is unlinked', async () => {
    const root = await vault()
    const rec = recorder()
    await start(root, rec.onChange)

    const fired = rec.next()
    await rm(join(root, 'README.md'))
    await rec.withinSettle(fired)
  })

  it('fires for a file in a new subdirectory', async () => {
    const root = await vault()
    const rec = recorder()
    await start(root, rec.onChange)

    const fired = rec.next()
    await mkdir(join(root, 'projects', 'q2'), { recursive: true })
    await writeFile(join(root, 'projects/q2/roadmap.md'), 'plans\n', 'utf8')
    await rec.withinSettle(fired)
  })

  it('coalesces a burst into ONE call', async () => {
    const root = await vault()
    const rec = recorder()
    const w = await watchVault({ root, onChange: rec.onChange })
    open.push(w)

    const fired = rec.next()
    await sleep(SETTLE + DEBOUNCE)
    for (let i = 0; i < 10; i++) await writeFile(join(root, `n${i}.md`), `${i}\n`, 'utf8')
    await rec.withinSettle(fired)
    await sleep(SETTLE)

    expect(rec.count).toBe(1)
  })

  it('does not fire for a write inside .git', async () => {
    const root = await vault()
    const rec = recorder()
    await start(root, rec.onChange)

    await writeFile(join(root, '.git', 'holi-probe'), 'x\n', 'utf8')
    await sleep(SETTLE)

    expect(rec.count).toBe(0)
  })

  it('does not fire for the tmp file every atomic write creates', async () => {
    const root = await vault()
    const rec = recorder()
    await start(root, rec.onChange)

    await writeFile(join(root, '.holi-tmp-abc123'), 'x\n', 'utf8')
    await sleep(SETTLE)

    expect(rec.count).toBe(0)
  })

  it('watches only the opted-in scratchpad among machine-local files', async () => {
    const root = await vault()
    const rec = recorder()
    const w = await watchVault({
      root,
      onChange: rec.onChange,
      debounceMs: DEBOUNCE,
      watches: (rel) => rel === 'scratchpad.local.md',
    })
    open.push(w)

    await writeFile(join(root, 'USER.local.md'), 'private profile\\n', 'utf8')
    await sleep(SETTLE)
    expect(rec.count).toBe(0)

    const fired = rec.next()
    await writeFile(join(root, 'scratchpad.local.md'), 'private note\\n', 'utf8')
    await rec.withinSettle(fired)
    expect(rec.count).toBeGreaterThan(0)
  })

  it('does not fire for a machine-local file', async () => {
    const root = await vault()
    const rec = recorder()
    await start(root, rec.onChange)

    await writeFile(join(root, 'USER.local.md'), 'about me\n', 'utf8')
    await sleep(SETTLE)

    expect(rec.count).toBe(0)
  })

  it('does not fire on startup for files that already exist', async () => {
    const root = await vault()
    await writeFile(join(root, 'a.md'), 'a\n', 'utf8')
    await writeFile(join(root, 'b.md'), 'b\n', 'utf8')
    await sleep(150)

    const rec = recorder()
    await start(root, rec.onChange)
    await sleep(SETTLE)

    expect(rec.count).toBe(0)
  })

  it('does not fire after close()', async () => {
    const root = await vault()
    const rec = recorder()
    const w = await start(root, rec.onChange)

    await w.close()
    await writeFile(join(root, 'after.md'), 'too late\n', 'utf8')
    await sleep(SETTLE)

    expect(rec.count).toBe(0)
  })

  it('drops a debounce still in flight when closed', async () => {
    const root = await vault()
    const rec = recorder()
    const w = await start(root, rec.onChange)

    await writeFile(join(root, 'racing.md'), 'x\n', 'utf8')
    await w.close()
    await sleep(SETTLE)

    expect(rec.count).toBe(0)
  })
})
