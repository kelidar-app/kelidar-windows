import type { MenuItemConstructorOptions } from 'electron'
import type { TrayLabels } from '@shared/tray'
import type { TunnelView } from '@shared/tunnels'

export const DEFAULT_TRAY_LABELS: TrayLabels = {
  open: 'Open Kelidar',
  recent: 'Recent hosts',
  noRecent: 'No recent hosts',
  tunnels: 'Tunnels',
  noTunnels: 'No tunnels',
  reconnecting: 'reconnecting',
  failed: 'stopped',
  locked: 'Locked: open Kelidar to unlock',
  lock: 'Lock',
  quit: 'Quit Kelidar',
  hiddenTitle: 'Kelidar is still running',
  hiddenBody: 'Open it from the icon next to the clock. Tunnels stay on.',
}

/** How many recent hosts the menu lists. */
export const TRAY_RECENT = 5

export interface TrayMenuData {
  locked: boolean
  canLock: boolean
  recent: readonly { id: string; name: string }[]
  tunnels: readonly TunnelView[]
}

export interface TrayActions {
  open: () => void
  connect: (hostId: string) => void
  setTunnel: (id: string, on: boolean) => void
  lock: () => void
  quit: () => void
}

/** The tray's right-click menu. Pure, so it can be tested without Electron. */
export function trayTemplate(
  data: TrayMenuData,
  labels: TrayLabels,
  actions: TrayActions,
): MenuItemConstructorOptions[] {
  const header = (text: string): MenuItemConstructorOptions => ({ label: text, enabled: false })
  const items: MenuItemConstructorOptions[] = [
    { label: labels.open, click: actions.open },
    { type: 'separator' },
  ]
  if (data.locked) {
    items.push(header(labels.locked))
  } else {
    items.push(header(labels.recent))
    if (data.recent.length === 0) items.push({ label: labels.noRecent, enabled: false })
    for (const host of data.recent.slice(0, TRAY_RECENT)) {
      items.push({
        label: host.name,
        click: () => {
          actions.connect(host.id)
        },
      })
    }
  }
  // Running tunnels can be switched off even while locked.
  const tunnels = data.locked
    ? data.tunnels.filter((tunnel) => tunnel.status !== 'off')
    : data.tunnels
  items.push({ type: 'separator' }, header(labels.tunnels))
  if (tunnels.length === 0) items.push({ label: labels.noTunnels, enabled: false })
  for (const tunnel of tunnels) {
    const on = tunnel.status !== 'off' && tunnel.status !== 'error'
    const note =
      tunnel.status === 'reconnecting' || tunnel.status === 'starting'
        ? ` (${labels.reconnecting})`
        : tunnel.status === 'error'
          ? ` (${labels.failed})`
          : ''
    items.push({
      label: `${tunnel.name}${note}`,
      type: 'checkbox',
      checked: on,
      click: () => {
        actions.setTunnel(tunnel.id, !on)
      },
    })
  }
  items.push(
    { type: 'separator' },
    { label: labels.lock, enabled: data.canLock, click: actions.lock },
    { label: labels.quit, click: actions.quit },
  )
  return items
}
