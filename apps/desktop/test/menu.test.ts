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

  it('keeps whole-window reload separate from document refresh', () => {
    installAppMenu(() => null)
    const developer = menu.template.find((item) => item.label === 'Developer')
    const view = menu.template.find((item) => item.label === 'View')
    const developerItems = developer?.submenu as Array<Record<string, unknown>>
    const viewItems = view?.submenu as Array<Record<string, unknown>>
    const reload = developerItems.find((item) => item.role === 'reload')
    const refreshDocument = viewItems.find((item) => item.label === 'Refresh document')

    expect(reload).toMatchObject({ role: 'reload', accelerator: 'CmdOrCtrl+Shift+R' })
    expect(refreshDocument).toMatchObject({ accelerator: 'CmdOrCtrl+R' })
  })
})
