import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { finishVideo } from '../scripts/demo/fixture'

const run = promisify(execFile)
const available = await run('ffmpeg', ['-filters']).then(
  () => true,
  () => false,
)
let directory: string | undefined

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

describe('demo video captions', () => {
  it.skipIf(!available)('keeps cropped content above the measured caption band', async () => {
    directory = await mkdtemp(join(tmpdir(), 'holi-demo-video-'))
    const raw = join(directory, 'raw.webm')
    const output = join(directory, 'output.webm')
    const caption = join(directory, 'caption.png')
    await run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=160x120:r=10:d=1',
      '-c:v',
      'libvpx-vp9',
      raw,
    ])
    await run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=yellow:s=80x64',
      '-frames:v',
      '1',
      caption,
    ])
    await finishVideo(
      raw,
      output,
      0,
      { x: 20, y: 20, width: 80, height: 40 },
      0.8,
      [{ title: 'wrapped caption', start: 0, end: 0.8 }],
      { images: [caption], band: 64 },
    )
    const { stdout: dimensions } = await run('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=s=x:p=0',
      output,
    ])
    expect(dimensions.trim()).toBe('80x104')
    const { stdout: duration } = await run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      output,
    ])
    expect(Number(duration.trim())).toBeGreaterThanOrEqual(0.7)
    expect(Number(duration.trim())).toBeLessThan(0.9)
    const { stdout: frame } = await run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        output,
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 1024 * 1024 },
    )
    const pixel = (x: number, y: number) => [
      ...frame.subarray((y * 80 + x) * 3, (y * 80 + x) * 3 + 3),
    ]
    expect(pixel(40, 39)[0]).toBeGreaterThan(180)
    expect(pixel(40, 39)[1]).toBeLessThan(80)
    expect(pixel(40, 50)[0]).toBeGreaterThan(180)
    expect(pixel(40, 50)[1]).toBeGreaterThan(180)
  })
})
