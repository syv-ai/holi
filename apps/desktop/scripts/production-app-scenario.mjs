import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeScreencast } from './native-smoke-recording.mjs'

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })

export async function runProductionAppScenario({
  page,
  inspector,
  profile,
  evidence,
  signal,
  root,
}) {
  const frames = []
  const started = process.hrtime.bigint()
  const capture = async (label) => {
    const result = await page.call('Page.captureScreenshot', { format: 'png' })
    const image = Buffer.from(result.data, 'base64')
    await writeFile(join(evidence, `${label}.png`), image, { flag: 'wx' })
    frames.push({ image, timestamp: Number(process.hrtime.bigint() - started) / 1e9 })
    return image
  }
  await page.call('Page.enable')
  await page.call('Runtime.enable')
  const dimensions = await page.evaluate('({width:innerWidth,height:innerHeight})')
  const clickAt = async (x, y) =>
    page
      .call('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        clickCount: 1,
      })
      .then(() =>
        page.call('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button: 'left',
          clickCount: 1,
        }),
      )
  const inspect = await inspector.evaluate(
    `({versions:process.versions, appPath:require('electron').app.getAppPath(), userData:require('electron').app.getPath('userData'), url:require('electron').BrowserWindow.getAllWindows()[0]?.webContents.getURL()})`,
  )
  const hashes = {}
  for (const [index, vault] of profile.vaults.entries()) {
    const marker = `Production acceptance ${index + 1} ${Date.now()}`
    if (index === 0) {
      await capture('vault-alpha-before.png')
    }
    await page.evaluate(`document.body.innerText`)
    const editable = await page.evaluate(
      `(()=>{const e=document.querySelector('[contenteditable="true"]');if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
    )
    if (!editable) throw new Error('Production acceptance could not find the visible note editor')
    await clickAt(editable.x, editable.y)
    await page.call('Input.insertText', { text: `\n${marker}` })
    await sleep(1200, signal)
    const bytes = await readFile(join(vault.clone, vault.notePath))
    assert(bytes.includes(Buffer.from(marker)), 'edited note was not saved to its fixture vault')
    hashes[vault.remote] = createHash('sha256').update(bytes).digest('hex')
    if (index === 1) await capture('vault-beta.png')
  }
  await capture('vault-returned.png')
  let video = null
  let videoError = null
  try {
    await encodeScreencast(frames, { root, evidence, filename: 'production-app.webm' })
    video = 'production-app.webm'
  } catch (error) {
    videoError = error.message
  }
  return {
    inspector: inspect,
    viewport: dimensions,
    editedVaults: hashes,
    screenshots: ['vault-alpha-before.png', 'vault-beta.png', 'vault-returned.png'],
    video,
    videoError,
  }
}
