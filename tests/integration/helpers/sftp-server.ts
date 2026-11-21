import { constants, promises as fs, type Stats as NodeStats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { Attributes, FileEntry, SFTPWrapper } from 'ssh2'

/** SFTP status codes the server answers with. */
const OK = 0
const EOF = 1
const NO_SUCH_FILE = 2
const PERMISSION_DENIED = 3
const FAILURE = 4
const OP_UNSUPPORTED = 8

/** SFTP open flags. */
const READ = 0x01
const WRITE = 0x02
const APPEND = 0x04
const CREAT = 0x08
const TRUNC = 0x10
const EXCL = 0x20

export interface SftpState {
  /** Permission bits set over SFTP (Windows has none to keep), by remote path. */
  modes: Map<string, number>
  /** The home folder; created under the root. */
  home: string
  /** Every request, like "OPEN /home/tester/a.txt". */
  requests: string[]
  /** Hold back every answer this long (a far-away server). */
  latencyMs: number
}

const posix = path.posix

/**
 * Serves SFTP from a folder on disk, mapped to "/" on the server. Enough of
 * the protocol for Kelidar: browse, read, write, rename, delete, chmod.
 */
export function serveSftp(sftp: SFTPWrapper, root: string, state: SftpState): void {
  const handles = new Map<
    number,
    { kind: 'file'; fd: FileHandle; path: string } | { kind: 'dir'; path: string; sent: boolean }
  >()
  let nextHandle = 1

  const local = (remote: string): string =>
    path.join(root, ...posix.normalize(`/${remote}`).split('/'))
  const absolute = (remote: string): string =>
    posix.normalize(remote.startsWith('/') ? remote : posix.join(state.home, remote))
  const later = (send: () => void): void => {
    if (state.latencyMs > 0) setTimeout(send, state.latencyMs)
    else send()
  }
  const fail = (reqId: number, error: unknown): void => {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    const status =
      code === 'ENOENT'
        ? NO_SUCH_FILE
        : code === 'EACCES' || code === 'EPERM'
          ? PERMISSION_DENIED
          : FAILURE
    later(() => {
      sftp.status(reqId, status)
    })
  }
  const attrsOf = (remote: string, info: NodeStats): Attributes => {
    const type = info.isDirectory() ? 0o040000 : info.isSymbolicLink() ? 0o120000 : 0o100000
    const perms = state.modes.get(remote) ?? (info.isDirectory() ? 0o755 : 0o644)
    return {
      mode: type | perms,
      uid: 1000,
      gid: 1000,
      size: info.size,
      atime: Math.floor(info.atimeMs / 1000),
      mtime: Math.floor(info.mtimeMs / 1000),
    }
  }
  const handleBuffer = (id: number): Buffer => {
    const buffer = Buffer.alloc(4)
    buffer.writeUInt32BE(id)
    return buffer
  }
  const handleOf = (buffer: Buffer) => handles.get(buffer.length === 4 ? buffer.readUInt32BE() : -1)

  const run = (reqId: number, work: () => Promise<void>): void => {
    void work().catch((error: unknown) => {
      fail(reqId, error)
    })
  }

  sftp.on('REALPATH', (reqId, remote) => {
    state.requests.push(`REALPATH ${remote}`)
    const resolved = absolute(remote === '' ? '.' : remote)
    run(reqId, async () => {
      await fs.lstat(local(resolved))
      later(() => {
        sftp.name(reqId, [{ filename: resolved, longname: resolved, attrs: {} as Attributes }])
      })
    })
  })

  for (const op of ['STAT', 'LSTAT'] as const) {
    sftp.on(op, (reqId: number, remote: string) => {
      state.requests.push(`${op} ${remote}`)
      run(reqId, async () => {
        const target = absolute(remote)
        const info = op === 'STAT' ? await fs.stat(local(target)) : await fs.lstat(local(target))
        later(() => {
          sftp.attrs(reqId, attrsOf(target, info))
        })
      })
    })
  }

  sftp.on('FSTAT', (reqId, handle) => {
    const open = handleOf(handle)
    if (open?.kind !== 'file') {
      sftp.status(reqId, FAILURE)
      return
    }
    run(reqId, async () => {
      const info = await open.fd.stat()
      later(() => {
        sftp.attrs(reqId, attrsOf(open.path, info))
      })
    })
  })

  sftp.on('OPEN', (reqId, remote, flags) => {
    state.requests.push(`OPEN ${remote}`)
    const target = absolute(remote)
    let mode = 0
    if ((flags & READ) !== 0 && (flags & WRITE) !== 0) mode |= constants.O_RDWR
    else if ((flags & WRITE) !== 0) mode |= constants.O_WRONLY
    else mode |= constants.O_RDONLY
    if ((flags & APPEND) !== 0) mode |= constants.O_APPEND
    if ((flags & CREAT) !== 0) mode |= constants.O_CREAT
    if ((flags & TRUNC) !== 0) mode |= constants.O_TRUNC
    if ((flags & EXCL) !== 0) mode |= constants.O_EXCL
    run(reqId, async () => {
      const info = await fs.stat(local(target)).catch(() => undefined)
      if (info?.isDirectory() === true && (flags & WRITE) !== 0) throw new Error('is a directory')
      const fd = await fs.open(local(target), mode)
      const id = nextHandle++
      handles.set(id, { kind: 'file', fd, path: target })
      later(() => {
        sftp.handle(reqId, handleBuffer(id))
      })
    })
  })

  sftp.on('READ', (reqId, handle, offset, length) => {
    const open = handleOf(handle)
    if (open?.kind !== 'file') {
      sftp.status(reqId, FAILURE)
      return
    }
    run(reqId, async () => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await open.fd.read(buffer, 0, length, offset)
      later(() => {
        if (bytesRead === 0) sftp.status(reqId, EOF)
        else sftp.data(reqId, buffer.subarray(0, bytesRead))
      })
    })
  })

  sftp.on('WRITE', (reqId, handle, offset, data) => {
    const open = handleOf(handle)
    if (open?.kind !== 'file') {
      sftp.status(reqId, FAILURE)
      return
    }
    run(reqId, async () => {
      await open.fd.write(data, 0, data.length, offset)
      later(() => {
        sftp.status(reqId, OK)
      })
    })
  })

  sftp.on('CLOSE', (reqId, handle) => {
    const id = handle.length === 4 ? handle.readUInt32BE() : -1
    const open = handles.get(id)
    handles.delete(id)
    run(reqId, async () => {
      if (open?.kind === 'file') await open.fd.close()
      later(() => {
        sftp.status(reqId, open === undefined ? FAILURE : OK)
      })
    })
  })

  sftp.on('OPENDIR', (reqId, remote) => {
    state.requests.push(`OPENDIR ${remote}`)
    const target = absolute(remote)
    run(reqId, async () => {
      const info = await fs.stat(local(target))
      if (!info.isDirectory()) throw new Error('not a directory')
      const id = nextHandle++
      handles.set(id, { kind: 'dir', path: target, sent: false })
      later(() => {
        sftp.handle(reqId, handleBuffer(id))
      })
    })
  })

  sftp.on('READDIR', (reqId, handle) => {
    const open = handleOf(handle)
    if (open?.kind !== 'dir') {
      sftp.status(reqId, FAILURE)
      return
    }
    if (open.sent) {
      later(() => {
        sftp.status(reqId, EOF)
      })
      return
    }
    open.sent = true
    run(reqId, async () => {
      const names = await fs.readdir(local(open.path))
      const entries: FileEntry[] = []
      for (const name of ['.', '..', ...names]) {
        const child = posix.join(open.path, name)
        const info = await fs.lstat(local(child))
        entries.push({ filename: name, longname: name, attrs: attrsOf(child, info) })
      }
      later(() => {
        sftp.name(reqId, entries)
      })
    })
  })

  const simple = (reqId: number, work: () => Promise<unknown>): void => {
    run(reqId, async () => {
      await work()
      later(() => {
        sftp.status(reqId, OK)
      })
    })
  }

  sftp.on('MKDIR', (reqId, remote) => {
    state.requests.push(`MKDIR ${remote}`)
    simple(reqId, () => fs.mkdir(local(absolute(remote))))
  })
  sftp.on('RMDIR', (reqId, remote) => {
    state.requests.push(`RMDIR ${remote}`)
    simple(reqId, () => fs.rmdir(local(absolute(remote))))
  })
  sftp.on('REMOVE', (reqId, remote) => {
    state.requests.push(`REMOVE ${remote}`)
    simple(reqId, async () => {
      const info = await fs.lstat(local(absolute(remote)))
      if (info.isDirectory()) throw new Error('is a directory')
      await fs.unlink(local(absolute(remote)))
    })
  })
  sftp.on('RENAME', (reqId, from, to) => {
    state.requests.push(`RENAME ${from} ${to}`)
    simple(reqId, async () => {
      // Like OpenSSH: never replaces.
      const exists = await fs.lstat(local(absolute(to))).then(
        () => true,
        () => false,
      )
      if (exists) throw new Error('exists')
      await fs.rename(local(absolute(from)), local(absolute(to)))
      const mode = state.modes.get(absolute(from))
      state.modes.delete(absolute(from))
      if (mode !== undefined) state.modes.set(absolute(to), mode)
    })
  })
  sftp.on('SETSTAT', (reqId, remote, attrs) => {
    state.requests.push(`SETSTAT ${remote}`)
    simple(reqId, async () => {
      const target = absolute(remote)
      await fs.lstat(local(target))
      if (typeof attrs.mode === 'number') state.modes.set(target, attrs.mode & 0o7777)
    })
  })
  sftp.on('FSETSTAT', (reqId, handle, attrs) => {
    const open = handleOf(handle)
    if (open === undefined) {
      sftp.status(reqId, FAILURE)
      return
    }
    if (typeof attrs.mode === 'number') state.modes.set(open.path, attrs.mode & 0o7777)
    sftp.status(reqId, OK)
  })
  sftp.on('EXTENDED', (reqId) => {
    sftp.status(reqId, OP_UNSUPPORTED)
  })
  sftp.on('close', () => {
    for (const open of handles.values()) {
      if (open.kind === 'file') void open.fd.close().catch(() => undefined)
    }
    handles.clear()
  })
}
