import { appendFile, chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runGit } from '../git'
import { shellReadBridgeEnv } from '../bridge/env-file'

interface MergeDriver {
  name: string
  label: string
  pattern: string
  route: string
}

/** @public */
export const MERGE_DRIVERS: readonly MergeDriver[] = [
  {
    name: 'holi-record',
    label: 'Holi app record',
    pattern: '**/*.app/data/**/*.json',
    route: '/merge/record',
  },
  {
    name: 'holi-comments',
    label: 'Holi note comments',
    pattern: '.holi/comments/**/*.json',
    route: '/merge/comments',
  },
]

/** @public */
export const attributesLine = (driver: MergeDriver): string =>
  `${driver.pattern} merge=${driver.name}`

const SCRIPT = `#!/bin/sh
# Holi's merge driver (auto-generated on vault open).
# Git passes the base, ours and theirs versions of one file; Holi merges them
# at the route named last. Any failure exits 1, which git records as a normal
# conflict.
base="$1"; ours="$2"; theirs="$3"; route="$4"
# Holi is found the way every command in a vault finds it: the vault's
# .holi/state/bridge.local.env, read key by key, never sourced.
${shellReadBridgeEnv(['HOLI_BRIDGE_PORT', 'HOLI_BRIDGE_TOKEN'], { refuseLinks: true }).join('\n')}
{ [ -n "$HOLI_BRIDGE_PORT" ] && [ -n "$HOLI_BRIDGE_TOKEN" ]; } || exit 1
out=$(mktemp) || exit 1
# --data-urlencode with @file keeps the file's bytes, newlines included.
code=$(curl -sS --max-time 10 -o "$out" -w '%{http_code}' -X POST \\
  "http://127.0.0.1:$HOLI_BRIDGE_PORT$route?t=$HOLI_BRIDGE_TOKEN" \\
  --data-urlencode "base@$base" --data-urlencode "ours@$ours" \\
  --data-urlencode "theirs@$theirs") || { rm -f "$out"; exit 1; }
if [ "$code" = 200 ]; then
  cat "$out" > "$ours"
  rm -f "$out"
  exit 0
fi
rm -f "$out"
exit 1
`

export async function installMergeDrivers(root: string): Promise<void> {
  const scriptPath = join(root, '.git', 'holi-merge')
  await writeFile(scriptPath, SCRIPT, 'utf8')
  await chmod(scriptPath, 0o755)

  for (const driver of MERGE_DRIVERS) {
    await runGit(root, ['config', '--local', `merge.${driver.name}.name`, driver.label])
    await runGit(root, [
      'config',
      '--local',
      `merge.${driver.name}.driver`,
      `sh "${scriptPath}" %O %A %B ${driver.route}`,
    ])
  }

  const info = join(root, '.git', 'info')
  await mkdir(info, { recursive: true })
  const attributesPath = join(info, 'attributes')
  const existing = await readFile(attributesPath, 'utf8').catch(() => '')
  const have = new Set(existing.split('\n'))
  const missing = MERGE_DRIVERS.map(attributesLine).filter((line) => !have.has(line))
  if (missing.length === 0) return
  const sep = existing === '' || existing.endsWith('\n') ? '' : '\n'
  await appendFile(attributesPath, `${sep}${missing.join('\n')}\n`, 'utf8')
}
