import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostView } from '../../src/shared/hosts'
import type { TunnelSaveRequest, TunnelStatus, TunnelView } from '../../src/shared/tunnels'
import { createHarness, waitFor, type Harness } from './helpers/harness'
import { startDropProxy, startTestServer, type TestServer } from './helpers/ssh-server'

const PASSWORD = 'pw-Tunnel-8812-secret'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

/** A TCP server that sends back what it gets, prefixed with its name. */
async function echoServer(name = 'echo'): Promise<number> {
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined)
    socket.on('data', (chunk) => {
      socket.write(`${name}:${chunk.toString('utf8')}`)
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      }),
  )
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}

async function freePort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve()
    })
  })
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}

/** Connects, sends `text`, resolves with the first answer. */
function roundTrip(port: number, text: string, prelude?: Buffer): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1')
    socket.on('error', reject)
    let socksStage = prelude === undefined ? 2 : 0
    let buffer = Buffer.alloc(0)
    socket.on('connect', () => {
      if (prelude === undefined) socket.write(text)
      else socket.write(Buffer.from([5, 1, 0]))
    })
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (socksStage === 0 && buffer.length >= 2) {
        buffer = buffer.subarray(2)
        socksStage = 1
        socket.write(prelude ?? Buffer.alloc(0))
      }
      if (socksStage === 1 && buffer.length >= 10) {
        if (buffer[1] !== 0) {
          socket.destroy()
          reject(new Error(`socks reply ${String(buffer[1])}`))
          return
        }
        buffer = buffer.subarray(10)
        socksStage = 2
        socket.write(text)
      }
      if (socksStage === 2 && buffer.length > 0) {
        socket.destroy()
        resolve(buffer.toString('utf8'))
      }
    })
    socket.on('close', () => {
      reject(new Error('closed'))
    })
  })
}

/** SOCKS5 CONNECT to an IPv4 address. */
function socksConnect(port: number, command = 1): Buffer {
  const request = Buffer.from([5, command, 0, 1, 127, 0, 0, 1, 0, 0])
  request.writeUInt16BE(port, 8)
  return request
}

function trustAll(h: Harness): void {
  const answered = new Set<string>()
  const timer = setInterval(() => {
    for (const prompt of h.sink.prompts()) {
      if (prompt.kind !== 'hostKey' || answered.has(prompt.promptId)) continue
      answered.add(prompt.promptId)
      void h.call('prompt:answer', {
        promptId: prompt.promptId,
        answer: { kind: 'hostKey', trust: true },
      })
    }
  }, 5)
  cleanups.push(() => {
    clearInterval(timer)
    return Promise.resolve()
  })
}

async function setup(
  options: {
    server?: Parameters<typeof startTestServer>[0]
    port?: (srv: TestServer) => Promise<number> | number
    harness?: Parameters<typeof createHarness>[0]
  } = {},
) {
  const h = await createHarness(options.harness)
  cleanups.push(h.close)
  const srv = await startTestServer({ password: PASSWORD, ...options.server })
  cleanups.push(srv.close)
  trustAll(h)
  const host = await h.call<HostView>('hosts:save', {
    name: 'gateway',
    address: '127.0.0.1',
    port: options.port === undefined ? srv.port : await options.port(srv),
    username: 'tester',
    auth: { type: 'password', password: PASSWORD },
  })
  const save = (fields: Partial<TunnelSaveRequest> & Pick<TunnelSaveRequest, 'type'>) =>
    h.call<TunnelView>('tunnels:save', {
      name: 'tunnel',
      hostId: host.id,
      bindHost: '127.0.0.1',
      ...fields,
    })
  return { h, srv, host, save }
}

function states(h: Harness, id: string): TunnelView[] {
  return h.sink.events.flatMap((e) =>
    e.event === 'tunnel:state' && e.payload.id === id ? [e.payload] : [],
  )
}

