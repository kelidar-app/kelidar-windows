import { useTranslation } from 'react-i18next'
import { useSettingsStore } from '@renderer/stores/settings'

function Toggle({
  checked,
  label,
  hint,
  onChange,
}: {
  checked: boolean
  label: string
  hint: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        className="mt-0.5 size-4 accent-primary"
        onChange={(event) => {
          onChange(event.target.checked)
        }}
      />
      <span className="flex flex-col gap-0.5">
        <span>{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  )
}

export function FilesSettings() {
  const { t } = useTranslation()
  const settings = useSettingsStore((state) => state.settings)
  const update = useSettingsStore((state) => state.update)
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-sm font-semibold text-muted-foreground">{t('settings.files')}</h2>
      <Toggle
        checked={settings.notifyTransfers}
        label={t('settings.notifyTransfers')}
        hint={t('settings.notifyTransfersHint')}
        onChange={(notifyTransfers) => void update({ notifyTransfers })}
      />
      <Toggle
        checked={settings.filesShowHidden}
        label={t('settings.filesShowHidden')}
        hint={t('settings.filesShowHiddenHint')}
        onChange={(filesShowHidden) => void update({ filesShowHidden })}
      />
    </div>
  )
}
