import { Cable, CircleAlert, ExternalLink, LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tunnelWebUrl, type TunnelView } from '@shared/tunnels'
import { SHORTCUTS } from '@renderer/app/shortcuts'
import { Button } from '@renderer/components/ui/button'
import { Dialog } from '@renderer/components/ui/dialog'
import { api } from '@renderer/lib/api'
import { cn } from '@renderer/lib/cn'
import { useHostsStore } from '@renderer/stores/hosts'
import { useTunnelsStore } from '@renderer/stores/tunnels'
import { useTunnelText } from './tunnel-text'

/** The on/off switch of a tunnel. */
export function TunnelSwitch({ tunnel }: { tunnel: TunnelView }) {
  const { t } = useTranslation()
  const toggle = useTunnelsStore((state) => state.toggle)
  const on = tunnel.status !== 'off' && tunnel.status !== 'error'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={t('tunnels.switch', { name: tunnel.name })}
      data-tunnel-switch={tunnel.id}
      onClick={() => {
        void toggle(tunnel.id, !on)
      }}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        on ? 'bg-primary' : 'bg-muted-foreground/40',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'inline-block size-4 rounded-full bg-white shadow transition-transform',
          on ? 'translate-x-4 rtl:-translate-x-4' : 'translate-x-0.5 rtl:-translate-x-0.5',
        )}
      />
    </button>
  )
}

export function TunnelStatusText({ tunnel }: { tunnel: TunnelView }) {
  const { t } = useTranslation()
  const busy = tunnel.status === 'starting' || tunnel.status === 'reconnecting'
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs',
        tunnel.status === 'on' && 'text-primary',
        tunnel.status === 'error' && 'text-destructive',
        busy && 'text-amber-600 dark:text-amber-400',
        tunnel.status === 'off' && 'text-muted-foreground',
      )}
    >
      {busy && <LoaderCircle aria-hidden className="size-3 animate-spin" />}
      {t(`tunnels.status.${tunnel.status}`)}
      {tunnel.status === 'on' &&
        tunnel.connections > 0 &&
        ` · ${t('tunnels.connections', { count: tunnel.connections })}`}
    </span>
  )
}

function TunnelRow({ tunnel }: { tunnel: TunnelView }) {
  const { t } = useTranslation()
  const describe = useTunnelText()
  const openForm = useTunnelsStore((state) => state.openForm)
  const [confirm, setConfirm] = useState(false)
  const remove = useTunnelsStore((state) => state.remove)
  const webUrl = tunnelWebUrl(tunnel)
  return (
    <li
      data-tunnel={tunnel.id}
      data-tunnel-status={tunnel.status}
      className="flex flex-col gap-2 px-4 py-3"
    >
      <div className="flex items-center gap-3">
        <TunnelSwitch tunnel={tunnel} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span dir="auto" className="truncate text-sm font-medium">
            {tunnel.name}
          </span>
          <span dir="auto" className="truncate text-xs text-muted-foreground">
            {describe(tunnel)}
          </span>
        </div>
        <TunnelStatusText tunnel={tunnel} />
        {webUrl !== null && tunnel.status === 'on' && (
          <Button
            size="sm"
            variant="outline"
            data-open-browser=""
            title={webUrl}
            onClick={() => {
              void api.invoke('app:openExternal', { url: webUrl })
            }}
          >
            <ExternalLink aria-hidden />
            {t('tunnels.openBrowser')}
          </Button>
        )}
        {tunnel.autoStart && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {t('tunnels.autoStartBadge')}
          </span>
        )}
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('tunnels.edit', { name: tunnel.name })}
          title={t('common.edit')}
          onClick={() => {
            openForm({ mode: 'edit', tunnel })
          }}
        >
          <Pencil aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('tunnels.delete', { name: tunnel.name })}
          title={t('common.delete')}
          onClick={() => {
            setConfirm(true)
          }}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
      {tunnel.error !== undefined && (
        <p
          role={tunnel.status === 'error' ? 'alert' : 'status'}
          className={cn(
            'flex items-start gap-2 rounded-md px-3 py-2 text-xs',
            tunnel.status === 'error'
              ? 'bg-destructive/10 text-destructive'
              : 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
          )}
        >
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>{t(`errors.${tunnel.error}`)}</span>
        </p>
      )}
      <Dialog
        open={confirm}
        role="alertdialog"
        onClose={() => {
          setConfirm(false)
        }}
        title={t('tunnels.deleteTitle', { name: tunnel.name })}
        description={t('tunnels.deleteBody')}
        footer={
          <>
            <Button
              variant="outline"
              autoFocus
              data-autofocus
              onClick={() => {
                setConfirm(false)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                setConfirm(false)
                void remove(tunnel.id)
              }}
            >
              {t('common.delete')}
            </Button>
          </>
        }
      />
    </li>
  )
}

/** Saved tunnels with their switches; Home section "Tunnels". */
export function TunnelsView() {
  const { t } = useTranslation()
  const tunnels = useTunnelsStore((state) => state.tunnels)
  const error = useTunnelsStore((state) => state.error)
  const load = useTunnelsStore((state) => state.load)
  const openForm = useTunnelsStore((state) => state.openForm)
  const loadHosts = useHostsStore((state) => state.load)
  const hostsLoaded = useHostsStore((state) => state.loaded)
  useEffect(() => {
    void load()
    if (!hostsLoaded) void loadHosts()
  }, [load, loadHosts, hostsLoaded])

  return (
    <section className="flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-xl font-semibold">{t('tunnels.title')}</h1>
          <Button
            aria-keyshortcuts={SHORTCUTS.newTunnel.aria}
            title={t('nav.withShortcut', {
              label: t('tunnels.new'),
              shortcut: SHORTCUTS.newTunnel.label,
            })}
            onClick={() => {
              openForm({ mode: 'new' })
            }}
          >
            <Plus aria-hidden />
            {t('tunnels.new')}
          </Button>
        </div>
        {error !== null && (
          <p
            role="alert"
            className="rounded-md border border-destructive px-3 py-2 text-sm text-destructive"
          >
            {t(`errors.${error}`)}
          </p>
        )}
        {tunnels.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-12 text-center">
            <Cable aria-hidden className="size-8 text-muted-foreground" />
            <p className="text-sm font-medium">{t('tunnels.emptyTitle')}</p>
            <p className="max-w-md text-sm text-muted-foreground">{t('tunnels.emptyBody')}</p>
          </div>
        ) : (
          <ul
            aria-label={t('tunnels.title')}
            className="divide-y divide-border rounded-lg border border-border bg-card"
          >
            {tunnels.map((tunnel) => (
              <TunnelRow key={tunnel.id} tunnel={tunnel} />
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
