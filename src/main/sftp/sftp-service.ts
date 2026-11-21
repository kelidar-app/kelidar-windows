import { randomUUID } from 'node:crypto'
import { access, rename as renameLocal, rm } from 'node:fs/promises'
import path from 'node:path'
import type { Client, SFTPWrapper, Stats } from 'ssh2'
import type { ErrorCode } from '@shared/errors'
import {
  MAX_DRAG_OUT_BYTES,
  type LocalFile,
  type SftpListResponse,
  type SftpStatResponse,
  type TransferView,
} from '@shared/sftp'
import { AppError } from '../ipc/app-error'
import { uniqueLocalPath, windowsSafeName } from '../platform/file-names'
import { whenReady, type SshConnection } from '../ssh/connection'
import type { EventSink } from '../ssh/event-sink'
import { trackSftp } from './channel'
import { downloadFile, uploadFile } from './copy'
import { mapSftpError } from './errors'
import { LocalFiles } from './local-files'
import { Pacer } from './pacer'
import { RemoteFs } from './remote-fs'
import { TransferQueue, WaitAndRetry, type TransferContext } from './transfer-queue'

const posix = path.posix

/** A transfer waits through at most this many reconnects before it fails. */
export const MAX_TRANSFER_WAITS = 5

/** Where a download goes: the file the user named, or a folder for several files. */
export type DownloadTarget = { kind: 'file'; path: string } | { kind: 'folder'; path: string }

export interface SftpServiceOptions {
  connectionOf: (owner: EventSink, sessionId: string) => SshConnection
  queue?: TransferQueue
  localFiles?: LocalFiles
  /** A transfer finished (done, failed or cancelled). */
  onTransferFinished?: (owner: EventSink, view: TransferView) => void
}

interface Channels {
  client: Client
  open: Map<'browse' | 'transfer', Promise<SFTPWrapper>>
}

function openSftp(client: Client): Promise<SFTPWrapper> {
  return new Promise<SFTPWrapper>((resolve, reject) => {
    try {
      client.sftp((error, sftp) => {
        if (error instanceof Error) reject(new AppError(mapSftpError(error, 'SFTP_UNAVAILABLE')))
        else resolve(sftp)
      })
    } catch {
      reject(new AppError('SFTP_NOT_CONNECTED'))
    }
  })
}

const LOST: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'SSH_CONNECTION_LOST',
  'SFTP_NOT_CONNECTED',
])

/**
 * Files over the connection a tab already has: one SFTP channel for browsing
 * and one for transfers, so a listing never waits behind file data. No new
 * sign-in, and nothing reaches the renderer but names, sizes and modes.
 */
export class SftpService {
  readonly queue: TransferQueue
  readonly localFiles: LocalFiles
  private readonly channels = new Map<string, Channels>()
  private readonly watched = new Set<string>()
  /** Local paths promised to unfinished downloads (lower case: Windows ignores case). */
  private readonly reserved = new Set<string>()

  constructor(private readonly options: SftpServiceOptions) {
    this.queue = options.queue ?? new TransferQueue()
    this.localFiles = options.localFiles ?? new LocalFiles()
  }

  // --- Channels --------------------------------------------------------------

  private channel(connection: SshConnection, purpose: 'browse' | 'transfer'): Promise<SFTPWrapper> {
    const client = connection.client()
    if (client === undefined) throw new AppError('SFTP_NOT_CONNECTED')
    this.watch(connection)
    let entry = this.channels.get(connection.id)
    if (entry?.client !== client) {
      entry = { client, open: new Map() }
      this.channels.set(connection.id, entry)
    }
    const open = entry.open
    const existing = open.get(purpose)
    if (existing !== undefined) return existing
    const forget = (): void => {
      if (open.get(purpose) === opening) open.delete(purpose)
    }
    const opening: Promise<SFTPWrapper> = openSftp(client).then(
      (sftp) => {
        trackSftp(sftp)
        sftp.on('close', forget)
        sftp.on('error', () => undefined)
        return sftp
      },
      (error: unknown) => {
        forget()
        throw error
      },
    )
    open.set(purpose, opening)
    return opening
  }

  /** Channels die with their client: forget them when the connection changes. */
  private watch(connection: SshConnection): void {
    if (this.watched.has(connection.id)) return
    this.watched.add(connection.id)
    const unwatch = connection.watch((state) => {
      const entry = this.channels.get(connection.id)
      if (entry !== undefined && entry.client !== connection.client()) {
        this.channels.delete(connection.id)
      }
      if (state === 'closed') {
        this.channels.delete(connection.id)
        this.watched.delete(connection.id)
        unwatch()
      }
    })
  }

  private async browse(owner: EventSink, sessionId: string): Promise<RemoteFs> {
    const connection = this.options.connectionOf(owner, sessionId)
    return new RemoteFs(await this.channel(connection, 'browse'))
  }

  // --- File operations -------------------------------------------------------

  async list(owner: EventSink, sessionId: string, dir?: string): Promise<SftpListResponse> {
    return (await this.browse(owner, sessionId)).list(dir)
  }

