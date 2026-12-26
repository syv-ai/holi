import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { TransformName } from '@holi/shared'
import { appendHookLog } from './log'
import type { StagedChanges } from './staged'
import type { TransformResult } from './relink'

const exec = promisify(execFile)

export interface Transform {
  name: TransformName
  run(root: string, staged: StagedChanges): Promise<TransformResult>
}

export type HookSettings = Partial<Record<TransformName, boolean>>

export interface HookRun {
  changed: string[]
  failed: { name: TransformName; error: string }[]
  disabled: TransformName[]
}

export interface RunOpts {
  settings: HookSettings
  transforms: Transform[]
  notify?: (summary: string) => void
}

const BREAKER_LIMIT = 3

const failures = new Map<TransformName, number>()

/** @public */
export function resetBreaker(): void {
  failures.clear()
}

export async function runPreCommit(
  root: string,
  staged: StagedChanges,
  opts: RunOpts,
): Promise<HookRun> {
  const run: HookRun = { changed: [], failed: [], disabled: [] }
  const notes: string[] = []

  const content = { ...staged, renamed: staged.renamed.filter((r) => !r.linked) }
  for (const transform of opts.transforms) {
    if (opts.settings[transform.name] !== true) continue

    if ((failures.get(transform.name) ?? 0) >= BREAKER_LIMIT) {
      run.disabled.push(transform.name)
      notes.push(
        `${transform.name}: disabled for this session after ${BREAKER_LIMIT} consecutive ` +
          `failures — restart Holi to try it again`,
      )
      continue
    }

    try {
      const result = await transform.run(root, transform.name === 'relink' ? staged : content)
      failures.set(transform.name, 0)
      run.changed.push(...result.changed)
      notes.push(...result.notes)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failures.set(transform.name, (failures.get(transform.name) ?? 0) + 1)
      run.failed.push({ name: transform.name, error: message })
      notes.push(`${transform.name}: FAILED — ${message} (the commit was not blocked)`)
    }
  }

  run.changed = [...new Set(run.changed)].sort()
  if (run.changed.length > 0) {
    try {
      await restage(root, run.changed)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      notes.push(`restage FAILED — ${message}; the rewrite will land in the next commit`)
    }
  }

  await appendHookLog(root, notes)
  if (notes.length > 0 && opts.notify !== undefined) {
    try {
      opts.notify(notes.join('\n'))
    } catch {}
  }
  return run
}

async function restage(root: string, paths: string[]): Promise<void> {
  const literalPaths = paths.map((path) => `:(literal)${path}`)
  const ignoredResult = await exec(
    'git',
    ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...literalPaths],
    { cwd: root },
  )
  const ignored = new Set(ignoredResult.stdout.split('\0'))
  const restagePaths = paths.filter((path) => !ignored.has(path))

  if (restagePaths.length > 0) {
    await exec('git', ['add', '-A', '--', ...restagePaths.map((path) => `:(literal)${path}`)], {
      cwd: root,
    })
  }
}
