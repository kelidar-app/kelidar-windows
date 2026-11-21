import type { RemoteEdits } from '../sftp/remote-edit'
import { addShellIntegration } from '../sftp/shell-integration'
import type { DownloadTarget, SftpService } from '../sftp/sftp-service'
import type { EventSink } from '../ssh/event-sink'
import type { InvokeEventLike, IpcRouter } from './router'

export interface SftpHandlerDeps<E extends InvokeEventLike> {
  sftp: SftpService
  ownerOf: (event: E) => EventSink
  /** Main's open dialog for files to upload; null when cancelled. */
  chooseUploadFiles: (event: E) => Promise<string[] | null>
  /** Main's save dialog (one file) or folder dialog (several); null when cancelled. */
  chooseDownloadTarget: (
    event: E,
    suggestedName: string | undefined,
  ) => Promise<DownloadTarget | null>
  /** A new private folder for files dragged out of the panel. */
  stagingDir: () => Promise<string>
  /** Starts the Windows drag of local files from the sender's window. */
  startDrag: (event: E, files: string[]) => Promise<void>
  /** Shows a file in File Explorer. */
  reveal: (localPath: string) => void
}

/** No Electron imports here, so integration tests can drive the real handlers. */
export function registerSftpHandlers<E extends InvokeEventLike>(
  router: IpcRouter<E>,
  deps: SftpHandlerDeps<E>,
): void {
  const { sftp } = deps

  router.handle('sftp:list', ({ sessionId, path }, event) =>
    sftp.list(deps.ownerOf(event), sessionId, path),
  )

  router.handle('sftp:stat', ({ sessionId, path }, event) =>
    sftp.stat(deps.ownerOf(event), sessionId, path),
  )

  router.handle('sftp:mkdir', async ({ sessionId, path }, event) => {
    await sftp.mkdir(deps.ownerOf(event), sessionId, path)
    return undefined
  })

  router.handle('sftp:rename', async ({ sessionId, from, to }, event) => {
    await sftp.rename(deps.ownerOf(event), sessionId, from, to)
    return undefined
  })

  router.handle('sftp:delete', async ({ sessionId, path }, event) => {
    await sftp.remove(deps.ownerOf(event), sessionId, path)
    return undefined
  })

  router.handle('sftp:chmod', async ({ sessionId, path, mode }, event) => {
    await sftp.chmod(deps.ownerOf(event), sessionId, path, mode)
    return undefined
  })

  router.handle('shell:integrate', async ({ sessionId, shell }, event) => {
    const owner = deps.ownerOf(event)
    const fs = await sftp.remoteFs(sftp.connectionOf(owner, sessionId))
    return addShellIntegration(fs, shell)
  })

  router.handle('files:pickUpload', async (_payload, event) => {
    const paths = await deps.chooseUploadFiles(event)
    if (paths === null || paths.length === 0) return []
    return sftp.grantLocal(deps.ownerOf(event), paths)
  })

  router.handle('files:grantDropped', ({ paths }, event) =>
    sftp.grantLocal(deps.ownerOf(event), paths),
  )

  router.handle('files:dragOut', async ({ sessionId, paths }, event) => {
    const dir = await deps.stagingDir()
    const files = await sftp.fetchForDrag(deps.ownerOf(event), sessionId, paths, dir)
    await deps.startDrag(event, files)
    return undefined
  })

  router.handle('transfer:reveal', ({ id }, event) => {
    const view = sftp.queue.get(deps.ownerOf(event), id)
    if (view.direction === 'download' && view.state === 'done' && view.localPath !== undefined) {
      deps.reveal(view.localPath)
    }
    return undefined
  })

  router.handle('transfer:upload', (request, event) => sftp.upload(deps.ownerOf(event), request))

  router.handle('transfer:download', (request, event) =>
    sftp.download(deps.ownerOf(event), request, (name) => deps.chooseDownloadTarget(event, name)),
  )

  router.handle('transfer:list', (_payload, event) => sftp.queue.list(deps.ownerOf(event)))

  router.handle('transfer:cancel', ({ id }, event) => {
    sftp.queue.cancel(deps.ownerOf(event), id)
    return undefined
  })

  router.handle('transfer:retry', ({ id }, event) => {
    sftp.queue.retry(deps.ownerOf(event), id)
    return undefined
  })

  router.handle('transfer:clear', (_payload, event) => {
    sftp.queue.clearFinished(deps.ownerOf(event))
    return undefined
  })
}

export interface EditHandlerDeps<E extends InvokeEventLike> {
  edits: RemoteEdits
  ownerOf: (event: E) => EventSink
}

export function registerEditHandlers<E extends InvokeEventLike>(
  router: IpcRouter<E>,
  deps: EditHandlerDeps<E>,
): void {
  const { edits } = deps

  router.handle('edit:open', ({ sessionId, path }, event) =>
    edits.open(deps.ownerOf(event), sessionId, path),
  )

  router.handle('edit:list', (_payload, event) => edits.list(deps.ownerOf(event)))

  router.handle('edit:reopen', async ({ id }, event) => {
    await edits.reopen(deps.ownerOf(event), id)
    return undefined
  })

  router.handle('edit:upload', async ({ id }, event) => {
    await edits.uploadAnyway(deps.ownerOf(event), id)
    return undefined
  })

  router.handle('edit:stop', async ({ id }, event) => {
    await edits.stop(deps.ownerOf(event), id)
    return undefined
  })
}
