import { execFile } from 'node:child_process'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  _electron,
  test as base,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
  type TestStepInfo,
} from '@playwright/test'
import { startGoogleStandIn, type GoogleStandIn } from './google'
import { buildProfile, GOOGLE_BY_VAULT } from './profile'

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

let application: ElectronApplication | null = null
let recording: Page | null = null
let region: Region | null = null
let recordingStartedAt = 0
let firstStepAt: number | null = null
let lastStepAt: number | null = null
let captions: { title: string; start: number; end: number }[] = []

export const test = base.extend<{ page: Page; electronApp: ElectronApplication }>({
  electronApp: async ({ page }, use) => {
    const app = application
    if (!app || !app.windows().includes(page)) throw new Error('No owned demo application.')
    await use(app)
  },
  page: async ({}, use, testInfo) => {
    const desktop = dirname(testInfo.config.configFile!)
    const root = await mkdtemp(join(tmpdir(), 'holi-demo-'))
    let google: GoogleStandIn | null = null
    try {
      google = await startGoogleStandIn(Object.values(GOOGLE_BY_VAULT))
      const { profile, vaults } = await buildProfile(root, desktop)
      const app = await _electron.launch({
        args: [desktop],
        env: {
          ...inheritedEnv(),
          HOLI_DEMO_PROFILE: profile,
          HOLI_VAULT_ROOT: vaults,
          HOLI_DEMO_GOOGLE: google.origin,
        },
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
        application = app
        recording = page
        await use(page)
      } finally {
        application = null
        recording = null
        const cropped = region
        const start = firstStepAt === null ? 0 : (firstStepAt - recordingStartedAt) / 1000
        const end = lastStepAt === null ? undefined : (lastStepAt - recordingStartedAt) / 1000
        const stepCaptions = captions
        region = null
        firstStepAt = null
        lastStepAt = null
        captions = []
        let captionRender: { images: string[]; band: number } | null = null
        try {
          if (cropped && stepCaptions.length > 0) {
            captionRender = await renderCaptions(page, stepCaptions, cropped, testInfo.outputDir)
          }
        } finally {
          const closed = await Promise.race([
            app.close().then(() => true),
            new Promise<false>((done) => setTimeout(() => done(false), 15_000)),
          ])
          if (!closed && pid !== undefined) process.kill(pid, 'SIGKILL')
        }
        const raw = testInfo.outputPath('raw.webm')
        await page.video()?.saveAs(raw)
        await finishVideo(
          raw,
          testInfo.outputPath('video.webm'),
          start,
          cropped,
          end,
          stepCaptions,
          captionRender,
        )
        await Promise.all((captionRender?.images ?? []).map((path) => rm(path, { force: true })))
      }
    } finally {
      await google?.close()
      await rm(root, { recursive: true, force: true })
    }
  },
})

function inheritedEnv(): Record<string, string> {
  const dropped = new Set([
    'ELECTRON_RENDERER_URL',
    'ELECTRON_RUN_AS_NODE',
    'HOLI_GOOGLE_CLIENT_ID',
    'HOLI_GOOGLE_CLIENT_SECRET',
  ])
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
        const active = recording
        const started = performance.now()
        let caption:
          Awaited<ReturnType<NonNullable<typeof active>['screencast']['showOverlay']>> | undefined
        if (active && !region) caption = await active.screencast.showOverlay(captionHtml(title))
        if (active) firstStepAt ??= started
        try {
          return await body(info)
        } finally {
          const ended = performance.now()
          if (active) {
            lastStepAt = ended
            if (region)
              captions.push({
                title,
                start: (started - recordingStartedAt) / 1000,
                end: (ended - recordingStartedAt) / 1000,
              })
          }
          await caption?.dispose()
        }
      },
      options,
    ),
  { skip: step.skip },
)

function captionHtml(title: string): string {
  const text = escapeHtml(title)
  const frame = region ?? { x: 0, y: 0, ...SIZE }
  const lift = region ? 16 : CAPTION_BAND
  return `<div style="position: absolute; left: ${frame.x + frame.width / 2}px;
    top: ${frame.y + frame.height - lift}px; transform: translate(-50%, -100%);
    width: max-content; max-width: ${Math.min(frame.width - 32, SIZE.width * 0.8)}px;
    padding: 8px 16px; border-radius: 8px; background: rgba(0, 0, 0, 0.78); color: white;
    font: 500 20px/1.3 system-ui, sans-serif; text-align: center;">${text}</div>`
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
}

