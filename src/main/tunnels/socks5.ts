import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'

/** SOCKS5 reply codes (RFC 1928). */
export const SOCKS_REPLY = {
  succeeded: 0,
  failure: 1,
  notAllowed: 2,
  hostUnreachable: 4,
  refused: 5,
  commandNotSupported: 7,
  addressNotSupported: 8,
} as const

export type SocksReply = (typeof SOCKS_REPLY)[keyof typeof SOCKS_REPLY]

/** Opens the onward connection; rejects with the reply code to send. */
export type SocksConnect = (host: string, port: number) => Promise<Duplex>

export class SocksError extends Error {
  constructor(readonly reply: SocksReply) {
    super(`socks reply ${String(reply)}`)
  }
}

/** A handshake that has not finished in this time is dropped. */
const HANDSHAKE_TIMEOUT_MS = 15_000

function reply(code: SocksReply): Buffer {
  // VER, REP, RSV, ATYP=IPv4, BND.ADDR 0.0.0.0, BND.PORT 0
  return Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0])
}

/** Reads exactly `length` bytes from a paused socket. */
function readBytes(socket: Socket, state: { buffer: Buffer }, length: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const check = (): boolean => {
      if (state.buffer.length < length) return false
      const out = state.buffer.subarray(0, length)
      state.buffer = state.buffer.subarray(length)
      cleanup()
      resolve(out)
      return true
    }
    const onData = (chunk: Buffer): void => {
      state.buffer = Buffer.concat([state.buffer, chunk])
      check()
    }
    const onEnd = (): void => {
      cleanup()
      reject(new Error('closed during handshake'))
    }
    const cleanup = (): void => {
      // Paused between reads, so nothing arrives with no one listening.
      socket.pause()
      socket.off('data', onData)
      socket.off('end', onEnd)
      socket.off('close', onEnd)
      socket.off('error', onEnd)
    }
    if (check()) return
    socket.on('data', onData)
    socket.once('end', onEnd)
    socket.once('close', onEnd)
    socket.once('error', onEnd)
    socket.resume()
  })
}

/**
 * Serves one SOCKS5 client: no authentication (the listener is on this
 * computer), CONNECT only, IPv4, IPv6 and host names. Resolves with the
 * onward stream once the client was told "succeeded" (the caller pipes the
 * two), or null after a refusal (the socket is closed then).
 */
export async function socks5Handshake(
  socket: Socket,
  connect: SocksConnect,
): Promise<Duplex | null> {
  const state = { buffer: Buffer.alloc(0) }
  const timer = setTimeout(() => {
    socket.destroy()
  }, HANDSHAKE_TIMEOUT_MS)
  try {
    const [version, methods] = await readBytes(socket, state, 2)
    if (version !== 5 || methods === undefined) {
      socket.destroy()
      return null
    }
    const offered = await readBytes(socket, state, methods)
    if (!offered.includes(0)) {
      socket.end(Buffer.from([5, 0xff]))
      return null
    }
    socket.write(Buffer.from([5, 0]))

    const [, command, , addressType] = await readBytes(socket, state, 4)
    let host: string
    if (addressType === 1) {
      host = [...(await readBytes(socket, state, 4))].join('.')
    } else if (addressType === 3) {
      const [length] = await readBytes(socket, state, 1)
      host = (await readBytes(socket, state, length ?? 0)).toString('utf8')
    } else if (addressType === 4) {
      const raw = await readBytes(socket, state, 16)
      const groups: string[] = []
      for (let i = 0; i < 16; i += 2) groups.push(raw.readUInt16BE(i).toString(16))
      host = groups.join(':')
    } else {
      socket.end(reply(SOCKS_REPLY.addressNotSupported))
      return null
    }
    const port = (await readBytes(socket, state, 2)).readUInt16BE(0)
    if (command !== 1) {
      socket.end(reply(SOCKS_REPLY.commandNotSupported))
      return null
    }
    if (host === '' || port === 0) {
      socket.end(reply(SOCKS_REPLY.addressNotSupported))
      return null
    }
    let onward: Duplex
    try {
      onward = await connect(host, port)
    } catch (error) {
      socket.end(reply(error instanceof SocksError ? error.reply : SOCKS_REPLY.failure))
      return null
    }
    socket.write(reply(SOCKS_REPLY.succeeded))
    // Bytes the client sent early belong to the onward stream.
    if (state.buffer.length > 0) onward.write(state.buffer)
    return onward
  } catch {
    socket.destroy()
    return null
  } finally {
    clearTimeout(timer)
  }
}
