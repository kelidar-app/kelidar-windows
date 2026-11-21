import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'

/** Staged files are removed after this long (Explorer has copied them by then). */
export const STAGING_LIFETIME_MS = 10 * 60_000

/**
 * Private folders for files fetched from a server to hand to Windows (drag
 * and drop now, "Edit with" later). They live under the user's own temp
 * folder, which other Windows accounts can't read, and are removed after a
 * while and when the app quits.
 */
export class Staging {
  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** A new empty folder. */
  async create(): Promise<string> {
    const dir = path.join(this.root, randomUUID())
    await mkdir(dir, { recursive: true })
    return dir
  }

  /** Removes folders older than STAGING_LIFETIME_MS. */
  async sweep(): Promise<void> {
    const names = await readdir(this.root).catch(() => [] as string[])
    for (const name of names) {
      const dir = path.join(this.root, name)
      const info = await stat(dir).catch(() => undefined)
      if (info !== undefined && this.now() - info.mtimeMs > STAGING_LIFETIME_MS) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }

  async removeAll(): Promise<void> {
    await rm(this.root, { recursive: true, force: true }).catch(() => undefined)
  }
}
