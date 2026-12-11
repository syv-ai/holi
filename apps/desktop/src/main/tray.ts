import { app, Menu, nativeImage, Tray } from 'electron'
import iconDataUrl from '../../assets/menu-bar-icon.png?inline'

export function createTray(deps: { openWindow: () => void; tooltip: string }): Tray {
  const icon = nativeImage.createEmpty()
  icon.addRepresentation({ scaleFactor: 2, dataURL: iconDataUrl })
  if (process.platform === 'darwin') icon.setTemplateImage(false)

  const tray = new Tray(icon)
  tray.setToolTip(deps.tooltip)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Holi', click: () => deps.openWindow() },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  )
  return tray
}
