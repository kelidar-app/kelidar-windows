import { Database, Globe, Share2 } from 'lucide-react'
import { useState, type SyntheticEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ErrorCode } from '@shared/errors'
import {
  DATABASE_PORTS,
  LOOPBACK,
  tunnelHostSchema,
  type DatabasePreset,
  type TunnelPreset,
  type TunnelType,
} from '@shared/tunnels'
import { ChoiceGroup } from '@renderer/components/ui/choice-group'
import { Dialog } from '@renderer/components/ui/dialog'
import { Field } from '@renderer/components/ui/field'
import { FormError } from '@renderer/components/ui/form-dialog'
import { Input } from '@renderer/components/ui/input'
import { Select } from '@renderer/components/ui/select'
import { Button } from '@renderer/components/ui/button'
import { Menu, type MenuAnchor } from '@renderer/components/ui/menu'
import { useHostsStore } from '@renderer/stores/hosts'
import { useTunnelsStore, type TunnelForm as FormState } from '@renderer/stores/tunnels'
import { hostPort } from './tunnel-text'
import { parsePort, presetDraft, PRESET_TYPE, type TunnelDraft } from './tunnel-draft'
import { TunnelPath } from './TunnelPath'

const DEFAULT_PORT: Record<TunnelType, string> = { local: '', remote: '', dynamic: '1080' }

function draftFrom(form: Exclude<FormState, { mode: 'closed' }>, firstHost: string): TunnelDraft {
  if (form.mode === 'edit') {
    const tunnel = form.tunnel
    return {
      name: tunnel.name,
      hostId: tunnel.hostId,
      type: tunnel.type,
      shared: tunnel.bindHost !== LOOPBACK && tunnel.bindHost !== 'localhost',
      bindPort: String(tunnel.bindPort),
      targetHost: tunnel.targetHost ?? '',
      targetPort: tunnel.targetPort === undefined ? '' : String(tunnel.targetPort),
      autoStart: tunnel.autoStart,
      preset: tunnel.preset,
    }
  }
  return {
    name: '',
    hostId: form.hostId ?? firstHost,
    type: 'local',
    shared: false,
    bindPort: '',
    targetHost: 'localhost',
    targetPort: '',
    autoStart: false,
    preset: undefined,
  }
}

export function TunnelFormDialog() {
  const { t } = useTranslation()
  const form = useTunnelsStore((state) => state.form)
  const close = useTunnelsStore((state) => state.closeForm)
  return (
    <Dialog
      open={form.mode !== 'closed'}
      onClose={close}
      title={form.mode === 'edit' ? t('tunnels.form.editTitle') : t('tunnels.form.newTitle')}
      className="w-[min(40rem,calc(100vw-2rem))]"
    >
      {form.mode !== 'closed' && (
        <TunnelFormBody
          key={form.mode === 'edit' ? form.tunnel.id : 'new'}
          form={form}
          onDone={close}
        />
      )}
    </Dialog>
  )
}

