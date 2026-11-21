import { open as openLocal, type FileHandle } from 'node:fs/promises'
import type { SFTPWrapper, Stats } from 'ssh2'
import { AppError } from '../ipc/app-error'
import { sftpCall } from './channel'
import { mapLocalReadError } from './errors'
import { Pacer } from './pacer'

export const CHUNK_BYTES = 32 * 1024

export interface CopyOptions {
  signal: AbortSignal
  /** Bytes copied so far, and the size when known. */
  onProgress: (bytes: number, size: number | null) => void
  pacer?: Pacer
  chunkBytes?: number
}

/** The two ends of one copy. A read returns fewer bytes at the end, nothing past it. */
interface Ends {
  read: (position: number, length: number) => Promise<Buffer>
  write: (data: Buffer, position: number) => Promise<void>
  /** The end that talks to the server; its round trips steer the pacer. */
  remote: 'read' | 'write'
}

/**
 * Copies from position 0 to the end of the source with several requests in
 * flight (as many as the pacer allows). Resolves with the bytes copied.
 * Rejects with OPERATION_CANCELLED at once on abort; requests still in
 * flight are then ignored.
 */
function pump(ends: Ends, size: number | null, options: CopyOptions): Promise<number> {
  const pacer = options.pacer ?? new Pacer()
  const chunk = options.chunkBytes ?? CHUNK_BYTES
  const signal = options.signal
  return new Promise<number>((resolve, reject) => {
    let next = 0
    let end = Infinity
    let inFlight = 0
    let copied = 0
    let failure: unknown
    let settled = false
    // A function, so a check after an await reads the current value.
    const isSettled = (): boolean => settled
    /** Parts of short reads still to fetch. */
    const rest: [number, number][] = []

    const settle = (error: unknown): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      if (error === undefined) resolve(copied)
      else reject(error instanceof AppError ? error : new AppError('SFTP_FAILED', { cause: error }))
    }
    const onAbort = (): void => {
      settle(new AppError('OPERATION_CANCELLED'))
    }

    const run = (position: number, length: number): void => {
      inFlight++
      void (async () => {
        try {
          const readStart = performance.now()
          const data = await ends.read(position, length)
          if (ends.remote === 'read') pacer.sample(performance.now() - readStart)
          if (data.length === 0) {
            end = Math.min(end, position)
            return
          }
          if (data.length < length) rest.push([position + data.length, length - data.length])
          if (isSettled()) return
          const writeStart = performance.now()
          await ends.write(data, position)
          if (ends.remote === 'write') pacer.sample(performance.now() - writeStart)
          copied += data.length
          if (!isSettled()) options.onProgress(copied, size)
        } catch (error) {
          failure ??= error
        } finally {
          inFlight--
          launch()
        }
      })()
    }

    const launch = (): void => {
      if (settled) return
      if (failure !== undefined) {
        if (inFlight === 0) settle(failure)
        return
      }
      while (inFlight < pacer.limit) {
        const part = rest.shift()
        if (part !== undefined) {
          run(part[0], part[1])
          continue
        }
        if (next >= end) break
        // Past the known size, look for the end one request at a time.
        const pastSize = size === null || next >= size
        if (pastSize && inFlight > 0) break
        const length = pastSize ? chunk : Math.min(chunk, size - next)
        run(next, length)
        next += length
      }
      if (inFlight === 0 && rest.length === 0 && next >= end) settle(undefined)
    }

    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    launch()
  })
}

async function writeAll(file: FileHandle, data: Buffer, position: number): Promise<void> {
  let offset = 0
  while (offset < data.length) {
    const { bytesWritten } = await file.write(data, offset, data.length - offset, position + offset)
    if (bytesWritten === 0) throw new AppError('LOCAL_WRITE_FAILED')
    offset += bytesWritten
  }
}

function remoteOpen(sftp: SFTPWrapper, remotePath: string, flags: 'r' | 'w'): Promise<Buffer> {
  return sftpCall<Buffer>(sftp, (done) => {
    sftp.open(remotePath, flags, done)
  })
}

/** Never fails: the handle is gone either way. */
async function remoteClose(sftp: SFTPWrapper, handle: Buffer): Promise<void> {
  await sftpCall<undefined>(sftp, (done) => {
    sftp.close(handle, (error) => {
      done(error, undefined)
    })
  }).catch(() => undefined)
}

async function remoteRead(sftp: SFTPWrapper, handle: Buffer, position: number, length: number) {
  const buffer = Buffer.allocUnsafe(length)
  const bytesRead = await sftpCall<number>(sftp, (done) => {
    sftp.read(handle, buffer, 0, length, position, (error, count) => {
      done(error, count)
    })
  })
  return buffer.subarray(0, bytesRead)
}

function remoteWrite(sftp: SFTPWrapper, handle: Buffer, data: Buffer, position: number) {
  return sftpCall<undefined>(sftp, (done) => {
    sftp.write(handle, data, 0, data.length, position, (error) => {
      done(error, undefined)
    })
  })
}

/** Downloads `remotePath` into `localPath` (created or replaced). Resolves with the size. */
export async function downloadFile(
  sftp: SFTPWrapper,
  remotePath: string,
  localPath: string,
  options: CopyOptions,
): Promise<number> {
  const handle = await remoteOpen(sftp, remotePath, 'r')
  let local: FileHandle | undefined
  try {
    const info = await sftpCall<Stats>(sftp, (done) => {
      sftp.fstat(handle, done)
    }).catch(() => undefined)
    if (info?.isDirectory() === true) throw new AppError('SFTP_IS_DIRECTORY')
    const size = info?.size ?? null
    options.onProgress(0, size)
    local = await openLocal(localPath, 'w').catch((error: unknown) => {
      throw new AppError('LOCAL_WRITE_FAILED', { cause: error })
    })
    const file = local
    return await pump(
      {
        read: (position, length) => remoteRead(sftp, handle, position, length),
        write: (data, position) =>
          writeAll(file, data, position).catch((error: unknown) => {
            throw error instanceof AppError
              ? error
              : new AppError('LOCAL_WRITE_FAILED', { cause: error })
          }),
        remote: 'read',
      },
      size,
      options,
    )
  } finally {
    await local?.close().catch(() => undefined)
    await remoteClose(sftp, handle)
  }
}

/** Uploads `localPath` to `remotePath` (created or replaced). Resolves with the size. */
export async function uploadFile(
  sftp: SFTPWrapper,
  localPath: string,
  remotePath: string,
  options: CopyOptions,
): Promise<number> {
  const local = await openLocal(localPath, 'r').catch((error: unknown) => {
    throw new AppError(mapLocalReadError(error), { cause: error })
  })
  try {
    const info = await local.stat()
    if (!info.isFile()) throw new AppError('LOCAL_NOT_A_FILE')
    options.onProgress(0, info.size)
    const handle = await remoteOpen(sftp, remotePath, 'w')
    try {
      return await pump(
        {
          read: async (position, length) => {
            const buffer = Buffer.allocUnsafe(length)
            try {
              const { bytesRead } = await local.read(buffer, 0, length, position)
              return buffer.subarray(0, bytesRead)
            } catch (error) {
              throw new AppError(mapLocalReadError(error), { cause: error })
            }
          },
          write: (data, position) => remoteWrite(sftp, handle, data, position),
          remote: 'write',
        },
        info.size,
        options,
      )
    } finally {
      await remoteClose(sftp, handle)
    }
  } finally {
    await local.close().catch(() => undefined)
  }
}
