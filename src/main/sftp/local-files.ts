import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { LocalFile } from '@shared/sftp'
import { AppError } from '../ipc/app-error'
import type { EventSink } from '../ssh/event-sink'

/** An unused token is forgotten after this long. */
export const GRANT_LIFETIME_MS = 30 * 60_000

interface Grant {
  owner: number
  path: string
  expires: number
}

/**
 * Files on this computer that the user chose (in main's open dialog, or by
 * dropping them on the window). The renderer gets a token per file and can
 * upload only those: it never names a local path itself.
 */
export class LocalFiles {
  private readonly grants = new Map<string, Grant>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Tokens for the given files. Folders and unreadable paths fail the whole call. */
  async grant(owner: EventSink, paths: readonly string[]): Promise<LocalFile[]> {
    this.expire()
    const files: LocalFile[] = []
    for (const filePath of paths) {
      const info = await stat(filePath).catch((error: unknown) => {
        throw new AppError('LOCAL_FILE_UNREADABLE', { cause: error })
      })
      if (!info.isFile()) throw new AppError('LOCAL_NOT_A_FILE')
      const token = randomUUID()
      this.grants.set(token, {
        owner: owner.id,
        path: filePath,
        expires: this.now() + GRANT_LIFETIME_MS,
      })
      files.push({ token, name: path.basename(filePath), size: info.size })
    }
    return files
  }

  /** The path behind a token of this window. Tokens can be used more than once (retry). */
  resolve(owner: EventSink, token: string): string {
    this.expire()
    const grant = this.grants.get(token)
    if (grant?.owner !== owner.id) throw new AppError('LOCAL_FILE_EXPIRED')
    return grant.path
  }

  dropAllFor(owner: EventSink): void {
    for (const [token, grant] of this.grants) {
      if (grant.owner === owner.id) this.grants.delete(token)
    }
  }

  private expire(): void {
    const now = this.now()
    for (const [token, grant] of this.grants) {
      if (grant.expires <= now) this.grants.delete(token)
    }
  }
}
