import { execFile } from 'node:child_process'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  _electron,
  test as base,
  expect,
  type Locator,
  type Page,
  type TestStepInfo,
} from '@playwright/test'
import { buildProfile } from './profile'

export { expect }

const SIZE = { width: 1280, height: 800 }
const CROP_MARGIN = 16
const CAPTION_BAND = 72
const MIN_CROP = 32
const ACTIONS = { position: 'bottom-right', cursor: 'pointer', duration: 1200 } as const

interface Region {
  x: number
  y: number
  width: number
  height: number
}

let recording: Page | null = null
let region: Region | null = null
let recordingStartedAt = 0
let firstStepAt: number | null = null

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
          showActions: ACTIONS,
        },
      })
      const pid = app.process().pid
      const page = await app.firstWindow()
      recordingStartedAt = performance.now()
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
        const cropped = region
        const start = firstStepAt === null ? 0 : (firstStepAt - recordingStartedAt) / 1000
        region = null
        firstStepAt = null
        const closed = await Promise.race([
          app.close().then(() => true),
          new Promise<false>((done) => setTimeout(() => done(false), 15_000)),
        ])
        if (!closed && pid !== undefined) process.kill(pid, 'SIGKILL')
        const raw = testInfo.outputPath('raw.webm')
        await page.video()?.saveAs(raw)
        await finishVideo(raw, testInfo.outputPath('video.webm'), start, cropped)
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
        if (recording) firstStepAt ??= performance.now()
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
  const frame = region ?? { x: 0, y: 0, ...SIZE }
  const lift = region ? 16 : CAPTION_BAND
  return `<div style="position: absolute; left: ${frame.x + frame.width / 2}px;
    top: ${frame.y + frame.height - lift}px; transform: translate(-50%, -100%);
    width: max-content; max-width: ${Math.min(frame.width - 32, SIZE.width * 0.8)}px;
    padding: 8px 16px; border-radius: 8px; background: rgba(0, 0, 0, 0.78); color: white;
    font: 500 20px/1.3 system-ui, sans-serif; text-align: center;">${text}</div>`
}

export async function crop(target: Locator): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error(`crop: ${target} is not visible`)
  const even = (n: number) => Math.floor(n / 2) * 2
  const x = even(Math.max(0, box.x - CROP_MARGIN))
  const y = even(Math.max(0, box.y - CROP_MARGIN))
  const right = Math.min(SIZE.width, box.x + box.width + CROP_MARGIN)
  const bottom = Math.min(SIZE.height, box.y + box.height + CROP_MARGIN + CAPTION_BAND)
  if (right - x < MIN_CROP || bottom - y < MIN_CROP) {
    throw new Error(
      `crop: ${target} is outside the ${SIZE.width}x${SIZE.height} window ` +
        `(at ${Math.round(box.x)},${Math.round(box.y)}). Bring it into view before calling crop.`,
    )
  }
  region = { x, y, width: even(right - x), height: even(bottom - y) }
  await target.page().screencast.showActions({ ...ACTIONS, style: { title: 'display: none' } })
}

async function finishVideo(raw: string, to: string, start: number, box: Region | null) {
  const filter = box ? ['-vf', `crop=${box.width}:${box.height}:${box.x}:${box.y}`] : []
  const part = `${to}.part.webm`
  try {
    await encode(raw, part, start, filter)
  } catch (error) {
    await rm(part, { force: true })
    await rename(raw, to)
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(
      `ffmpeg could not trim or crop the video; kept the full recording at ${to}\n${reason}`,
    )
  }
  await rename(part, to)
  await rm(raw)
}

async function encode(from: string, to: string, start: number, filter: string[]) {
  await promisify(execFile)('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-i',
    from,
    '-ss',
    start.toFixed(3),
    ...filter,
    '-c:v',
    'libvpx-vp9',
    '-crf',
    '24',
    '-b:v',
    '0',
    '-deadline',
    'good',
    '-cpu-used',
    '4',
    '-row-mt',
    '1',
    '-an',
    to,
  ])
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
