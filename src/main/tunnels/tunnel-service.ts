import { randomUUID } from 'node:crypto'
import type { Id, TunnelRecord } from '@shared/records'
import type { TunnelSaveRequest } from '@shared/tunnels'
import { AppError } from '../ipc/app-error'
import { live } from '../keychain/auth-store'
import type { VaultService } from '../vault/service'

/** A saved tunnel and the name of its host. */
export interface StoredTunnel {
  record: TunnelRecord
  hostName: string
}

/** Saved tunnels in the vault. They hold no secrets: the host's sign-in is used. */
export class TunnelService {
  constructor(
    private readonly vaults: VaultService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(): Promise<StoredTunnel[]> {
    const data = (await this.vaults.get()).read()
    const hosts = new Map(data.hosts.filter(live).map((host) => [host.id, host.name]))
    return data.tunnels
      .filter(live)
      .flatMap((record) => {
        const hostName = hosts.get(record.hostId)
        // A tunnel whose host was deleted is left out.
        return hostName === undefined ? [] : [{ record, hostName }]
      })
      .sort((a, b) =>
        a.record.name.localeCompare(b.record.name, undefined, { sensitivity: 'base' }),
      )
  }

  async get(id: Id): Promise<StoredTunnel> {
    const found = (await this.list()).find((item) => item.record.id === id)
    if (found === undefined) throw new AppError('TUNNEL_NOT_FOUND')
    return found
  }

  async save(request: TunnelSaveRequest): Promise<StoredTunnel> {
    const vault = await this.vaults.get()
    const before = vault.read()
    const host = before.hosts.find((item) => item.id === request.hostId && live(item))
    if (host === undefined) throw new AppError('HOST_NOT_FOUND')
    if (
      request.id !== undefined &&
      !before.tunnels.some((item) => item.id === request.id && live(item))
    ) {
      throw new AppError('TUNNEL_NOT_FOUND')
    }
    const record = await vault.update((data) => {
      const now = this.now().toISOString()
      const existing = data.tunnels.find((item) => item.id === request.id && live(item))
      const next: TunnelRecord = {
        id: existing?.id ?? randomUUID(),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        name: request.name.trim(),
        hostId: request.hostId,
        type: request.type,
        bindHost: request.bindHost.trim(),
        bindPort: request.bindPort,
        ...(request.targetHost === undefined ? {} : { targetHost: request.targetHost.trim() }),
        ...(request.targetPort === undefined ? {} : { targetPort: request.targetPort }),
        ...(request.autoStart === true ? { autoStart: true } : {}),
        ...(request.preset === undefined ? {} : { preset: request.preset }),
      }
      if (existing === undefined) data.tunnels.push(next)
      else data.tunnels[data.tunnels.indexOf(existing)] = next
      return next
    })
    return { record, hostName: host.name }
  }

  async delete(id: Id): Promise<void> {
    const vault = await this.vaults.get()
    await vault.update((data) => {
      const tunnel = data.tunnels.find((item) => item.id === id && live(item))
      if (tunnel === undefined) throw new AppError('TUNNEL_NOT_FOUND')
      const now = this.now().toISOString()
      tunnel.deletedAt = now
      tunnel.updatedAt = now
    })
  }
}
