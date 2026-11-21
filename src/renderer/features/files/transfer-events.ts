import type { TransferView } from '@shared/sftp'
import { i18next } from '@renderer/i18n'
import { api } from '@renderer/lib/api'
import { useFilesStore } from '@renderer/stores/files'
import { useSettingsStore } from '@renderer/stores/settings'
import { LONG_TRANSFER_MS, subscribeToTransfers } from '@renderer/stores/transfers'
import { parentOf } from './remote-paths'

const pendingRefresh = new Map<string, number>()

/** A finished upload shows up in every panel that lists its folder. */
function refreshListings(view: TransferView): void {
  if (view.direction !== 'upload' || view.state !== 'done') return
  const dir = parentOf(view.remotePath)
  for (const [paneId, folder] of Object.entries(useFilesStore.getState().folders)) {
    if (folder.path !== dir) continue
    window.clearTimeout(pendingRefresh.get(paneId))
    pendingRefresh.set(
      paneId,
      window.setTimeout(() => {
        pendingRefresh.delete(paneId)
        void useFilesStore.getState().refresh(paneId)
      }, 250),
    )
  }
}

/** A Windows notification when a transfer that took a while ends (done or failed). */
function notifyIfLong(view: TransferView): void {
  if (!useSettingsStore.getState().settings.notifyTransfers) return
  if (view.state !== 'done' && view.state !== 'failed') return
  if (view.startedAt === undefined || view.finishedAt === undefined) return
  if (view.finishedAt - view.startedAt < LONG_TRANSFER_MS) return
  const t = i18next.t.bind(i18next)
  const title =
    view.state === 'done'
      ? t(view.direction === 'upload' ? 'files.notify.uploaded' : 'files.notify.downloaded')
      : t('files.notify.failed')
  const body =
    view.state === 'done'
      ? view.name
      : `${view.name}: ${view.error === undefined ? '' : t(`errors.${view.error}`)}`
  void api.invoke('app:notify', { title: title.slice(0, 120), body: body.slice(0, 300) })
}

/** Call once at startup. */
export function startTransferEvents(): () => void {
  return subscribeToTransfers((view) => {
    refreshListings(view)
    notifyIfLong(view)
  })
}
