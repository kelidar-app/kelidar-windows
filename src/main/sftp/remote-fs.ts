import path from 'node:path'
import type { Attributes, FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import {
  MAX_DELETE_ITEMS,
  MAX_LIST_ENTRIES,
  type EntryKind,
  type FileEntry,
  type SftpListResponse,
  type SftpStatResponse,
} from '@shared/sftp'
import { AppError } from '../ipc/app-error'
import { sftpCall } from './channel'

const posix = path.posix

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFREG = 0o100000
const S_IFLNK = 0o120000

/** Symlink targets are looked up this many at a time. */
const STAT_CONCURRENCY = 16
/** Files are deleted this many at a time. */
const DELETE_CONCURRENCY = 8

export function kindOf(mode: number | undefined): EntryKind {
  if (mode === undefined) return 'other'
  switch (mode & S_IFMT) {
    case S_IFDIR:
      return 'directory'
    case S_IFREG:
      return 'file'
    case S_IFLNK:
      return 'symlink'
    default:
      return 'other'
  }
}

export function entryFrom(name: string, attrs: Partial<Attributes>): FileEntry {
  return {
    name,
    kind: kindOf(attrs.mode),
    size: Math.max(0, attrs.size ?? 0),
    mtime: (attrs.mtime ?? 0) * 1000,
    mode: (attrs.mode ?? 0) & 0o7777,
    ...(attrs.uid === undefined ? {} : { uid: attrs.uid }),
    ...(attrs.gid === undefined ? {} : { gid: attrs.gid }),
  }
}

/** Runs `work` over `items`, at most `limit` at a time, in order of the results. */
async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>) {
  const results: R[] = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** File operations over one SFTP channel. Every failure is an AppError. */
export class RemoteFs {
  constructor(private readonly sftp: SFTPWrapper) {}

  realpath(remotePath: string): Promise<string> {
    return sftpCall<string>(this.sftp, (done) => {
      this.sftp.realpath(remotePath, done)
    })
  }

  stat(remotePath: string): Promise<Stats> {
    return sftpCall<Stats>(this.sftp, (done) => {
      this.sftp.stat(remotePath, done)
    })
  }

  lstat(remotePath: string): Promise<Stats> {
    return sftpCall<Stats>(this.sftp, (done) => {
      this.sftp.lstat(remotePath, done)
    })
  }

  /** Whether anything (even a broken symlink) has this path. */
  async exists(remotePath: string): Promise<boolean> {
    try {
      await this.lstat(remotePath)
      return true
    } catch (error) {
      if (error instanceof AppError && error.code === 'SFTP_NOT_FOUND') return false
      throw error
    }
  }

  /** A folder's entries, the user's home folder when `dir` is omitted. */
  async list(dir: string | undefined): Promise<SftpListResponse> {
    const resolved = await this.realpath(dir ?? '.')
    const info = await this.stat(resolved)
    if (!info.isDirectory()) throw new AppError('SFTP_NOT_A_DIRECTORY')
    const raw = await sftpCall<FileEntryWithStats[]>(this.sftp, (done) => {
      this.sftp.readdir(resolved, done)
    })
    const named = raw.filter((item) => item.filename !== '.' && item.filename !== '..')
    const kept = named.slice(0, MAX_LIST_ENTRIES)
    const entries = await mapLimit(kept, STAT_CONCURRENCY, async (item) => {
      const entry = entryFrom(item.filename, item.attrs)
      if (entry.kind !== 'symlink') return entry
      return { ...entry, linkTarget: await this.linkTarget(posix.join(resolved, item.filename)) }
    })
    return { path: resolved, entries, omitted: named.length - kept.length }
  }

  private async linkTarget(linkPath: string): Promise<FileEntry['linkTarget']> {
    try {
      const target = await this.stat(linkPath)
      const kind = kindOf(target.mode)
      return kind === 'symlink' ? 'other' : kind
    } catch {
      return 'missing'
    }
  }

  /** One path, with what a symlink points to. */
  async describe(remotePath: string): Promise<SftpStatResponse> {
    const info = await this.lstat(remotePath)
    const entry = entryFrom(posix.basename(remotePath) || '/', info)
    const withLink =
      entry.kind === 'symlink' ? { ...entry, linkTarget: await this.linkTarget(remotePath) } : entry
    return { ...withLink, path: remotePath }
  }

  async mkdir(remotePath: string): Promise<void> {
    if (await this.exists(remotePath)) throw new AppError('SFTP_EXISTS')
    await sftpCall<undefined>(this.sftp, (done) => {
      this.sftp.mkdir(remotePath, (error) => {
        done(error, undefined)
      })
    })
  }

  /** Never replaces: a file or folder already at `to` is an error. */
  async rename(from: string, to: string): Promise<void> {
    if (from === to) return
    if (await this.exists(to)) throw new AppError('SFTP_EXISTS')
    await this.renameRaw(from, to)
  }

  renameRaw(from: string, to: string): Promise<undefined> {
    return sftpCall<undefined>(this.sftp, (done) => {
      this.sftp.rename(from, to, (error) => {
        done(error, undefined)
      })
    })
  }

  /** posix-rename@openssh.com replaces the target in one step; plain rename when missing. */
  async replace(from: string, to: string): Promise<void> {
    const replaced = await sftpCall<boolean>(this.sftp, (done) => {
      try {
        this.sftp.ext_openssh_rename(from, to, (error) => {
          done(error, true)
        })
      } catch {
        // ssh2 throws at once when the server lacks the extension.
        done(undefined, false)
      }
    })
    if (replaced) return
    if (await this.exists(to)) await this.unlink(to)
    await this.renameRaw(from, to)
  }

  unlink(remotePath: string): Promise<undefined> {
    return sftpCall<undefined>(this.sftp, (done) => {
      this.sftp.unlink(remotePath, (error) => {
        done(error, undefined)
      })
    })
  }

  chmod(remotePath: string, mode: number): Promise<undefined> {
    return sftpCall<undefined>(this.sftp, (done) => {
      this.sftp.chmod(remotePath, mode, (error) => {
        done(error, undefined)
      })
    })
  }

  /** A small text file's contents; null when it does not exist. */
  async readText(remotePath: string, maxBytes: number): Promise<string | null> {
    let handle: Buffer
    try {
      handle = await sftpCall<Buffer>(this.sftp, (done) => {
        this.sftp.open(remotePath, 'r', done)
      })
    } catch (error) {
      if (error instanceof AppError && error.code === 'SFTP_NOT_FOUND') return null
      throw error
    }
    try {
      const chunks: Buffer[] = []
      let total = 0
      for (;;) {
        const length = Math.min(32 * 1024, maxBytes - total)
        if (length <= 0) throw new AppError('SFTP_TOO_MANY_ITEMS')
        const buffer = Buffer.alloc(length)
        const read = await sftpCall<number>(this.sftp, (done) => {
          this.sftp.read(handle, buffer, 0, length, total, (error, bytes) => {
            done(error, bytes)
          })
        })
        if (read === 0) break
        chunks.push(buffer.subarray(0, read))
        total += read
      }
      return Buffer.concat(chunks).toString('utf8')
    } finally {
      await sftpCall<undefined>(this.sftp, (done) => {
        this.sftp.close(handle, (error) => {
          done(error, undefined)
        })
      }).catch(() => undefined)
    }
  }

  /** Adds text at the end of a file (created when missing), touching nothing else. */
  async appendText(remotePath: string, text: string, at: number): Promise<void> {
    const handle = await sftpCall<Buffer>(this.sftp, (done) => {
      this.sftp.open(remotePath, 'a', done)
    })
    try {
      const data = Buffer.from(text, 'utf8')
      await sftpCall<undefined>(this.sftp, (done) => {
        this.sftp.write(handle, data, 0, data.length, at, (error) => {
          done(error, undefined)
        })
      })
    } finally {
      await sftpCall<undefined>(this.sftp, (done) => {
        this.sftp.close(handle, (error) => {
          done(error, undefined)
        })
      }).catch(() => undefined)
    }
  }

  /**
   * Deletes a file, a symlink (never what it points to) or a folder with
   * everything in it. A folder is walked first, so nothing is deleted when it
   * holds more than MAX_DELETE_ITEMS items.
   */
  async remove(remotePath: string): Promise<void> {
    if (remotePath === '/') throw new AppError('SFTP_PERMISSION_DENIED')
    const info = await this.lstat(remotePath)
    if (!info.isDirectory()) {
      await this.unlink(remotePath)
      return
    }
    const files: string[] = []
    const dirs: string[] = []
    await this.walk(remotePath, files, dirs)
    await mapLimit(files, DELETE_CONCURRENCY, (file) => this.unlink(file))
    // Deepest folders first.
    for (const dir of dirs.reverse()) {
      await sftpCall<undefined>(this.sftp, (done) => {
        this.sftp.rmdir(dir, (error) => {
          done(error, undefined)
        })
      })
    }
  }

  private async walk(dir: string, files: string[], dirs: string[]): Promise<void> {
    dirs.push(dir)
    const raw = await sftpCall<FileEntryWithStats[]>(this.sftp, (done) => {
      this.sftp.readdir(dir, done)
    })
    for (const item of raw) {
      if (item.filename === '.' || item.filename === '..') continue
      if (files.length + dirs.length >= MAX_DELETE_ITEMS) throw new AppError('SFTP_TOO_MANY_ITEMS')
      const child = posix.join(dir, item.filename)
      // readdir reports the link itself, so a symlinked folder is unlinked, not entered.
      if (kindOf(item.attrs.mode) === 'directory') await this.walk(child, files, dirs)
      else files.push(child)
    }
  }
}
