import net from 'node:net'
import type { Duplex } from 'node:stream'
import type { Client, TcpConnectionDetails } from 'ssh2'
import type { ErrorCode } from '@shared/errors'
import { isLoopback, LOOPBACK, type TunnelStatus, type TunnelView } from '@shared/tunnels'
import { AppError } from '../ipc/app-error'
import { whenReady, type ConnectionState, type SshConnection } from '../ssh/connection'
import type { EventSink } from '../ssh/event-sink'
import { RETRYABLE } from '../ssh/session-manager'
import { socks5Handshake, SOCKS_REPLY, SocksError } from './socks5'
import type { StoredTunnel, TunnelService } from './tunnel-service'

export interface Lease {
  connection: SshConnection
  release: () => void
}

export interface TunnelManagerOptions {
  tunnels: Pick<TunnelService, 'list' | 'get'>
  /** A connection to a saved host without a terminal (SessionManager.lease). */
  lease: (owner: EventSink, hostId: string) => Promise<Lease>
  /** Every change of a tunnel's state, for every window. */
  emit: (view: TunnelView) => void
  /** Waits before starting again after the connection could not be made. */
  retryDelaysMs?: readonly number[]
  /** How long a program connecting to a local tunnel waits for the connection. */
  clientWaitMs?: number
}

const DEFAULT_RETRY_MS = [2000, 5000, 10_000, 30_000] as const

/** One saved host's connection, shared by its running tunnels. */
interface HostLink {
  hostId: string
  owner: EventSink
  lease: Lease
  users: Set<Active>
  /** Clients whose incoming remote-forward connections are routed already. */
  hooked: WeakSet<Client>
  unwatch: () => void
}

interface Active {
  stored: StoredTunnel
  owner: EventSink
  status: TunnelStatus
  error: ErrorCode | undefined
  server: net.Server | undefined
  /** Open connections: the local socket and the channel of each. */
  pairs: Set<{ socket: Duplex; channel: Duplex }>
  host: HostLink | undefined
  /** Remote tunnels: the port the server listens on, while it does. */
  remotePort: number | undefined
  retryTimer: NodeJS.Timeout | undefined
  attempt: number
  stopped: boolean
}

export function listenError(error: unknown): ErrorCode {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  if (code === 'EADDRINUSE') return 'TUNNEL_PORT_IN_USE'
  if (code === 'EACCES') return 'TUNNEL_PORT_FORBIDDEN'
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'TUNNEL_BIND_ADDRESS_INVALID'
  }
  return 'TUNNEL_PORT_FORBIDDEN'
}

/** Why the server would not open a forwarded connection (RFC 4254 reason codes). */
export function forwardError(error: unknown): ErrorCode {
  const reason = error instanceof Error && 'reason' in error ? error.reason : undefined
  if (reason === 1) return 'TUNNEL_FORWARD_REFUSED'
  if (reason === 2) return 'TUNNEL_TARGET_REFUSED'
  return 'TUNNEL_TARGET_UNREACHABLE'
}

function socksReplyFor(code: ErrorCode) {
  if (code === 'TUNNEL_FORWARD_REFUSED') return SOCKS_REPLY.notAllowed
  if (code === 'TUNNEL_TARGET_REFUSED') return SOCKS_REPLY.refused
  if (code === 'TUNNEL_TARGET_UNREACHABLE') return SOCKS_REPLY.hostUnreachable
  return SOCKS_REPLY.failure
}

/**
 * Runs saved tunnels. Each host gets one connection (a lease) shared by its
 * tunnels; it reconnects after a drop and the tunnels come back with it: a
 * local port stays open meanwhile, a remote port is asked for again.
 */
export class TunnelManager {
  private readonly active = new Map<string, Active>()
  /** Why a tunnel that is not running stopped, for the list. */
  private readonly failures = new Map<string, ErrorCode>()
  private readonly hosts = new Map<string, HostLink>()
  private readonly retryDelays: readonly number[]
  private readonly clientWaitMs: number

  constructor(private readonly options: TunnelManagerOptions) {
    this.retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_MS
    this.clientWaitMs = options.clientWaitMs ?? 20_000
  }

  async list(): Promise<TunnelView[]> {
    return (await this.options.tunnels.list()).map((stored) => this.view(stored))
  }

  /** Running tunnels, without reading the vault (the tray shows them while locked). */
  runningViews(): TunnelView[] {
    return [...this.active.values()].map((tunnel) => this.view(tunnel.stored))
  }

