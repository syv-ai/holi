import { join } from 'node:path'
import type { AppDoor, MainPlugin } from '../../../main/plugin-api'
import { previewRect, type PreviewRect } from './capabilities'
import { APPS_INFO } from '../info'
import { appsCapabilities, storeCapabilities } from './capabilities'
import { createAppCode } from './code'
import { envCapabilities, ENV_NAMESPACES } from './env'
import { admitApps, createAppGrants } from './grants'
import { createAppPreviews } from './previews'
import { appScheme } from './protocol'
import { appsSeed } from './seed'

const PREVIEW_WIDTH = 720
const CODE_HEAL_MS = 30_000

async function capture(
  rect: PreviewRect,
  win: Electron.BrowserWindow | null,
  current: () => boolean,
): Promise<Buffer | null> {
  if (!current() || win === null || win.isDestroyed() || !win.isVisible() || win.isMinimized()) {
    return null
  }
  const contents = win.webContents
  const zoom = contents.getZoomFactor()
  const image = await contents.capturePage({
    x: Math.round(rect.x * zoom),
    y: Math.round(rect.y * zoom),
    width: Math.round(rect.width * zoom),
    height: Math.round(rect.height * zoom),
  })
  if (!current() || win.isDestroyed() || contents.isDestroyed() || image.isEmpty()) return null
  const { width } = image.getSize()
  const small =
    width > PREVIEW_WIDTH ? image.resize({ width: PREVIEW_WIDTH, quality: 'good' }) : image
  return small.toJPEG(80)
}

export const appsMain: MainPlugin = {
  info: APPS_INFO,
  seed: appsSeed,
  schemes: [appScheme],
  activate(ctx) {
    const code = createAppCode(ctx.root, (bundle, codeHash) => {
      ctx.emit(ctx.remote, 'code-changed', { bundle, codeHash })
    })
    let nextHeal = 0
    const stopHealing = ctx.onSnapshot(() => {
      if (Date.now() < nextHeal) return
      nextHeal = Date.now() + CODE_HEAL_MS
      void code.scan().catch((error: unknown) => console.error('[apps] code scan:', error))
    })
    const grants = createAppGrants(join(ctx.userData, 'app-grants.json'), Date.now, code.read)
    const door: AppDoor = ctx.openAppDoor({ admit: admitApps(grants) })
    const previews = createAppPreviews(join(ctx.userData, 'app-previews'))
    const previewPlacements = new Map<string, { generation: number; rect: PreviewRect | null }>()
    ctx.on('preview-placement', (remote, payload) => {
      if (remote !== ctx.remote || payload === null || typeof payload !== 'object') return
      const value = payload as Record<string, unknown>
      if (
        typeof value.bundle !== 'string' ||
        typeof value.token !== 'string' ||
        typeof value.nonce !== 'string' ||
        typeof value.generation !== 'number' ||
        !Number.isSafeInteger(value.generation) ||
        value.generation < 1
      )
        return
      const window = ctx.window()
      if (
        window === null ||
        ctx.validateAppFrameLease({
          token: value.token,
          nonce: value.nonce,
          window,
          bundle: value.bundle,
        }) === null
      )
        return
      let rect: PreviewRect | null
      try {
        rect = value.rect === null ? null : previewRect(value.rect)
      } catch {
        return
      }
      const key = `${ctx.remote}\0${value.bundle}\0${value.token}`
      const previous = previewPlacements.get(key)
      if (value.generation <= (previous?.generation ?? 0)) return
      previewPlacements.set(key, { generation: value.generation, rect })
    })
    ctx.register(
      ['apps'],
      appsCapabilities({
        events: ctx,
        appDoor: () => door,
        grants,
        previews,
        previewPlacements,
        capture: (rect, window, current) => capture(rect, window, current),
        issueFrameLease: (bundle) => {
          const { token, nonce } = ctx.issueAppFrameLease(bundle)
          return { token, nonce }
        },
        releaseFrameLease: (token, bundle) => ctx.releaseAppFrameLease(token, bundle),
        validateFrameLease: (token, nonce, bundle) => {
          const window = ctx.window()
          return window === null
            ? null
            : ctx.validateAppFrameLease({ token, nonce, window, bundle })
        },
      }),
    )
    ctx.register(['store'], storeCapabilities())
    ctx.register(ENV_NAMESPACES, envCapabilities())
    ctx.emit(ctx.remote, 'commands-changed', null)
    return async () => {
      stopHealing()
      await code.close()
    }
  },
}
