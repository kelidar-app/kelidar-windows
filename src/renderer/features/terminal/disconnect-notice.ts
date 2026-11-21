import type { SessionStateEvent } from '@shared/session'
import { i18next } from '@renderer/i18n'
import { api } from '@renderer/lib/api'
import { useSettingsStore } from '@renderer/stores/settings'

/**
 * A Windows notification when a working connection drops while Kelidar is
 * in the background (another window has focus, or Kelidar is in the tray).
 * Not when the user closes a tab or the shell exits.
 */
export function noticeDisconnect(
  title: string,
  before: SessionStateEvent['state'],
  event: SessionStateEvent,
): void {
  if (before !== 'ready') return
  if (event.state !== 'reconnecting' && event.state !== 'error') return
  if (document.hasFocus() || !useSettingsStore.getState().settings.notifyDisconnects) return
  const t = i18next.t.bind(i18next)
  void api.invoke('app:notify', {
    title: t('notify.disconnectedTitle', { name: title }).slice(0, 120),
    body: (event.state === 'reconnecting'
      ? t('notify.reconnecting')
      : event.error === undefined
        ? t('notify.ended')
        : t(`errors.${event.error}`)
    ).slice(0, 300),
  })
}