  isRunning(id: string): boolean {
    return this.active.has(id)
  }

  /** Starts a saved tunnel. Resolves with its state (status error and a code when it failed). */
  async start(owner: EventSink, id: string): Promise<TunnelView> {
    const running = this.active.get(id)
    if (running !== undefined) return this.view(running.stored)
    const stored = await this.options.tunnels.get(id)
    this.failures.delete(id)
    const tunnel: Active = {
      stored,
      owner,
      status: 'starting',
      error: undefined,
      server: undefined,
      pairs: new Set(),
      host: undefined,
      remotePort: undefined,
      retryTimer: undefined,
      attempt: 0,
      stopped: false,
    }
    this.active.set(id, tunnel)
    this.send(tunnel)
    try {
      // A local port first: "port in use" shows before any connecting.
      if (stored.record.type !== 'remote') await this.listen(tunnel)
      await this.attach(tunnel)
    } catch (error) {
      this.fail(tunnel, error instanceof AppError ? error.code : 'SSH_FAILED')
    }
    return this.view(stored)
  }

  stop(id: string): void {
    const tunnel = this.active.get(id)
    this.failures.delete(id)
    if (tunnel === undefined) return
    this.teardown(tunnel)
    tunnel.status = 'off'
    this.send(tunnel)
  }

  /** Starts every tunnel marked "start with Kelidar". */
  async autoStart(owner: EventSink): Promise<void> {
    const stored = await this.options.tunnels.list()
    await Promise.allSettled(
      stored
        .filter((item) => item.record.autoStart === true && !this.active.has(item.record.id))
        .map((item) => this.start(owner, item.record.id)),
    )
  }

  /** The window that started tunnels is gone: they stop (their connection ends with it). */
  ownerGone(owner: EventSink): void {
    for (const tunnel of [...this.active.values()]) {
      if (tunnel.owner.id === owner.id) this.stop(tunnel.stored.record.id)
    }
  }

  stopAll(): void {
    for (const id of [...this.active.keys()]) this.stop(id)
  }