function reaches(h: Harness, id: string, status: TunnelStatus, after = 0) {
  return waitFor(
    () =>
      states(h, id)
        .slice(after)
        .find((view) => view.status === status),
    {
      label: `tunnel ${status}`,
    },
  )
}

describe('tunnels', () => {
  it('forwards a local port to a target the server can reach, then stops', async () => {
    const target = await echoServer()
    const { h, save } = await setup()
    const bindPort = await freePort()
    const tunnel = await save({
      type: 'local',
      bindPort,
      targetHost: '127.0.0.1',
      targetPort: target,
    })
    expect(tunnel).toMatchObject({ status: 'off', hostName: 'gateway', autoStart: false })

    await h.call('tunnels:start', { id: tunnel.id })
    await reaches(h, tunnel.id, 'on')
    expect(await roundTrip(bindPort, 'hello')).toBe('echo:hello')
    expect((await h.call<TunnelView[]>('tunnels:list'))[0]).toMatchObject({ status: 'on' })

    const stopped = await h.call<TunnelView>('tunnels:stop', { id: tunnel.id })
    expect(stopped.status).toBe('off')
    await expect(roundTrip(bindPort, 'again')).rejects.toThrow()
  })

  it('says when the local port is taken, without connecting', async () => {
    const { h, srv, save } = await setup()
    const blocker = net.createServer()
    await new Promise<void>((resolve) => {
      blocker.listen(0, '127.0.0.1', resolve)
    })
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          blocker.close(() => {
            resolve()
          })
        }),
    )
    const address = blocker.address()
    const taken = address !== null && typeof address !== 'string' ? address.port : 0
    const tunnel = await save({
      type: 'local',
      bindPort: taken,
      targetHost: 'db',
      targetPort: 5432,
    })
    expect(await h.call<TunnelView>('tunnels:start', { id: tunnel.id })).toMatchObject({
      status: 'error',
      error: 'TUNNEL_PORT_IN_USE',
    })
    expect(srv.connections).toHaveLength(0)
  })

  it('runs a SOCKS5 proxy whose connections go out through the server', async () => {
    const target = await echoServer('web')
    const { h, srv, save } = await setup()
    const bindPort = await freePort()
    const tunnel = await save({ type: 'dynamic', bindPort })
    await h.call('tunnels:start', { id: tunnel.id })
    await reaches(h, tunnel.id, 'on')
    expect(await roundTrip(bindPort, 'GET /', socksConnect(target))).toBe('web:GET /')
    expect(srv.forwards.at(-1)).toEqual({ host: '127.0.0.1', port: target })
    // Only CONNECT is offered.
    await expect(roundTrip(bindPort, 'x', socksConnect(target, 2))).rejects.toThrow('socks reply 7')
  })

  it('opens a port on the server that reaches this computer', async () => {
    const target = await echoServer('pc')
    const { h, srv, save } = await setup()
    const tunnel = await save({
      type: 'remote',
      bindPort: await freePort(),
      targetHost: '127.0.0.1',
      targetPort: target,
    })
    await h.call('tunnels:start', { id: tunnel.id })
    await reaches(h, tunnel.id, 'on')
    const listening = srv.remoteForwards.at(-1)
    expect(listening?.bindAddr).toBe('127.0.0.1')
    expect(await roundTrip(listening?.port ?? 0, 'ping')).toBe('pc:ping')
  })

  it('explains GatewayPorts when the server refuses a public remote port', async () => {
    const { h, save } = await setup()
    const tunnel = await save({
      type: 'remote',
      bindHost: '0.0.0.0',
      bindPort: await freePort(),
      targetHost: '127.0.0.1',
      targetPort: 80,
    })
    await h.call('tunnels:start', { id: tunnel.id })
    expect(await reaches(h, tunnel.id, 'error')).toMatchObject({ error: 'TUNNEL_GATEWAY_PORTS' })
  })

  it('stays on but shows why a connection through it failed', async () => {
    const { h, save } = await setup()
    const bindPort = await freePort()
    const closed = await freePort()
    const tunnel = await save({
      type: 'local',
      bindPort,
      targetHost: '127.0.0.1',
      targetPort: closed,
    })
    await h.call('tunnels:start', { id: tunnel.id })
    await reaches(h, tunnel.id, 'on')
    await expect(roundTrip(bindPort, 'x')).rejects.toThrow()
    await waitFor(() => states(h, tunnel.id).find((v) => v.error === 'TUNNEL_TARGET_REFUSED'), {
      label: 'refused',
    })
    expect(states(h, tunnel.id).at(-1)?.status).toBe('on')
  })

  it('comes back after the network drops, local and remote alike', async () => {
    const target = await echoServer()
    const relay = { value: undefined as Awaited<ReturnType<typeof startDropProxy>> | undefined }
    const { h, srv, save } = await setup({
      harness: {
        timing: {
          keepaliveIntervalMs: 100,
          keepaliveCountMax: 2,
          readyTimeoutMs: 1000,
          reconnectDelaysMs: [50, 100],
        },
      },
      port: async (server) => {
        relay.value = await startDropProxy(server.port)
        cleanups.push(relay.value.close)
        return relay.value.port
      },
    })
    const bindPort = await freePort()
    const local = await save({
      type: 'local',
      bindPort,
      targetHost: '127.0.0.1',
      targetPort: target,
    })
    const remote = await save({
      type: 'remote',
      bindPort: await freePort(),
      targetHost: '127.0.0.1',
      targetPort: target,
    })
    await h.call('tunnels:start', { id: local.id })
    await h.call('tunnels:start', { id: remote.id })
    await reaches(h, local.id, 'on')
    await reaches(h, remote.id, 'on')
    // Both share one connection to the host.
    expect(relay.value?.connections()).toBe(1)

    const before = states(h, local.id).length
    const beforeRemote = states(h, remote.id).length
    relay.value?.drop()
    await reaches(h, local.id, 'reconnecting', before)
    relay.value?.restore()
    await reaches(h, local.id, 'on', before)
    await reaches(h, remote.id, 'on', beforeRemote)
    expect(await roundTrip(bindPort, 'back')).toBe('echo:back')
    expect(await roundTrip(srv.remoteForwards.at(-1)?.port ?? 0, 'remote')).toBe('echo:remote')
  })

  it('starts the tunnels marked to start with the app', async () => {
    const target = await echoServer()
    const { h, save } = await setup()
    const bindPort = await freePort()
    const auto = await save({
      type: 'local',
      bindPort,
      targetHost: '127.0.0.1',
      targetPort: target,
      autoStart: true,
    })
    const manual = await save({ type: 'dynamic', bindPort: await freePort() })
    await h.tunnels.autoStart(h.sink)
    await reaches(h, auto.id, 'on')
    expect(h.tunnels.isRunning(manual.id)).toBe(false)
    await h.call('tunnels:delete', { id: auto.id })
    expect(h.tunnels.isRunning(auto.id)).toBe(false)
    expect((await h.call<TunnelView[]>('tunnels:list')).map((t) => t.id)).toEqual([manual.id])
  })

  it('refuses a dynamic tunnel with a target, and a local one without', async () => {
    const { h, host } = await setup()
    const base = { name: 't', hostId: host.id, bindHost: '127.0.0.1', bindPort: 1080 }
    expect(
      await h.invoke('tunnels:save', { ...base, type: 'dynamic', targetHost: 'x', targetPort: 1 }),
    ).toEqual({ ok: false, error: { code: 'IPC_INVALID_PAYLOAD' } })
    expect(await h.invoke('tunnels:save', { ...base, type: 'local' })).toEqual({
      ok: false,
      error: { code: 'IPC_INVALID_PAYLOAD' },
    })
    expect(
      await h.invoke('tunnels:save', { ...base, type: 'local', targetHost: 'a b', targetPort: 1 }),
    ).toEqual({ ok: false, error: { code: 'IPC_INVALID_PAYLOAD' } })
  })
})
