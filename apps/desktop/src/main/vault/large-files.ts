import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { VAULT_SETTING_DEFAULTS, vaultRelPath } from '@holi/shared'
import { shellJobId, shellReadBridgeEnv } from '../bridge/env-file'
import { runGit } from '../git'
import { placeHook, type GitHookInstall } from './git-hook'
import { writeAtomic } from './vault-files'

/** @public */
export const DEFAULT_MAX_COMMITTED_FILE_BYTES = VAULT_SETTING_DEFAULTS.maxCommittedFileBytes

export interface HeldBackFile {
  path: string
  bytes: number
  limit: number
}

export function partitionBySize(
  dirtyPaths: string[],
  sizeOf: (path: string) => number | null,
  threshold: number,
): { commit: string[]; heldBack: HeldBackFile[] } {
  const commit: string[] = []
  const heldBack: HeldBackFile[] = []
  for (const path of dirtyPaths) {
    const bytes = sizeOf(path)
    if (bytes !== null && bytes > threshold) {
      heldBack.push({ path, bytes, limit: threshold })
    } else {
      commit.push(path)
    }
  }
  return { commit, heldBack }
}

/** @public */
export const HELD_BACK_FILE = '.holi/state/held-back.local.json'

export async function writeHeldBackFile(root: string, files: HeldBackFile[]): Promise<void> {
  if (files.length === 0) {
    await rm(join(root, HELD_BACK_FILE), { force: true })
    return
  }
  const paths = files.map((file) => file.path).sort()
  await writeAtomic(root, vaultRelPath(HELD_BACK_FILE), `${JSON.stringify({ paths })}\n`)
}

const LIMIT_CONFIG = 'holi.maxCommittedFileBytes'

export async function installGitHook(
  root: string,
  threshold: number,
  platform: NodeJS.Platform = process.platform,
): Promise<GitHookInstall> {
  const jobId =
    platform === 'win32'
      ? `${shellJobId(platform)}\n  case "$job" in\n    ???????? ) case "$job" in *[!0-9a-f]* ) job= ;; esac ;;\n    *) job= ;;\n  esac\n  [ -n "$job" ] && job="&job=$job"`
      : `job=\n  [ -n "\${CLAUDE_JOB_DIR:-}" ] && job="&job=\${CLAUDE_JOB_DIR##*/}"`
  const script = (runFirst: string) => `#!/bin/sh
# Holi large-file guard (auto-generated; set maxCommittedFileBytes in .holi/settings/app.yaml).
${runFirst}limit=${threshold}
limit=$(git config --local --int --get ${LIMIT_CONFIG} 2>/dev/null || echo "$limit")
offenders=$(git diff --cached --name-only --diff-filter=AM | while IFS= read -r f; do
  [ -f "$f" ] || continue
  size=$(wc -c < "$f" | tr -d ' ')
  [ "$size" -gt "$limit" ] && printf '  %s (%s bytes)\\n' "$f" "$size"
done)
if [ -n "$offenders" ]; then
  echo "Holi: refusing to commit files over $limit bytes:" >&2
  echo "$offenders" >&2
  echo "Keep them local, set up Git LFS, or 'git commit --no-verify' to override." >&2
  exit 1
fi

# ---- the vault transforms -----------------------------------------
# Everything below this line is ADVISORY and exits 0 no matter what. The guard
# above vetoes because git history is permanent and push is automatic, so an
# oversized blob committed once is published forever. A transform is an opinion
# about formatting or link hygiene, and an opinion does not outrank a save.
#
# A thin shim on purpose: it hands the commit to Holi and the real work happens
# in TypeScript where it is tested. Holi not running is the normal case for a
# terminal commit and must cost nothing.
#
# Holi is found the way every command in a vault finds it: the vault's
# .holi/state/bridge.local.env, read key by key, never sourced. Git runs this
# at the top of the clone.
${shellReadBridgeEnv(['HOLI_BRIDGE_PORT', 'HOLI_BRIDGE_TOKEN']).join('\n')}
if [ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ]; then
  # A commit an agent session made names the session (its job id), so what
  # the transforms say goes back to it.
  ${jobId}
  # --max-time is not optional: a commit that blocks for thirty seconds has
  # failed, as far as the person waiting on it is concerned.
  curl -sS --max-time 10 -X POST \\
    "http://127.0.0.1:$HOLI_BRIDGE_PORT/hooks/pre-commit?t=$HOLI_BRIDGE_TOKEN$job" >/dev/null 2>&1 || true
fi
exit 0
`
  await runGit(root, ['config', '--local', '--replace-all', LIMIT_CONFIG, String(threshold)])
  return placeHook(root, platform, script)
}
