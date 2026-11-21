import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '@renderer/lib/api'
import { useTabsStore } from '@renderer/stores/tabs'

/**
 * The tray menu speaks the user's language: its words are sent to main now
 * and whenever the language changes. A host picked in the tray opens a tab.
 */
export function useTraySync(): void {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  useEffect(() => {
    void api.invoke('tray:labels', {
      open: t('tray.open'),
      recent: t('tray.recent'),
      noRecent: t('tray.noRecent'),
      tunnels: t('tray.tunnels'),
      noTunnels: t('tray.noTunnels'),
      reconnecting: t('tray.reconnecting'),
      failed: t('tray.failed'),
      locked: t('tray.locked'),
      lock: t('tray.lock'),
      quit: t('tray.quit'),
      hiddenTitle: t('tray.hiddenTitle'),
      hiddenBody: t('tray.hiddenBody'),
    })
  }, [language, t])

  useEffect(
    () =>
      api.on('tray:connect', ({ hostId }) => {
        void useTabsStore.getState().openHost(hostId)
      }),
    [],
  )
}
