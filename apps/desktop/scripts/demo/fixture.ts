/**
 * What a demo spec imports: `import { test, expect } from 'holi-demo'`.
 *
 * `page` is the built Holi's main window, 1280x800, started in demo mode on a
 * fresh throwaway profile (profile.mjs) with the seeded vault open. The video
 * of it lands at the test's output folder as `video.webm`.
 *
 * Playwright's step captions (`video.show.test`) only reach browser contexts it
 * creates, not an Electron window, so each `test.step` title is put on screen
 * here instead, through the public screencast overlay. Action labels and the
 * cursor are Electron's own (`recordVideo.showActions`).
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _electron, test as base, expect, type Page, type TestStepInfo } from '@playwright/test'
import { buildProfile } from './profile'

export { expect }

const SIZE = { width: 1280, height: 800 }

/** The window the running test records, for the step captions. One worker. */
let recording: Page | null = null

export const test = base.extend<{ page: Page }>({
  page: async ({}, use, testInfo) => {
    // apps/desktop, where the config is: the app Electron starts.
    const desktop = dirname(testInfo.config.configFile!)
    const root = await mkdtemp(join(tmpdir(), 'holi-demo-'))
    try {
      const { profile, vaults } = await buildProfile(root, desktop)
      const app = await _electron.launch({
        args: [desktop],
        env: { ...inheritedEnv(), HOLI_DEMO_PROFILE: profile, HOLI_VAULT_ROOT: vaults },
        recordVideo: {
          dir: join(root, 'video'),
          size: SIZE,
          // Bottom right: the tab strip and toolbars a demo clicks are at the top.
          showActions: { position: 'bottom-right', cursor: 'pointer', duration: 1200 },
        },
      })
      const pid = app.process().pid
      const page = await app.firstWindow()
      try {
        await app.evaluate(({ BrowserWindow }, { width, height }) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(width, height)
        }, SIZE)
        // Open: the vault's files are listed and the rail has its views.
        await expect(page.locator('[data-slot=tree-item]').first()).toBeVisible({
          timeout: 60_000,
        })
        await expect(view(page, 'Board')).toBeVisible()
        recording = page
        await use(page)
      } finally {
        recording = null
        // Quitting can wait on the vault's last sync. The recording is done by
        // then, so a quit that hangs is stopped by its pid.
        const closed = await Promise.race([
          app.close().then(() => true),
          new Promise<false>((done) => setTimeout(() => done(false), 15_000)),
        ])
        if (!closed && pid !== undefined) process.kill(pid, 'SIGKILL')
        await page.video()?.saveAs(testInfo.outputPath('video.webm'))
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
})

/** This environment for the app, less what would point it at a dev server or
 *  start it as plain Node: what reviewers see is the built app. */
function inheritedEnv(): Record<string, string> {
  const dropped = new Set(['ELECTRON_RENDERER_URL', 'ELECTRON_RUN_AS_NODE'])
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !dropped.has(entry[0]),
    ),
  )
}

/** Every `test.step` title as an on-screen caption while the step runs. */
const step = test.step
test.step = Object.assign(
  <T>(
    title: string,
    body: (info: TestStepInfo) => T | Promise<T>,
    options?: Parameters<typeof step>[2],
  ): Promise<T> =>
    step(
      title,
      async (info) => {
        const caption = await recording?.screencast.showOverlay(captionHtml(title))
        try {
          return await body(info)
        } finally {
          await caption?.dispose()
        }
      },
      options,
    ),
  { skip: step.skip },
)

function captionHtml(title: string): string {
  const text = title.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  return `<div style="position: absolute; bottom: 72px; left: 50%; transform: translateX(-50%);
    max-width: 80%; padding: 8px 16px; border-radius: 8px; background: rgba(0, 0, 0, 0.78);
    color: white; font: 500 20px/1.3 system-ui, sans-serif;">${text}</div>`
}

/** A view in the sidebar's rail, by name: Board, Apps, Mail, Calendar. Its
 *  accessible name can carry a status after the name ("Board, 3 open tasks"). */
function view(page: Page, name: string) {
  return page
    .getByRole('button', { name: new RegExp(`^${name}\\b`) })
    .first()
    .describe(name)
}

/** Opens a view from the rail. */
export async function openView(page: Page, name: string): Promise<void> {
  await view(page, name).click()
}

/** Opens a vault file from the sidebar's tree, expanding its folders on the
 *  way: `openFile(page, 'Meetings/Kickoff with Acme.md')`. */
export async function openFile(page: Page, path: string): Promise<void> {
  const parts = path.split('/')
  for (const [i, part] of parts.entries()) {
    const name = i === parts.length - 1 ? part.replace(/\.md$/, '') : part
    const row = page
      .locator('[data-slot=tree-item]')
      .filter({ has: page.getByText(name, { exact: true }) })
      .first()
      .describe(name)
    if ((await row.getAttribute('aria-expanded')) === 'true') continue
    await row.click()
  }
}
