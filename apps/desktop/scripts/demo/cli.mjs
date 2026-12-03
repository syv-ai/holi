#!/usr/bin/env node
/**
 * PR demo videos (AGENTS.md, Demo videos). Run from the repository root:
 *
 *   pnpm demo record [--dir <specs dir>] [--no-build]
 *   pnpm demo frames <video> [--at 1,3,5]
 *   pnpm demo attach <pr> <video> [--caption "…"]
 *
 * `record` builds Holi and records every `*.demo.ts` in the specs folder
 * (default <tmp>/holi-demos) into <dir>/output/<test>/video.webm. `frames`
 * pulls full-size PNGs out of a video, to look at before anyone else does.
 * `attach` posts a video as a comment on one pull request, re-encoded first
 * when it is over GitHub's 10 MB limit.
 *
 * Recording installs Playwright's ffmpeg if needed. Frame extraction and
 * re-encoding require system ffmpeg; attach also needs gh 2.99 or newer.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const DESKTOP = resolve(import.meta.dirname, '..', '..')
const ROOT = resolve(DESKTOP, '..', '..')
/** GitHub's attachment limit on the Free plan. */
const ATTACH_LIMIT = 10 * 1024 * 1024
/** pnpm runs a root script from the root; paths are typed where the person is. */
const here = (path) => resolve(process.env['INIT_CWD'] ?? process.cwd(), path)

const USAGE = `usage:
  pnpm demo record [--dir <specs dir>] [--no-build]
  pnpm demo frames <video> [--at 1,3,5]
  pnpm demo attach <pr> <video> [--caption "…"]`

function fail(message) {
  console.error(message)
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) fail(`${command}: ${result.error.message}`)
  return result.status ?? 1
}

function duration(video) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video],
    { encoding: 'utf8' },
  )
  return Number.parseFloat(out)
}

const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

function videosUnder(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true })
    .filter((path) => basename(path) === 'video.webm')
    .map((path) => join(dir, path))
}

function record(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { dir: { type: 'string' }, 'no-build': { type: 'boolean' } },
  })
  const dir = values.dir ? here(values.dir) : join(tmpdir(), 'holi-demos')
  if (!existsSync(dir)) fail(`No specs folder at ${dir}. Write a *.demo.ts there first.`)
  if (!values['no-build']) {
    const built = run('pnpm', ['--filter', '@holi/desktop', 'build'], { cwd: ROOT })
    if (built !== 0) process.exit(built)
  }
  const playwright = createRequire(join(DESKTOP, 'package.json')).resolve('@playwright/test/cli')
  const ffmpeg = run(process.execPath, [playwright, 'install', 'ffmpeg'], {
    cwd: DESKTOP,
  })
  if (ffmpeg !== 0) fail('Could not install Playwright ffmpeg for demo recording')
  const status = run(
    process.execPath,
    [playwright, 'test', '--config', 'playwright.demo.config.ts'],
    {
      cwd: DESKTOP,
      env: { ...process.env, DEMO_DIR: dir },
    },
  )
  for (const video of videosUnder(join(dir, 'output'))) {
    const seconds = duration(video).toFixed(1)
    console.log(`${video}  ${seconds}s  ${megabytes(statSync(video).size)}`)
  }
  process.exit(status)
}

function frames(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { at: { type: 'string' } },
  })
  if (positionals.length !== 1) fail(USAGE)
  const video = here(positionals[0])
  if (!existsSync(video)) fail(`No video at ${video}`)
  const length = duration(video)
  // Without --at, five evenly spaced moments, the ends left out.
  const times = values.at
    ? values.at.split(',').map(Number)
    : [1, 2, 3, 4, 5].map((i) => Number(((length * i) / 6).toFixed(1)))
  if (times.some((t) => !Number.isFinite(t) || t < 0)) fail(`--at takes seconds: ${values.at}`)
  const out = join(dirname(video), 'frames')
  mkdirSync(out, { recursive: true })
  for (const t of times) {
    const png = join(out, `${basename(video, '.webm')}-${t}s.png`)
    const status = run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-ss',
      String(t),
      '-i',
      video,
      '-frames:v',
      '1',
      png,
    ])
    if (status !== 0) fail(`ffmpeg could not take a frame at ${t}s`)
    console.log(png)
  }
}

function attach(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { caption: { type: 'string' } },
  })
  const [pr, file] = positionals
  if (positionals.length !== 2 || !/^\d+$/.test(pr)) fail(USAGE)
  let video = here(file)
  if (!existsSync(video)) fail(`No video at ${video}`)
  if (statSync(video).size > ATTACH_LIMIT) {
    const smaller = video.replace(/\.webm$/, '') + '.1280.webm'
    console.log(
      `${megabytes(statSync(video).size)} is over GitHub's limit; re-encoding to ${smaller}`,
    )
    const seconds = duration(video)
    if (!Number.isFinite(seconds) || seconds <= 0) {
      fail(`Could not determine a finite positive duration for ${video}`)
    }
    // Leave room beneath GitHub's 10 MB limit for container overhead.
    const bitrate = Math.floor((ATTACH_LIMIT * 0.9 * 8) / seconds)
    const status = run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      video,
      '-vf',
      'scale=1280:-2',
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      `${bitrate}`,
      '-an',
      smaller,
    ])
    if (status !== 0) fail('ffmpeg could not re-encode the video')
    if (statSync(smaller).size > ATTACH_LIMIT) {
      fail(`Re-encoded video is still over GitHub's 10 MB limit: ${smaller}`)
    }
    video = smaller
  }
  const args = ['pr', 'comment', pr, '--attach', video]
  if (values.caption) args.push('--body', values.caption)
  console.log(
    `Commenting on pull request #${pr} with ${video} (${megabytes(statSync(video).size)})`,
  )
  if (values.caption) console.log(`Caption: ${values.caption}`)
  process.exit(run('gh', args, { cwd: ROOT }))
}

const [verb, ...rest] = process.argv.slice(2)
if (verb === 'record') record(rest)
else if (verb === 'frames') frames(rest)
else if (verb === 'attach') attach(rest)
else fail(USAGE)
