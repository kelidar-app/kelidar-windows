import path from 'node:path'
import { app, Menu, nativeImage, Tray, type NativeImage } from 'electron'
import { APP } from '@shared/app'
import type { TrayLabels } from '@shared/tray'
import { DEFAULT_TRAY_LABELS, trayTemplate, type TrayActions, type TrayMenuData } from './tray-menu'

async function trayIcon(): Promise<NativeImage> {
  // The installed app's own icon; in development, the source image.
  if (app.isPackaged) {
    const icon = await app.getFileIcon(process.execPath, { size: 'normal' })
    if (!icon.isEmpty()) return icon
  }
  const image = nativeImage.createFromPath(path.join(app.getAppPath(), 'resources', 'icon.png'))
  return image.isEmpty() ? image : image.resize({ width: 32, height: 32, quality: 'best' })
}

/**
 * The icon next to the clock: a click opens the window; the right-click menu
 * has recent hosts, tunnel switches, Lock and Quit. The menu is built when
 * it opens, so it always shows the current state.
 */
export class AppTray {
  private tray: Tray | undefined
  private labels: TrayLabels = DEFAULT_TRAY_LABELS

  constructor(
    private readonly data: () => Promise<TrayMenuData>,
    private readonly actions: TrayActions,
  ) {}

  async create(): Promise<void> {
    if (this.tray !== undefined) return
    const tray = new Tray(await trayIcon())
    this.tray = tray
    tray.setToolTip(APP.name)
    tray.on('click', () => {
      this.actions.open()
    })
    tray.on('right-click', () => {
      void this.data().then((data) => {
        if (tray.isDestroyed()) return
        tray.popUpContextMenu(Menu.buildFromTemplate(trayTemplate(data, this.labels, this.actions)))
      })
    })
  }

  setLabels(labels: TrayLabels): void {
    this.labels = labels
  }

  getLabels(): TrayLabels {
    return this.labels
  }

  destroy(): void {
    this.tray?.destroy()
    this.tray = undefined
  }
}
