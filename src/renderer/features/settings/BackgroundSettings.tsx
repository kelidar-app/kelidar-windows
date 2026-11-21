import { useTranslation } from 'react-i18next'
import { useSettingsStore } from '@renderer/stores/settings'

/** Running in the background: close to tray, and notifications when a connection drops. */
export function BackgroundSettings() {
  const { t } = useTranslation()
  const settings = useSettingsStore((state) => state.settings)
  const update = useSettingsStore((state) => state.update)
  const toggles = [
    {
      key: 'closeToTray',
      checked: settings.closeToTray,
      label: t('settings.closeToTray'),
      hint: t('settings.closeToTrayHint'),
      onChange: (closeToTray: boolean) => void update({ closeToTray }),
    },
    {
      key: 'notifyDisconnects',
      checked: settings.notifyDisconnects,
      label: t('settings.notifyDisconnects'),
      hint: t('settings.notifyDisconnectsHint'),
      onChange: (notifyDisconnects: boolean) => void update({ notifyDisconnects }),
    },
  ]
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-sm font-semibold text-muted-foreground">{t('settings.background')}</h2>
      {toggles.map((toggle) => (
        <label key={toggle.key} className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={toggle.checked}
            className="mt-0.5 size-4 accent-primary"
            onChange={(event) => {
              toggle.onChange(event.target.checked)
            }}
          />
          <span className="flex flex-col gap-0.5">
            <span>{toggle.label}</span>
            <span className="text-xs text-muted-foreground">{toggle.hint}</span>
          </span>
        </label>
      ))}
    </div>
  )
}
