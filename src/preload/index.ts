import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type {
  IpcEventPayload,
  IpcInvokeArgs,
  IpcResponse,
  IpcResult,
  RendererApi,
} from '@shared/ipc'
import { isIpcChannel, type IpcChannel } from '@shared/ipc-channels'
import { isIpcEvent, type IpcEvent } from '@shared/ipc-events'

/**
 * The preload exposes exactly one object, `window.api`, with three methods.
 * It only forwards known channels and events; main validates the sender and
 * the payload. Never expose ipcRenderer or any Node API to the renderer.
 */
async function invoke<C extends IpcChannel>(
  channel: C,
  ...args: IpcInvokeArgs<C>
): Promise<IpcResult<IpcResponse<C>>> {
  if (!isIpcChannel(channel)) {
    return { ok: false, error: { code: 'IPC_FORBIDDEN' } }
  }
  return (await ipcRenderer.invoke(channel, ...args)) as IpcResult<IpcResponse<C>>
}

/** The listener never sees the IpcRendererEvent (it carries `sender`). */
function on<E extends IpcEvent>(
  event: E,
  listener: (payload: IpcEventPayload<E>) => void,
): () => void {
  if (!isIpcEvent(event)) return () => undefined
  const wrapped = (_event: IpcRendererEvent, payload: IpcEventPayload<E>): void => {
    listener(payload)
  }
  ipcRenderer.on(event, wrapped)
  return () => {
    ipcRenderer.removeListener(event, wrapped)
  }
}

/**
 * Only the preload can read where a dropped file lives (webUtils). It sends
 * the paths to main, which answers with a token per file; page code gets the
 * tokens, never the paths. A File made by page code has no path and is skipped.
 */
async function grantDroppedFiles(
  files: readonly File[],
): Promise<IpcResult<IpcResponse<'files:grantDropped'>>> {
  const paths = [...files].map((file) => webUtils.getPathForFile(file)).filter((p) => p !== '')
  if (paths.length === 0) return { ok: true, data: [] }
  return (await ipcRenderer.invoke('files:grantDropped', { paths })) as IpcResult<
    IpcResponse<'files:grantDropped'>
  >
}

const api: RendererApi = { invoke, on, grantDroppedFiles }

contextBridge.exposeInMainWorld('api', api)