  async stat(owner: EventSink, sessionId: string, remotePath: string): Promise<SftpStatResponse> {
    return (await this.browse(owner, sessionId)).describe(remotePath)
  }

  async mkdir(owner: EventSink, sessionId: string, remotePath: string): Promise<void> {
    await (await this.browse(owner, sessionId)).mkdir(remotePath)
  }

  async rename(owner: EventSink, sessionId: string, from: string, to: string): Promise<void> {
    await (await this.browse(owner, sessionId)).rename(from, to)
  }

  async remove(owner: EventSink, sessionId: string, remotePath: string): Promise<void> {
    await (await this.browse(owner, sessionId)).remove(remotePath)
  }

  async chmod(owner: EventSink, sessionId: string, remotePath: string, mode: number) {
    await (await this.browse(owner, sessionId)).chmod(remotePath, mode)
  }

  // --- Transfers -------------------------------------------------------------

  /** Queues chosen files (by token) for upload into `remoteDir`. */
  upload(
    owner: EventSink,
    request: { sessionId: string; remoteDir: string; files: readonly string[]; overwrite: boolean },
  ): TransferView[] {
    const connection = this.options.connectionOf(owner, request.sessionId)
    const sources = request.files.map((token) => this.localFiles.resolve(owner, token))
    return sources.map((localPath) => {
      const name = path.basename(localPath)
      const remotePath = posix.join(request.remoteDir, name)
      return this.queue.add(owner, {
        sessionId: request.sessionId,
        direction: 'upload',
        name,
        remotePath,
        job: this.transferJob(connection, (sftp, context) =>
          this.runUpload(sftp, context, localPath, remotePath, request.overwrite),
        ),
        onFinished: (view) => this.options.onTransferFinished?.(owner, view),
      })
    })
  }

  /**
   * Queues remote files for download. `choose` asks the user where to save
   * (a file for one, a folder for several); nothing is queued when cancelled.
   */
  async download(
    owner: EventSink,
    request: { sessionId: string; paths: readonly string[] },
    choose: (suggestedName: string | undefined) => Promise<DownloadTarget | null>,
  ): Promise<TransferView[]> {
    const connection = this.options.connectionOf(owner, request.sessionId)
    const fs = new RemoteFs(await this.channel(connection, 'browse'))
    const files: { remotePath: string; name: string; size: number }[] = []
    for (const remotePath of request.paths) {
      const info = await fs.stat(remotePath)
      if (info.isDirectory()) throw new AppError('SFTP_IS_DIRECTORY')
      files.push({ remotePath, name: posix.basename(remotePath), size: info.size })
    }
    const single = files.length === 1 ? files[0] : undefined
    const target = await choose(single === undefined ? undefined : windowsSafeName(single.name))
    if (target === null) return []
    const views: TransferView[] = []
    for (const file of files) {
      const localPath =
        target.kind === 'file' && single !== undefined
          ? target.path
          : await uniqueLocalPath(target.path, windowsSafeName(file.name), (candidate) =>
              this.isTaken(candidate),
            )
      const key = localPath.toLowerCase()
      this.reserved.add(key)
      views.push(
        this.queue.add(owner, {
          sessionId: request.sessionId,
          direction: 'download',
          name: file.name,
          remotePath: file.remotePath,
          localPath,
          size: file.size,
          job: this.transferJob(connection, (sftp, context) =>
            this.runDownload(sftp, context, file.remotePath, localPath),
          ),
          onFinished: (view) => {
            this.reserved.delete(key)
            this.options.onTransferFinished?.(owner, view)
          },
        }),
      )
    }
    return views
  }

  private async isTaken(candidate: string): Promise<boolean> {
    if (this.reserved.has(candidate.toLowerCase())) return true
    return access(candidate).then(
      () => true,
      () => false,
    )
  }

  /**
   * Wraps one transfer: gets the transfer channel, and when the connection
   * drops (before or during the copy) waits for the reconnect and starts over.
   */
  private transferJob(
    connection: SshConnection,
    run: (sftp: SFTPWrapper, context: TransferContext) => Promise<void>,
  ) {
    let waits = 0
    const waitOrFail = (code: ErrorCode): never => {
      if (connection.state() === 'closed') throw new AppError('TRANSFER_CONNECTION_CLOSED')
      if (waits >= MAX_TRANSFER_WAITS) throw new AppError(code)
      waits++
      throw new WaitAndRetry(whenReady(connection, { closedCode: 'TRANSFER_CONNECTION_CLOSED' }))
    }
    return async (context: TransferContext): Promise<void> => {
      let sftp: SFTPWrapper
      try {
        sftp = await this.channel(connection, 'transfer')
      } catch (error) {
        const code = error instanceof AppError ? error.code : 'SFTP_FAILED'
        if (LOST.has(code)) waitOrFail(code)
        throw error
      }
      try {
        await run(sftp, context)
      } catch (error) {
        const code = error instanceof AppError ? error.code : 'SFTP_FAILED'
        if (LOST.has(code) && !context.signal.aborted) waitOrFail(code)
        throw error
      }
    }
  }

