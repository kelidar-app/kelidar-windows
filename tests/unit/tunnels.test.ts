import net from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { forwardError, listenError } from '../../src/main/tunnels/tunnel-manager'
import { socks5Handshake, SOCKS_REPLY, SocksError } from '../../src/main/tunnels/socks5'
import { ipcContract } from '../../src/shared/ipc'
import { isLoopback } from '../../src/shared/tunnels'

const ID = '7f1c2c6e-2a55-4c3b-9b1e-0d3f6a4b8c21'
const servers: net.Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

const withCode = (code: string) => Object.assign(new Error('x'), { code })
const withReason = (reason: number) => Object.assign(new Error('x'), { reason })

describe('tunnel errors', () => {
  it('names local port problems', () => {
    expect(listenError(withCode('EADDRINUSE'))).toBe('TUNNEL_PORT_IN_USE')
    expect(listenError(withCode('EACCES'))).toBe('TUNNEL_PORT_FORBIDDEN')
    expect(listenError(withCode('EADDRNOTAVAIL'))).toBe('TUNNEL_BIND_ADDRESS_INVALID')
  })

  it('reads the server reason for a refused channel', () => {
    expect(forwardError(withReason(1))).toBe('TUNNEL_FORWARD_REFUSED')
    expect(forwardError(withReason(2))).toBe('TUNNEL_TARGET_REFUSED')
    expect(forwardError(withReason(4))).toBe('TUNNEL_TARGET_UNREACHABLE')
    expect(forwardError(new Error('?'))).toBe('TUNNEL_TARGET_UNREACHABLE')
  })

  it('knows loopback addresses', () => {
    expect(isLoopback('127.0.0.1')).toBe(true)
    expect(isLoopback('localhost')).toBe(true)
    expect(isLoopback('::1')).toBe(true)
    expect(isLoopback('0.0.0.0')).toBe(false)
    expect(isLoopback('192.168.1.5')).toBe(false)
  })
})

/** A SOCKS server on a free port; `connect` decides what each request gets. */
async function socksServer(connect: (host: string, port: number) => Promise<PassThrough>) {
  const seen: { host: string; port: number }[] = []
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined)
    void socks5Handshake(socket, (host, port) => {
      seen.push({ host, port })
      return connect(host, port)
    }).then((onward) => {
      if (onward === null) return
      // Echo through the onward stream.
      onward.on('data', (chunk: Buffer) => {
        socket.write(`<${chunk.toString()}>`)
      })
      socket.pipe(onward)
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { port: address.port, seen }
}

/** Sends the bytes in steps, collects everything the server answers. */
function talk(port: number, steps: Buffer[]): Promise<Buffer> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    const got: Buffer[] = []
    socket.on('data', (chunk) => {
      got.push(chunk)
    })
    socket.on('error', () => undefined)
    socket.on('connect', () => {
      for (const [index, step] of steps.entries()) {
        setTimeout(() => {
          socket.write(step)
        }, index * 20)
      }
      setTimeout(
        () => {
          socket.destroy()
          resolve(Buffer.concat(got))
        },
        steps.length * 20 + 100,
      )
    })
  })
}

describe('SOCKS5 handshake', () => {
  it('connects to a host name, even when the bytes come split up', async () => {
    const { port, seen } = await socksServer(() => Promise.resolve(new PassThrough()))
    const name = Buffer.from('db.internal')
    const request = Buffer.concat([
      Buffer.from([5, 1, 0, 3, name.length]),
      name,
      Buffer.from([0x15, 0x38]),
    ])
    const answer = await talk(port, [
      Buffer.from([5]),
      Buffer.from([1, 0]),
      request.subarray(0, 3),
      request.subarray(3),
      Buffer.from('hi'),
    ])
    expect([...answer.subarray(0, 2)]).toEqual([5, 0])
    expect(answer[3]).toBe(0)
    expect(seen).toEqual([{ host: 'db.internal', port: 5432 }])
    expect(answer.subarray(12).toString()).toBe('<hi>')
  })

  it('reads IPv6 targets', async () => {
    const { port, seen } = await socksServer(() => Promise.resolve(new PassThrough()))
    const address = Buffer.alloc(16)
    address[15] = 1
    await talk(port, [
      Buffer.from([5, 1, 0]),
      Buffer.concat([Buffer.from([5, 1, 0, 4]), address, Buffer.from([0, 80])]),
    ])
    expect(seen).toEqual([{ host: '0:0:0:0:0:0:0:1', port: 80 }])
  })

  it('refuses clients that only offer a password, and passes on why a connect failed', async () => {
    const { port } = await socksServer(() => Promise.reject(new SocksError(SOCKS_REPLY.notAllowed)))
    expect([...(await talk(port, [Buffer.from([5, 1, 2])]))]).toEqual([5, 0xff])
    const answer = await talk(port, [
      Buffer.from([5, 1, 0]),
      Buffer.from([5, 1, 0, 1, 10, 0, 0, 1, 0, 22]),
    ])
    expect(answer[3]).toBe(SOCKS_REPLY.notAllowed)
  })
})

describe('tunnel IPC schemas', () => {
  it('takes a plain host name or address and a real port', () => {
    const schema = ipcContract['tunnels:save'].request
    const base = { name: 'db', hostId: ID, type: 'local', bindHost: '127.0.0.1', bindPort: 5432 }
    const ok = (fields: object) => schema.safeParse({ ...base, ...fields }).success
    expect(ok({ targetHost: 'localhost', targetPort: 5432 })).toBe(true)
    expect(ok({ targetHost: '::1', targetPort: 5432 })).toBe(true)
    expect(ok({ targetHost: 'http://x/', targetPort: 5432 })).toBe(false)
    expect(ok({ targetHost: 'db', targetPort: 0 })).toBe(false)
    expect(ok({ bindPort: 70_000, targetHost: 'db', targetPort: 1 })).toBe(false)
  })
})