function TunnelFormBody({
  form,
  onDone,
}: {
  form: Exclude<FormState, { mode: 'closed' }>
  onDone: () => void
}) {
  const { t } = useTranslation()
  const hosts = useHostsStore((state) => state.hosts)
  const save = useTunnelsStore((state) => state.save)
  const [draft, setDraft] = useState<TunnelDraft>(() => draftFrom(form, hosts[0]?.id ?? ''))
  const [errors, setErrors] = useState<Partial<Record<keyof TunnelDraft, string>>>({})
  const [failed, setFailed] = useState<ErrorCode | null>(null)
  const [busy, setBusy] = useState(false)
  const [databases, setDatabases] = useState<MenuAnchor | null>(null)
  const update = (patch: Partial<TunnelDraft>): void => {
    setDraft((current) => {
      const next = { ...current, ...patch }
      // A preset no longer applies once the tunnel is of another kind.
      if (next.preset !== undefined && PRESET_TYPE[next.preset] !== next.type) {
        next.preset = undefined
      }
      return next
    })
    setErrors({})
  }
  const choose = (preset: TunnelPreset): void => {
    setDraft((current) => presetDraft(preset, current))
    setErrors({})
  }
  const host = hosts.find((item) => item.id === draft.hostId)

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault()
    const found: Partial<Record<keyof TunnelDraft, string>> = {}
    const bindPort = parsePort(draft.bindPort)
    const targetPort = parsePort(draft.targetPort)
    const targetHost = draft.targetHost.trim()
    if (host === undefined) found.hostId = t('tunnels.form.hostMissing')
    if (bindPort === null) found.bindPort = t('tunnels.form.portInvalid')
    if (draft.type !== 'dynamic') {
      if (targetPort === null) found.targetPort = t('tunnels.form.portInvalid')
      if (!tunnelHostSchema.safeParse(targetHost).success) {
        found.targetHost = t('tunnels.form.targetInvalid')
      }
    }
    setErrors(found)
    if (Object.keys(found).length > 0 || bindPort === null || host === undefined) return
    const name =
      draft.name.trim() !== ''
        ? draft.name.trim()
        : draft.preset !== undefined
          ? t(`tunnels.presets.names.${draft.preset}`, { host: host.name })
          : draft.type === 'dynamic'
            ? t('tunnels.form.defaultProxyName', { host: host.name })
            : `${host.name} ${hostPort(targetHost, targetPort ?? 0)}`
    setBusy(true)
    void save({
      ...(form.mode === 'edit' ? { id: form.tunnel.id } : {}),
      name,
      hostId: host.id,
      type: draft.type,
      bindHost: draft.shared ? '0.0.0.0' : LOOPBACK,
      bindPort,
      ...(draft.type === 'dynamic' ? {} : { targetHost, targetPort: targetPort ?? 0 }),
      autoStart: draft.autoStart,
      ...(draft.preset === undefined ? {} : { preset: draft.preset }),
    }).then((result) => {
      setBusy(false)
      if (result.ok) onDone()
      else setFailed(result.code)
    })
  }

  const localSide = draft.type !== 'remote'
  const presetButton = (preset: 'database' | 'web' | 'share', Icon: typeof Globe) => {
    const active =
      preset === 'database'
        ? draft.preset === 'mysql' || draft.preset === 'postgres' || draft.preset === 'redis'
        : draft.preset === preset
    return (
      <Button
        variant="outline"
        size="sm"
        aria-pressed={active}
        data-preset={preset}
        className={active ? 'border-primary bg-primary/10' : undefined}
        onClick={(event) => {
          if (preset === 'database') setDatabases({ element: event.currentTarget })
          else choose(preset)
        }}
      >
        <Icon aria-hidden />
        {t(`tunnels.presets.${preset}`)}
      </Button>
    )
  }
  const databaseEntries = (Object.keys(DATABASE_PORTS) as DatabasePreset[]).map((preset) => ({
    id: preset,
    label: t('tunnels.presets.databaseItem', {
      name: t(`tunnels.presets.engines.${preset}`),
      port: DATABASE_PORTS[preset],
    }),
    onSelect: () => {
      choose(preset)
    },
  }))
  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">{t('tunnels.presets.title')}</span>
        <div role="group" aria-label={t('tunnels.presets.title')} className="flex flex-wrap gap-2">
          {presetButton('database', Database)}
          {presetButton('web', Globe)}
          {presetButton('share', Share2)}
        </div>
        {databases !== null && (
          <Menu
            anchor={databases}
            entries={databaseEntries}
            label={t('tunnels.presets.database')}
            onClose={() => {
              setDatabases(null)
            }}
          />
        )}
      </div>
      <Field label={t('tunnels.form.host')} error={errors.hostId ?? null}>
        {({ id, describedBy, invalid }) => (
          <Select
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            value={draft.hostId}
            onChange={(event) => {
              update({ hostId: event.target.value })
            }}
          >
            {hosts.length === 0 && <option value="">{t('tunnels.form.noHosts')}</option>}
            {hosts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <ChoiceGroup<TunnelType>
        legend={t('tunnels.form.type')}
        value={draft.type}
        choices={[
          { value: 'local', label: t('tunnels.types.local') },
          { value: 'remote', label: t('tunnels.types.remote') },
          { value: 'dynamic', label: t('tunnels.types.dynamic') },
        ]}
        onChange={(type) => {
          update({
            type,
            bindPort: draft.bindPort === '' ? DEFAULT_PORT[type] : draft.bindPort,
            targetHost:
              type === 'remote' && draft.targetHost === 'localhost' ? LOOPBACK : draft.targetHost,
          })
        }}
      />
      <p className="text-sm text-muted-foreground">{t(`tunnels.form.explain.${draft.type}`)}</p>
      <TunnelPath
        type={draft.type}
        bindHost={draft.shared ? '0.0.0.0' : LOOPBACK}
        bindPort={parsePort(draft.bindPort)}
        hostName={host?.name ?? ''}
        targetHost={draft.targetHost.trim()}
        targetPort={parsePort(draft.targetPort)}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={localSide ? t('tunnels.form.localPort') : t('tunnels.form.serverPort')}
          error={errors.bindPort ?? null}
        >
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              inputMode="numeric"
              dir="ltr"
              autoFocus
              data-autofocus
              aria-describedby={describedBy}
              aria-invalid={invalid}
              value={draft.bindPort}
              onChange={(event) => {
                update({ bindPort: event.target.value })
              }}
            />
          )}
        </Field>
        <Field label={t('tunnels.form.name')} hint={t('tunnels.form.nameHint')}>
          {({ id, describedBy }) => (
            <Input
              id={id}
              dir="auto"
              aria-describedby={describedBy}
              value={draft.name}
              onChange={(event) => {
                update({ name: event.target.value })
              }}
            />
          )}
        </Field>
      </div>
      {draft.type !== 'dynamic' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={draft.type === 'local' ? t('tunnels.form.targetHost') : t('tunnels.form.pcHost')}
            hint={
              draft.type === 'local'
                ? t('tunnels.form.targetHostHint')
                : t('tunnels.form.pcHostHint')
            }
            error={errors.targetHost ?? null}
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                dir="ltr"
                spellCheck={false}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                value={draft.targetHost}
                onChange={(event) => {
                  update({ targetHost: event.target.value })
                }}
              />
            )}
          </Field>
          <Field
            label={draft.type === 'local' ? t('tunnels.form.targetPort') : t('tunnels.form.pcPort')}
            error={errors.targetPort ?? null}
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                inputMode="numeric"
                dir="ltr"
                aria-describedby={describedBy}
                aria-invalid={invalid}
                value={draft.targetPort}
                onChange={(event) => {
                  update({ targetPort: event.target.value })
                }}
              />
            )}
          </Field>
        </div>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={draft.shared}
          className="mt-0.5 size-4 accent-primary"
          onChange={(event) => {
            update({ shared: event.target.checked })
          }}
        />
        <span className="flex flex-col gap-0.5">
          <span>{localSide ? t('tunnels.form.shareLocal') : t('tunnels.form.shareRemote')}</span>
          <span className="text-xs text-muted-foreground">
            {localSide ? t('tunnels.form.shareLocalHint') : t('tunnels.form.shareRemoteHint')}
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={draft.autoStart}
          className="mt-0.5 size-4 accent-primary"
          onChange={(event) => {
            update({ autoStart: event.target.checked })
          }}
        />
        <span className="flex flex-col gap-0.5">
          <span>{t('tunnels.form.autoStart')}</span>
          <span className="text-xs text-muted-foreground">{t('tunnels.form.autoStartHint')}</span>
        </span>
      </label>
      <FormError message={failed === null ? undefined : t(`errors.${failed}`)} />
      <div className="flex justify-end gap-2 pb-5">
        <Button variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  )
}
