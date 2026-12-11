import { parse as parseYaml } from 'yaml'

export const PRE_COMMIT_CONFIG = '.pre-commit-config.yaml'

export interface PreCommitHook {
  id: string
  name: string
  repo: string
  entry?: string
}

export type PreCommitConfig = { ok: true; hooks: PreCommitHook[] } | { ok: false; error: string }

const COMMIT_STAGES = new Set(['pre-commit', 'commit'])

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const strings = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null

export function parsePreCommitConfig(text: string): PreCommitConfig {
  let doc: unknown
  try {
    doc = parseYaml(text)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const root = record(doc)
  const repos = root?.['repos']
  if (root === null || !Array.isArray(repos)) {
    return { ok: false, error: 'it has no `repos:` list' }
  }
  const defaultStages = strings(root['default_stages'])
  const hooks: PreCommitHook[] = []
  for (const entry of repos) {
    const repo = record(entry)
    if (repo === null || typeof repo['repo'] !== 'string' || !Array.isArray(repo['hooks'])) {
      return { ok: false, error: 'each repo needs a `repo:` and a `hooks:` list' }
    }
    for (const raw of repo['hooks']) {
      const hook = record(raw)
      if (hook === null || typeof hook['id'] !== 'string') {
        return { ok: false, error: 'each hook needs an `id:`' }
      }
      const stages = strings(hook['stages']) ?? defaultStages
      if (stages !== null && !stages.some((s) => COMMIT_STAGES.has(s))) continue
      hooks.push({
        id: hook['id'],
        name: typeof hook['name'] === 'string' ? hook['name'] : hook['id'],
        repo: repo['repo'],
        ...(typeof hook['entry'] === 'string' ? { entry: hook['entry'] } : {}),
      })
    }
  }
  return { ok: true, hooks }
}

export interface PreCommitStatus {
  config: 'absent' | 'invalid' | 'present'
  error?: string
  hooks: PreCommitHook[]
  tool: string | null
  allowed: 'no' | 'yes' | 'changed'
  hash: string | null
  lastRun: { at: string; ok: boolean; summary: string } | null
}
