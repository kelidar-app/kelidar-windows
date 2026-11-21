import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TRAY_LABELS,
  trayTemplate,
  type TrayActions,
} from '../../src/main/platform/tray-menu'
import { ipcContract } from '../../src/shared/ipc'
import type { TunnelView } from '../../src/shared/tunnels'

const NOW = '2026-11-21T10:00:00.000Z'
const tunnel = (id: string, name: string, status: TunnelView['status']): TunnelView => ({
  id,
  name,
  hostId: 'h',
  hostName: 'gateway',
  type: 'local',
  bindHost: '127.0.0.1',
  bindPort: 5432,
  targetHost: 'localhost',
  targetPort: 5432,
  autoStart: false,
  status,
  connections: 0,
  createdAt: NOW,
  updatedAt: NOW,
})

function actions() {
  return {
    open: vi.fn<() => void>(),
    connect: vi.fn<(hostId: string) => void>(),
    setTunnel: vi.fn<(id: string, on: boolean) => void>(),
    lock: vi.fn<() => void>(),
    quit: vi.fn<() => void>(),
  } satisfies TrayActions
}

const click = (item: MenuItemConstructorOptions | undefined): void => {
  ;(item?.click as (() => void) | undefined)?.()
}
const byLabel = (items: MenuItemConstructorOptions[], label: string) =>
  items.find((item) => item.label === label)

describe('tray menu', () => {
  it('lists recent hosts and switches tunnels', () => {
    const act = actions()
    const items = trayTemplate(
      {
        locked: false,
        canLock: true,
        recent: [
          { id: 'a', name: 'web-01' },
          { id: 'b', name: 'db-01' },
        ],
        tunnels: [tunnel('t1', 'Postgres', 'on'), tunnel('t2', 'Panel', 'off')],
      },
      DEFAULT_TRAY_LABELS,
      act,
    )
    click(byLabel(items, 'web-01'))
    expect(act.connect).toHaveBeenCalledWith('a')
    const postgres = byLabel(items, 'Postgres')
    expect(postgres).toMatchObject({ type: 'checkbox', checked: true })
    click(postgres)
    expect(act.setTunnel).toHaveBeenCalledWith('t1', false)
    click(byLabel(items, 'Panel'))
    expect(act.setTunnel).toHaveBeenCalledWith('t2', true)
    expect(byLabel(items, 'Lock')?.enabled).toBe(true)
    click(byLabel(items, 'Quit Kelidar'))
    expect(act.quit).toHaveBeenCalled()
  })

  it('while locked shows no hosts, only running tunnels, and no Lock', () => {
    const items = trayTemplate(
      {
        locked: true,
        canLock: false,
        recent: [{ id: 'a', name: 'web-01' }],
        tunnels: [tunnel('t1', 'Postgres', 'reconnecting'), tunnel('t2', 'Panel', 'off')],
      },
      DEFAULT_TRAY_LABELS,
      actions(),
    )
    const labels = items.map((item) => item.label)
    expect(labels).not.toContain('web-01')
    expect(labels).toContain(DEFAULT_TRAY_LABELS.locked)
    expect(labels).toContain('Postgres (reconnecting)')
    expect(labels).not.toContain('Panel')
    expect(byLabel(items, 'Lock')?.enabled).toBe(false)
  })

  it('says so when there is nothing to list', () => {
    const items = trayTemplate(
      { locked: false, canLock: false, recent: [], tunnels: [] },
      DEFAULT_TRAY_LABELS,
      actions(),
    )
    const labels = items.map((item) => item.label)
    expect(labels).toContain(DEFAULT_TRAY_LABELS.noRecent)
    expect(labels).toContain(DEFAULT_TRAY_LABELS.noTunnels)
  })

  it('takes only known, short labels from the window', () => {
    const schema = ipcContract['tray:labels'].request
    expect(schema.safeParse(DEFAULT_TRAY_LABELS).success).toBe(true)
    expect(schema.safeParse({ ...DEFAULT_TRAY_LABELS, extra: 'x' }).success).toBe(false)
    expect(schema.safeParse({ ...DEFAULT_TRAY_LABELS, quit: 'x'.repeat(500) }).success).toBe(false)
  })
})