async function renderCaptions(
  page: Page,
  steps: { title: string }[],
  box: Region,
  directory: string,
): Promise<{ images: string[]; band: number }> {
  const images: string[] = []
  let band = 0
  for (const step of steps) {
    await page.setContent(
      `<html><body style="margin:0;width:${box.width}px;background:transparent"><div id="caption" style="box-sizing:border-box;width:${box.width - 32}px;margin:16px auto;padding:8px 16px;font:500 20px/1.3 system-ui,sans-serif">${escapeHtml(step.title)}</div></body></html>`,
    )
    band = Math.max(band, Math.ceil((await page.locator('#caption').boundingBox())!.height) + 32)
  }
  for (const [index, step] of steps.entries()) {
    await page.setContent(`<html><body style="margin:0;width:${box.width}px;background:transparent"><div id="caption"
      style="box-sizing:border-box;width:${box.width - 32}px;margin:16px auto;padding:8px 16px;
      border-radius:8px;background:rgba(0,0,0,.78);color:white;font:500 20px/1.3 system-ui,sans-serif;
      text-align:center">${escapeHtml(step.title)}</div></body></html>`)
    const caption = page.locator('#caption')
    const height = Math.ceil((await caption.boundingBox())!.height) + 32
    const image = join(directory, `caption-${index}.png`)
    await page.screenshot({
      path: image,
      omitBackground: true,
      scale: 'css',
      clip: { x: 0, y: 0, width: box.width, height },
    })
    images.push(image)
  }
  return { images, band }
}

function captionFilter(
  box: Region,
  steps: { start: number; end: number }[],
  render: { images: string[]; band: number } | null,
): string[] {
  if (steps.length === 0 || !render)
    return ['-vf', `crop=${box.width}:${box.height}:${box.x}:${box.y}`]
  const band = render.band
  const graph = [
    `[0:v]crop=${box.width}:${box.height}:${box.x}:${box.y},pad=${box.width}:${box.height + band}:0:0:black[base]`,
  ]
  let current = 'base'
  const inputs: string[] = []
  for (const [index, step] of steps.entries()) {
    inputs.push('-loop', '1', '-i', render.images[index]!)
    const next = `v${index}`
    graph.push(`[${index + 1}:v]format=rgba[caption${index}]`)
    graph.push(
      `[${current}][caption${index}]overlay=0:${box.height}:enable='between(t,${step.start.toFixed(3)},${step.end.toFixed(3)})'[${next}]`,
    )
    current = next
  }
  graph.push(`[${current}]format=yuv420p[out]`)
  return [...inputs, '-filter_complex', graph.join(';'), '-map', '[out]']
}

export async function externalUrls(): Promise<string[]> {
  const app = application
  if (!app) throw new Error('No owned demo application.')
  return app.evaluate(({ app: electron }) => {
    const demo = electron as typeof electron & { holiDemoExternalUrls?: () => string[] }
    return demo.holiDemoExternalUrls?.() ?? []
  })
}

export async function crop(target: Locator): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error(`crop: ${target} is not visible`)
  const even = (n: number) => Math.floor(n / 2) * 2
  const x = even(Math.max(0, box.x - CROP_MARGIN))
  const y = even(Math.max(0, box.y - CROP_MARGIN))
  const right = Math.min(SIZE.width, box.x + box.width + CROP_MARGIN)
  const bottom = Math.min(SIZE.height, box.y + box.height + CROP_MARGIN)
  if (right - x < MIN_CROP || bottom - y < MIN_CROP) {
    throw new Error(
      `crop: ${target} is outside the ${SIZE.width}x${SIZE.height} window ` +
        `(at ${Math.round(box.x)},${Math.round(box.y)}). Bring it into view before calling crop.`,
    )
  }
  region = { x, y, width: even(right - x), height: even(bottom - y) }
  await target.page().screencast.showActions({ ...ACTIONS, style: { title: 'display: none' } })
}

export async function finishVideo(
  raw: string,
  to: string,
  start: number,
  box: Region | null,
  end?: number,
  steps: { title: string; start: number; end: number }[] = [],
  render: { images: string[]; band: number } | null = null,
) {
  const relativeSteps = steps.map((step) => ({ start: step.start - start, end: step.end - start }))
  const filter = box ? captionFilter(box, relativeSteps, render) : []
  const part = `${to}.part.webm`
  try {
    await encode(raw, part, start, filter, end)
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

async function encode(from: string, to: string, start: number, filter: string[], end?: number) {
  await promisify(execFile)('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-ss',
    start.toFixed(3),
    '-i',
    from,
    ...filter,
    ...(end === undefined ? [] : ['-t', Math.max(0, end - start).toFixed(3)]),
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

export async function openMailbox(page: Page, name: string): Promise<void> {
  const menu = page.getByRole('button', { name: /^Mail view: / }).describe('Mail view')
  if (await menu.isVisible()) {
    await menu.click()
    await page.getByRole('menuitemradio', { name, exact: true }).describe(name).click()
  } else {
    await page.getByRole('tab', { name, exact: true }).describe(name).click()
  }
}
