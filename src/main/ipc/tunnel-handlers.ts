import type { EventSink } from '../ssh/event-sink'
import type { TunnelManager } from '../tunnels/tunnel-manager'
import type { TunnelService } from '../tunnels/tunnel-service'
import type { InvokeEventLike, IpcRouter } from './router'

export interface TunnelHandlerDeps<E extends InvokeEventLike> {
  tunnels: TunnelService
  manager: TunnelManager
  ownerOf: (event: E) => EventSink
}

/** No Electron imports here, so integration tests can drive the real handlers. */
export function registerTunnelHandlers<E extends InvokeEventLike>(
  router: IpcRouter<E>,
  deps: TunnelHandlerDeps<E>,
): void {
  const { tunnels, manager } = deps

  router.handle('tunnels:list', () => manager.list())

  // A running tunnel starts again with its new settings.
  router.handle('tunnels:save', async (request, event) => {
    const running = request.id !== undefined && manager.isRunning(request.id)
    if (running && request.id !== undefined) manager.stop(request.id)
    const stored = await tunnels.save(request)
    if (running) return manager.start(deps.ownerOf(event), stored.record.id)
    return manager.view(stored)
  })

  router.handle('tunnels:delete', async ({ id }) => {
    manager.stop(id)
    await tunnels.delete(id)
    return undefined
  })

  router.handle('tunnels:start', ({ id }, event) => manager.start(deps.ownerOf(event), id))

  router.handle('tunnels:stop', async ({ id }) => {
    manager.stop(id)
    return manager.view(await tunnels.get(id))
  })
}