  private async runUpload(
    sftp: SFTPWrapper,
    context: TransferContext,
    localPath: string,
    remotePath: string,
    overwrite: boolean,
  ): Promise<void> {
    const fs = new RemoteFs(sftp)
    const existing: Stats | undefined = await fs.lstat(remotePath).catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'SFTP_NOT_FOUND') return undefined
      throw error
    })
    if (existing?.isDirectory() === true) throw new AppError('SFTP_IS_DIRECTORY')
    if (existing !== undefined && !overwrite) throw new AppError('SFTP_EXISTS')
    // Written beside the target and renamed at the end: a failed upload leaves the old file.
    const part = posix.join(
      posix.dirname(remotePath),
      `.${posix.basename(remotePath)}.${context.id.slice(0, 8)}.kelidar-part`,
    )
    try {
      await uploadFile(sftp, localPath, part, {
        signal: context.signal,
        onProgress: context.progress,
        pacer: new Pacer(),
      })
      if (context.signal.aborted) throw new AppError('OPERATION_CANCELLED')
      if (existing === undefined) await fs.renameRaw(part, remotePath)
      else {
        // The new file keeps the old one's permissions.
        await fs.chmod(part, existing.mode & 0o7777).catch(() => undefined)
        await fs.replace(part, remotePath)
      }
    } catch (error) {
      await fs.unlink(part).catch(() => undefined)
      throw error
    }
  }

  private async runDownload(
    sftp: SFTPWrapper,
    context: TransferContext,
    remotePath: string,
    localPath: string,
  ): Promise<void> {
    const part = `${localPath}.kelidar-part`
    try {
      await downloadFile(sftp, remotePath, part, {
        signal: context.signal,
        onProgress: context.progress,
        pacer: new Pacer(),
      })
      if (context.signal.aborted) throw new AppError('OPERATION_CANCELLED')
      await renameLocal(part, localPath).catch((error: unknown) => {
        throw new AppError('LOCAL_WRITE_FAILED', { cause: error })
      })
    } catch (error) {
      await rm(part, { force: true }).catch(() => undefined)
      throw error
    }
  }

  /**
   * Downloads small files into `dir` at once (not through the queue), for
   * dragging them out to File Explorer. Resolves with their local paths.
   */
  async fetchForDrag(
    owner: EventSink,
    sessionId: string,
    paths: readonly string[],
    dir: string,
  ): Promise<string[]> {
    const connection = this.options.connectionOf(owner, sessionId)
    const browse = new RemoteFs(await this.channel(connection, 'browse'))
    let total = 0
    for (const remotePath of paths) {
      const info = await browse.stat(remotePath)
      if (info.isDirectory()) throw new AppError('SFTP_IS_DIRECTORY')
      total += info.size
    }
    if (total > MAX_DRAG_OUT_BYTES) throw new AppError('FILES_DRAG_TOO_LARGE')
    const sftp = await this.channel(connection, 'transfer')
    const signal = new AbortController().signal
    const local: string[] = []
    for (const remotePath of paths) {
      const target = await uniqueLocalPath(
        dir,
        windowsSafeName(posix.basename(remotePath)),
        (candidate) => Promise.resolve(local.includes(candidate)),
      )
      await downloadFile(sftp, remotePath, target, { signal, onProgress: () => undefined })
      local.push(target)
    }
    return local
  }

  // --- For "Edit with": one file at a time, outside the queue ------------------

  connectionOf(owner: EventSink, sessionId: string): SshConnection {
    return this.options.connectionOf(owner, sessionId)
  }

  /** File operations on a connection's browsing channel. */
  async remoteFs(connection: SshConnection): Promise<RemoteFs> {
    return new RemoteFs(await this.channel(connection, 'browse'))
  }

  /** Downloads one file (created or replaced) over the transfer channel. */
  async fetchFile(connection: SshConnection, remotePath: string, localPath: string) {
    const sftp = await this.channel(connection, 'transfer')
    await downloadFile(sftp, remotePath, localPath, {
      signal: new AbortController().signal,
      onProgress: () => undefined,
    })
  }

  /** Uploads one file over the existing one, keeping its permissions. */
  async putFile(connection: SshConnection, localPath: string, remotePath: string) {
    const sftp = await this.channel(connection, 'transfer')
    await this.runUpload(
      sftp,
      { id: randomUUID(), signal: new AbortController().signal, progress: () => undefined },
      localPath,
      remotePath,
      true,
    )
  }

  /** The window is gone: its transfers stop and its file tokens are forgotten. */
  dropAllFor(owner: EventSink): void {
    this.queue.dropAllFor(owner)
    this.localFiles.dropAllFor(owner)
  }

  /** The app quits. */
  stopAll(): void {
    this.queue.cancelAll()
  }

  grantLocal(owner: EventSink, paths: readonly string[]): Promise<LocalFile[]> {
    return this.localFiles.grant(owner, paths)
  }
}
