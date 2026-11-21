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

  router.handle('files:pickUpload', async (_payload, event) => {
    const paths = await deps.chooseUploadFiles(event)
    if (paths === null || paths.length === 0) return []
    return sftp.grantLocal(deps.ownerOf(event), paths)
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
