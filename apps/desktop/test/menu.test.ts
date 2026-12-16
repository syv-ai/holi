import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const menu = vi.hoisted(() => ({
  template: [] as Array<Record<string, unknown>>,
  setApplicationMenu: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { isPackaged: false },
  Menu: {
    buildFromTemplate: (template: Array<Record<string, unknown>>) => {
      menu.template = template
      return template
    },
    setApplicationMenu: menu.setApplicationMenu,
  },
}))

import { installAppMenu } from '../src/main/menu'

describe('application menu', () => {
  beforeEach(() => {
    menu.template = []
    menu.setApplicationMenu.mockClear()
  })

  it('delivers document refresh through the menu accelerator', () => {
    const send = vi.fn()
    const window = { webContents: { send } } as unknown as BrowserWindow
    installAppMenu(() => window)
    const items = menu.template.flatMap(
      (item) => (item.submenu ?? []) as Array<Record<string, unknown>>,
    )
    const refresh = items.find((item) => item.accelerator === 'CmdOrCtrl+R')

    ;(refresh?.click as (() => void) | undefined)?.()

    expect(send).toHaveBeenCalledWith('menu:command', 'document.reload')
  })
})
