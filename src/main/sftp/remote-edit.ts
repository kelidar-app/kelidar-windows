import { createHash, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { MAX_EDIT_BYTES, type EditView } from '@shared/sftp'
import { AppError } from '../ipc/app-error'
import { windowsSafeName } from '../platform/file-names'
import { whenReady, type SshConnection } from '../ssh/connection'
import type { EventSink } from '../ssh/event-sink'
import type { SftpService } from './sftp-service'

/** A save is uploaded once the file has been quiet this long (editors write in steps). */
export const SAVE_SETTLE_MS = 400

export interface RemoteEditOptions {
  sftp: SftpService
  /** A private folder for the local copies (the user's own temp folder). */
  root: string
  /** Opens a local file in an editor; resolves false when nothing could open it. */
  openLocal: (localPath: string) => Promise<boolean>
  settleMs?: number
  now?: () => number
}

interface Edit {
  view: EditView
  owner: EventSink
  connection: SshConnection
  dir: string
  localPath: string
  watcher: FSWatcher | undefined
  timer: NodeJS.Timeout | undefined
  /** sha256 of what the server has (as far as we know). */
  syncedHash: string
  /** The server file's mtime and size when last read or written by us. */
  remoteMtime: number
  remoteSize: number
  busy: boolean
  again: boolean
  unwatch: () => void
}

const hashOf = async (file: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex')

/**
 * "Edit with the default app": the file is downloaded to a private folder,
 * opened in the user's editor, and every save is uploaded over the original
 * (keeping its permissions). When the server's copy changed meanwhile, the
 * user decides. The local copy goes away when editing stops or the
 * connection closes.
 */
export class RemoteEdits {
  private readonly edits = new Map<string, Edit>()
  private readonly settleMs: number
  private readonly now: () => number

  constructor(private readonly options: RemoteEditOptions) {
    this.settleMs = options.settleMs ?? SAVE_SETTLE_MS
    this.now = options.now ?? Date.now
  }

  list(owner: EventSink): EditView[] {
    return [...this.edits.values()]
      .filter((edit) => edit.owner.id === owner.id)
      .map((edit) => ({ ...edit.view }))
  }

  async open(owner: EventSink, sessionId: string, remotePath: string): Promise<EditView> {
    const connection = this.options.sftp.connectionOf(owner, sessionId)
    // Already open: bring the editor back.
    const existing = [...this.edits.values()].find(
      (edit) =>
        edit.owner.id === owner.id &&
        edit.connection.id === connection.id &&
        edit.view.remotePath === remotePath,
    )
    if (existing !== undefined) {
      await this.show(existing)
      return { ...existing.view }
    }

    const fs = await this.options.sftp.remoteFs(connection)
    const info = await fs.stat(remotePath)
    if (info.isDirectory()) throw new AppError('SFTP_IS_DIRECTORY')
    if (info.size > MAX_EDIT_BYTES) throw new AppError('EDIT_TOO_LARGE')

    const id = randomUUID()
    const dir = path.join(this.options.root, id)
    await mkdir(dir, { recursive: true })
    const localPath = path.join(dir, windowsSafeName(path.posix.basename(remotePath)))
    try {
      await this.options.sftp.fetchFile(connection, remotePath, localPath)
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }

    const edit: Edit = {
      view: {
        id,
        sessionId,
        name: path.posix.basename(remotePath),
        remotePath,
        state: 'watching',
      },
      owner,
      connection,
      dir,
      localPath,
      watcher: undefined,
      timer: undefined,
      syncedHash: await hashOf(localPath),
      remoteMtime: info.mtime,
      remoteSize: info.size,
      busy: false,
      again: false,
      unwatch: () => undefined,
    }
    this.edits.set(id, edit)
    // Editors often save by writing a new file and renaming it: watch the folder.
    edit.watcher = watch(dir, (_event, filename) => {
      if (filename === null || filename === path.basename(localPath)) this.schedule(edit)
    })
    edit.watcher.on('error', () => undefined)
    edit.unwatch = connection.watch((state) => {
      if (state === 'closed') void this.end(edit)
    })
    await this.show(edit)
    this.send(edit)
    return { ...edit.view }
  }

  /** Opens the local copy in the editor (again). */
  async reopen(owner: EventSink, id: string): Promise<void> {
    await this.show(this.owned(owner, id))
  }

  /** After a conflict: upload the local copy over the server's anyway. */
  async uploadAnyway(owner: EventSink, id: string): Promise<void> {
    await this.sync(this.owned(owner, id), true)
  }

  async stop(owner: EventSink, id: string): Promise<void> {
    await this.end(this.owned(owner, id))
  }

  async dropAllFor(owner: EventSink): Promise<void> {
    await Promise.all(
      [...this.edits.values()]
        .filter((edit) => edit.owner.id === owner.id)
        .map((edit) => this.end(edit)),
    )
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.edits.values()].map((edit) => this.end(edit)))
    await rm(this.options.root, { recursive: true, force: true }).catch(() => undefined)
  }

  private owned(owner: EventSink, id: string): Edit {
    const edit = this.edits.get(id)
    if (edit?.owner.id !== owner.id) throw new AppError('EDIT_NOT_FOUND')
    return edit
  }

  private async show(edit: Edit): Promise<void> {
    if (!(await this.options.openLocal(edit.localPath))) {
      await this.end(edit)
      throw new AppError('EDIT_OPEN_FAILED')
    }
  }

  private schedule(edit: Edit): void {
    if (!this.edits.has(edit.view.id)) return
    clearTimeout(edit.timer)
    edit.timer = setTimeout(() => {
      void this.sync(edit, false)
    }, this.settleMs)
  }

  /** Uploads the local copy when it differs from what the server has. */
  private async sync(edit: Edit, force: boolean): Promise<void> {
    if (edit.busy) {
      edit.again = true
      return
    }
    edit.busy = true
    try {
      const hash = await hashOf(edit.localPath).catch(() => undefined)
      // Gone (mid-save) or unchanged: nothing to do.
      if (hash === undefined || (hash === edit.syncedHash && !force)) return
      this.setState(edit, 'uploading')
      await whenReady(edit.connection, { closedCode: 'TRANSFER_CONNECTION_CLOSED' })
      const fs = await this.options.sftp.remoteFs(edit.connection)
      const before = await fs.stat(edit.view.remotePath).catch(() => undefined)
      const changed =
        before !== undefined &&
        (before.mtime !== edit.remoteMtime || before.size !== edit.remoteSize)
      if (changed && !force) {
        this.setState(edit, 'conflict')
        return
      }
      await this.options.sftp.putFile(edit.connection, edit.localPath, edit.view.remotePath)
      const after = await fs.stat(edit.view.remotePath)
      edit.remoteMtime = after.mtime
      edit.remoteSize = after.size
      edit.syncedHash = hash
      edit.view.savedAt = this.now()
      this.setState(edit, 'watching')
    } catch (error) {
      if (!this.edits.has(edit.view.id)) return
      edit.view.error = error instanceof AppError ? error.code : 'SFTP_FAILED'
      this.setState(edit, 'failed', edit.view.error)
    } finally {
      edit.busy = false
      if (edit.again) {
        edit.again = false
        this.schedule(edit)
      }
    }
  }

  private setState(edit: Edit, state: EditView['state'], error?: EditView['error']): void {
    if (!this.edits.has(edit.view.id)) return
    edit.view.state = state
    if (error === undefined) delete edit.view.error
    else edit.view.error = error
    this.send(edit)
  }

  private async end(edit: Edit): Promise<void> {
    if (!this.edits.delete(edit.view.id)) return
    clearTimeout(edit.timer)
    edit.watcher?.close()
    edit.unwatch()
    edit.view.state = 'closed'
    this.send(edit)
    // The editor may still hold the file; try a few times.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await rm(edit.dir, { recursive: true, force: true })
        return
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  }

  private send(edit: Edit): void {
    if (!edit.owner.isDestroyed()) edit.owner.send('edit:update', { ...edit.view })
  }
}
