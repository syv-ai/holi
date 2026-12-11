import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isAppBundlePath, vaultRelPath } from '@holi/shared'
import { APP_MANIFEST_FILE, appManifestText } from '../shared/manifest'
import { appName } from '../shared/bundle'
import { writeAtomic } from '../../../main/plugin-api'

const ENTRY_FILE = 'index.html'

export type AppInitResult = { ok: true; created: string[] } | { ok: false; error: string }

const BUNDLE_RULE =
  'an app is a folder whose name ends in .app, given by its path in the vault, e.g. Finance/Budget.app'

const tidy = (path: string): string => path.replace(/^\.\//, '').replace(/\/+$/, '')

export async function openAppOp(
  root: string,
  path: string,
): Promise<{ ok: true; bundle: string } | { ok: false; error: string }> {
  const bundle = tidy(path)
  if (!isAppBundlePath(bundle)) return { ok: false, error: `${path}: ${BUNDLE_RULE}` }

  const dir = join(root, bundle)
  if (!(await isDir(dir))) return { ok: false, error: `no app at ${bundle}/` }
  if (!(await isFile(join(dir, ENTRY_FILE)))) {
    return { ok: false, error: `${bundle} has no ${ENTRY_FILE}; an app needs an entry document` }
  }
  if (!(await isFile(join(dir, APP_MANIFEST_FILE)))) {
    return {
      ok: false,
      error:
        `${bundle} has no ${APP_MANIFEST_FILE}, so it is not finished yet. ` +
        `Write one (it can be empty), or run \`holi apps init ${bundle}\`.`,
    }
  }
  return { ok: true, bundle }
}

export async function initAppOp(root: string, path: string): Promise<AppInitResult> {
  const bundle = tidy(path)
  if (!isAppBundlePath(bundle)) return { ok: false, error: `${path}: ${BUNDLE_RULE}` }

  const created: string[] = []
  for (const [file, content] of [
    [APP_MANIFEST_FILE, appManifestText()],
    [ENTRY_FILE, entryFor(appName(bundle))],
  ] as const) {
    const rel = `${bundle}/${file}`
    if (await isFile(join(root, rel))) continue
    await writeAtomic(root, vaultRelPath(rel), content)
    created.push(rel)
  }
  return { ok: true, created }
}

function entryFor(rawName: string): string {
  const name = rawName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!doctype html>
<meta charset="utf-8" />
<title>${name}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body {
    font: 16px/1.5 system-ui, sans-serif;
    margin: 0;
    padding: 1rem;
    background: var(--background);
    color: var(--foreground);
  }
</style>
<p>Scaffolded by <code>holi apps init</code>. Replace this with the app.</p>
`
}

async function isFile(abs: string): Promise<boolean> {
  return (await stat(abs).catch(() => null))?.isFile() === true
}

async function isDir(abs: string): Promise<boolean> {
  return (await stat(abs).catch(() => null))?.isDirectory() === true
}
