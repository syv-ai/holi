import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _electron, test as base, expect, type Page, type TestStepInfo } from '@playwright/test'
import { buildProfile } from './profile'

export { expect }

const SIZE = { width: 1280, height: 800 }

let recording: Page | null = null

export const test = base.extend<{ page: Page }>({
  page: async ({}, use, testInfo) => {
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
          showActions: { position: 'bottom-right', cursor: 'pointer', duration: 1200 },
        },
      })
      const pid = app.process().pid
      const page = await app.firstWindow()
      try {
        await app.evaluate(({ BrowserWindow }, { width, height }) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(width, height)
        }, SIZE)
        await expect(page.locator('[data-slot=tree-item]').first()).toBeVisible({
          timeout: 60_000,
        })
        await expect(view(page, 'Board')).toBeVisible()
        recording = page
        await use(page)
      } finally {
        recording = null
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

function inheritedEnv(): Record<string, string> {
  const dropped = new Set(['ELECTRON_RENDERER_URL', 'ELECTRON_RUN_AS_NODE'])
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !dropped.has(entry[0]),
    ),
  )
}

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

function view(page: Page, name: string) {
  return page
    .getByRole('button', { name: new RegExp(`^${name}\\b`) })
    .first()
    .describe(name)
}

export async function openView(page: Page, name: string): Promise<void> {
  await view(page, name).click()
}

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
