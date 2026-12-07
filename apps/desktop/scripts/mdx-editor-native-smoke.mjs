import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runLocalNativeAcceptance } from './mdx-local-native-smoke.mjs'

export async function runEditorNativeAcceptance(
  page,
  { isolation, checks, ui, captureScreenshot },
) {
  const { waitFor } = ui
  await waitFor(
    () =>
      page.evaluate(
        "document.body.innerText.includes('Review MDX trust') && document.querySelector('.cm-editor')",
      ),
    'production editor and unapproved trust control',
  )
  const initial = await page.evaluate(
    `({source: window.__mdxSmoke.source(), editable: !document.querySelector('.cm-editor').classList.contains('cm-editor-readonly')})`,
  )
  assert.equal(initial.editable, true)
  const acceptance = await runLocalNativeAcceptance(page, {
    isolation,
    checks,
    report: { snapshots: {} },
    ui,
    captureScreenshot,
  })
  const identity = await readFile(join(isolation.vault, 'notes/fixture.mdx'), 'utf8')
  assert.equal(identity, '# recovered source\n')
  checks.push('production FileView is editable before trust and recovers to saved source')
  return {
    source: {
      path: 'notes/fixture.mdx',
      sha256: await page.evaluate(
        `crypto.subtle.digest('SHA-256', new TextEncoder().encode(${JSON.stringify(identity)})).then(bytes => [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join(''))`,
      ),
    },
    covered: [
      'production FileView diagnostics',
      'editable saved source recovery',
      'isolated packaged compiler guest',
    ],
    localAcceptance: acceptance.positionedDiagnostics,
  }
}