  /** The state of a saved tunnel, running or not. */
  view(stored: StoredTunnel): TunnelView {
    const { record } = stored
    const tunnel = this.active.get(record.id)
    const error = tunnel?.error ?? this.failures.get(record.id)
    return {
      id: record.id,
      name: record.name,
      hostId: record.hostId,
      hostName: stored.hostName,
      type: record.type,
      bindHost: record.bindHost,
      bindPort: record.bindPort,
      ...(record.targetHost === undefined ? {} : { targetHost: record.targetHost }),
      ...(record.targetPort === undefined ? {} : { targetPort: record.targetPort }),
      ...(record.preset === undefined ? {} : { preset: record.preset }),
      autoStart: record.autoStart === true,
      status: tunnel?.status ?? (this.failures.has(record.id) ? 'error' : 'off'),
      ...(error === undefined ? {} : { error }),
      connections: tunnel?.pairs.size ?? 0,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  // --- The local side ------------------------------------------------------

  private listen(tunnel: Active): Promise<void> {
    const { record } = tunnel.stored
    const server = net.createServer((socket) => {
      this.accept(tunnel, socket)
    })
    tunnel.server = server
    return new Promise<void>((resolve, reject) => {
      server.once('error', (error) => {
        reject(new AppError(listenError(error)))
      })
      server.listen(record.bindPort, record.bindHost, () => {
        server.on('error', () => undefined)
        resolve()
      })
    })
  }

  /** A program connected to a local or dynamic tunnel. */
  private accept(tunnel: Active, socket: net.Socket): void {
    socket.on('error', () => undefined)
    if (tunnel.stopped) {
      socket.destroy()
      return
    }
    const { record } = tunnel.stored
    if (record.type === 'dynamic') {
      void socks5Handshake(socket, (host, port) => this.forward(tunnel, socket, host, port)).then(
        (channel) => {
          if (channel !== null) this.pipe(tunnel, socket, channel)
        },
      )
      return
    }
    socket.pause()
    this.forward(tunnel, socket, record.targetHost ?? LOOPBACK, record.targetPort ?? 0).then(
      (channel) => {
        this.pipe(tunnel, socket, channel)
      },
      () => {
        socket.destroy()
      },
    )
  }

  /** A channel from the server to host:port, once the connection is up. */
  private async forward(
    tunnel: Active,
    socket: net.Socket,
    host: string,
    port: number,
  ): Promise<Duplex> {
    const connection = tunnel.host?.lease.connection
    if (connection === undefined) throw new SocksError(SOCKS_REPLY.failure)
    let client: Client
    try {
      client = await whenReady(connection, {
        signal: AbortSignal.timeout(this.clientWaitMs),
        closedCode: 'SSH_CONNECTION_LOST',
      })
    } catch {
      throw new SocksError(SOCKS_REPLY.failure)
    }
    return new Promise<Duplex>((resolve, reject) => {
      try {
        client.forwardOut(
          socket.remoteAddress ?? LOOPBACK,
          socket.remotePort ?? 0,
          host,
          port,
          (error, channel) => {
            if (error instanceof Error) {
              const code = forwardError(error)
              this.noteError(tunnel, code)
              reject(new SocksError(socksReplyFor(code)))
            } else resolve(channel)
          },
        )
      } catch {
        reject(new SocksError(SOCKS_REPLY.failure))
      }
    })
  }

  private pipe(tunnel: Active, socket: Duplex, channel: Duplex): void {
    if (tunnel.stopped) {
      socket.destroy()
      channel.destroy()
      return
    }
    const pair = { socket, channel }
    tunnel.pairs.add(pair)
    let closed = false
    const close = (): void => {
      if (closed) return
      closed = true
      socket.destroy()
      channel.destroy()
      if (tunnel.pairs.delete(pair)) this.send(tunnel)
    }
    for (const end of [socket, channel]) {
      end.on('error', close)
      end.on('close', close)
    }
    socket.pipe(channel).pipe(socket)
    socket.resume()
    // A working connection clears an old "last connection failed".
    if (tunnel.error !== undefined && tunnel.status === 'on') tunnel.error = undefined
    this.send(tunnel)
  }

  // --- The connection -------------------------------------------------------

  private async attach(tunnel: Active): Promise<void> {
    const hostId = tunnel.stored.record.hostId
    let host = this.hosts.get(hostId)
    if (host !== undefined && host.lease.connection.state() === 'closed') {
      this.dropHost(host)
      host = undefined
    }
    if (host === undefined) {
      const lease = await this.options.lease(tunnel.owner, hostId)
      if (tunnel.stopped) {
        lease.release()
        return
      }
      const created: HostLink = {
        hostId,
        owner: tunnel.owner,
        lease,
        users: new Set(),
        hooked: new WeakSet(),
        unwatch: () => undefined,
      }
      created.unwatch = lease.connection.watch((state) => {
        for (const user of [...created.users]) this.onConnection(user, state)
      })
      this.hosts.set(hostId, created)
      host = created
    }
    tunnel.host = host
    host.users.add(tunnel)
    this.onConnection(tunnel, host.lease.connection.state())
  }

  private onConnection(tunnel: Active, state: ConnectionState): void {
    if (tunnel.stopped) return
    const connection = tunnel.host?.lease.connection
    if (state === 'ready') {
      tunnel.attempt = 0
      if (tunnel.stored.record.type === 'remote') this.bindRemote(tunnel)
      else this.setStatus(tunnel, 'on')
    } else if (state === 'reconnecting') {
      tunnel.remotePort = undefined
      this.setStatus(tunnel, 'reconnecting')
    } else if (state === 'connecting') {
      this.setStatus(tunnel, tunnel.attempt > 0 ? 'reconnecting' : 'starting')
    } else {
      const code = connection?.error() ?? 'SSH_CONNECTION_LOST'
      if (RETRYABLE.has(code)) this.retry(tunnel, code)
      else this.fail(tunnel, code)
    }
  }

  /** The connection could not be made (network away): try again later; the local port stays. */
  private retry(tunnel: Active, code: ErrorCode): void {
    this.leaveHost(tunnel)
    tunnel.remotePort = undefined
    tunnel.error = code
    this.setStatus(tunnel, 'reconnecting')
    const delay = this.retryDelays[Math.min(tunnel.attempt, this.retryDelays.length - 1)] ?? 30_000
    tunnel.attempt += 1
    clearTimeout(tunnel.retryTimer)
    tunnel.retryTimer = setTimeout(() => {
      if (tunnel.stopped) return
      this.attach(tunnel).catch((error: unknown) => {
        const failed = error instanceof AppError ? error.code : 'SSH_FAILED'
        if (RETRYABLE.has(failed)) this.retry(tunnel, failed)
        else this.fail(tunnel, failed)
      })
    }, delay)
  }

  /** Asks the server to listen; its connections come back as "tcp connection". */
  private bindRemote(tunnel: Active): void {
    const client = tunnel.host?.lease.connection.client()
    const host = tunnel.host
    if (client === undefined || host === undefined) return
    const { record } = tunnel.stored
    if (!host.hooked.has(client)) {
      host.hooked.add(client)
      client.on('tcp connection', (info, accept, reject) => {
        this.incoming(host, info, accept, reject)
      })
    }
    try {
      client.forwardIn(record.bindHost, record.bindPort, (error, port) => {
        if (tunnel.stopped || tunnel.host?.lease.connection.client() !== client) return
        if (error instanceof Error) {
          this.fail(
            tunnel,
            isLoopback(record.bindHost) ? 'TUNNEL_REMOTE_PORT_FAILED' : 'TUNNEL_GATEWAY_PORTS',
          )
          return
        }
        tunnel.remotePort = port === 0 ? record.bindPort : port
        this.setStatus(tunnel, 'on')
      })
    } catch {
      // The connection went away meanwhile; it reconnects and binds again.
    }
  }

  private incoming(
    host: HostLink,
    info: TcpConnectionDetails,
    accept: () => Duplex,
    reject: () => void,
  ): void {
    const tunnel = [...host.users].find(
      (user) =>
        user.stored.record.type === 'remote' &&
        user.remotePort !== undefined &&
        (user.remotePort === info.destPort || user.stored.record.bindPort === info.destPort),
    )
    const record = tunnel?.stored.record
    if (tunnel === undefined || record === undefined || tunnel.stopped) {
      reject()
      return
    }
    const socket = net.connect(record.targetPort ?? 0, record.targetHost ?? LOOPBACK)
    let connected = false
    socket.on('error', () => undefined)
    socket.once('connect', () => {
      connected = true
      this.pipe(tunnel, socket, accept())
    })
    socket.once('error', (error) => {
      if (connected) return
      reject()
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      this.noteError(
        tunnel,
        code === 'ECONNREFUSED' ? 'TUNNEL_TARGET_REFUSED' : 'TUNNEL_TARGET_UNREACHABLE',
      )
    })
  }

  // --- State ----------------------------------------------------------------

  private setStatus(tunnel: Active, status: TunnelStatus): void {
    if (tunnel.stopped) return
    if (status === 'on' && tunnel.status !== 'on') tunnel.error = undefined
    tunnel.status = status
    this.send(tunnel)
  }

  /** A connection through a working tunnel failed: shown, the tunnel stays on. */
  private noteError(tunnel: Active, code: ErrorCode): void {
    tunnel.error = code
    this.send(tunnel)
  }

  /** The tunnel can't run: it stops and shows why. */
  private fail(tunnel: Active, code: ErrorCode): void {
    if (tunnel.stopped) return
    this.teardown(tunnel)
    this.failures.set(tunnel.stored.record.id, code)
    tunnel.status = 'error'
    tunnel.error = code
    this.options.emit(this.view(tunnel.stored))
  }

  private teardown(tunnel: Active): void {
    tunnel.stopped = true
    clearTimeout(tunnel.retryTimer)
    this.active.delete(tunnel.stored.record.id)
    tunnel.server?.close()
    tunnel.server = undefined
    for (const pair of tunnel.pairs) {
      pair.socket.destroy()
      pair.channel.destroy()
    }
    tunnel.pairs.clear()
    const client = tunnel.host?.lease.connection.client()
    const { record } = tunnel.stored
    if (record.type === 'remote' && tunnel.remotePort !== undefined && client !== undefined) {
      try {
        client.unforwardIn(record.bindHost, tunnel.remotePort, () => undefined)
      } catch {
        // Already disconnected.
      }
    }
    tunnel.remotePort = undefined
    this.leaveHost(tunnel)
  }

  private leaveHost(tunnel: Active): void {
    const host = tunnel.host
    tunnel.host = undefined
    if (host === undefined) return
    host.users.delete(tunnel)
    if (host.users.size === 0) this.dropHost(host)
  }

  private dropHost(host: HostLink): void {
    if (this.hosts.get(host.hostId) === host) this.hosts.delete(host.hostId)
    host.unwatch()
    host.lease.release()
  }

  private send(tunnel: Active): void {
    if (this.active.get(tunnel.stored.record.id) !== tunnel && tunnel.status !== 'off') return
    this.options.emit(this.view(tunnel.stored))
  }
}
