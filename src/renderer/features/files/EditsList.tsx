import { CircleAlert, ExternalLink, FilePen, LoaderCircle, Upload, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { EditView } from '@shared/sftp'
import { Button } from '@renderer/components/ui/button'
import { api } from '@renderer/lib/api'
import { cn } from '@renderer/lib/cn'
import { useEditsStore } from '@renderer/stores/edits'
import { showNotice } from '@renderer/stores/notice'

const run = (channel: 'edit:reopen' | 'edit:upload' | 'edit:stop', id: string): void => {
  void api.invoke(channel, { id }).then((result) => {
    if (!result.ok) showNotice({ kind: 'error', code: result.error.code })
  })
}

function EditRow({ view }: { view: EditView }) {
  const { t, i18n } = useTranslation()
  const time =
    view.savedAt === undefined
      ? undefined
      : new Intl.DateTimeFormat(i18n.language, { timeStyle: 'short' }).format(view.savedAt)
  const status =
    view.state === 'uploading'
      ? t('files.edit.uploading')
      : view.state === 'conflict'
        ? t('files.edit.conflict')
        : view.state === 'failed'
          ? view.error === undefined
            ? t('files.edit.failed')
            : t(`errors.${view.error}`)
          : time === undefined
            ? t('files.edit.watching')
            : t('files.edit.saved', { time })
  const icon = (Icon: typeof X, label: string, onClick: () => void) => (
    <Button
      size="icon"
      variant="ghost"
      className="size-6"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon aria-hidden />
    </Button>
  )
  return (
    <li data-edit={view.id} data-edit-state={view.state} className="flex flex-col gap-1 px-3 py-2">
      <div className="flex items-center gap-2">
        {view.state === 'uploading' ? (
          <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-primary" />
        ) : view.state === 'conflict' || view.state === 'failed' ? (
          <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <FilePen aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span dir="auto" className="min-w-0 flex-1 truncate text-sm" title={view.remotePath}>
          {view.name}
        </span>
        {icon(ExternalLink, t('files.edit.reopen', { name: view.name }), () => {
          run('edit:reopen', view.id)
        })}
        {icon(X, t('files.edit.stop', { name: view.name }), () => {
          run('edit:stop', view.id)
        })}
      </div>
      <p
        role={view.state === 'conflict' || view.state === 'failed' ? 'alert' : undefined}
        className={cn(
          'text-xs text-muted-foreground',
          (view.state === 'conflict' || view.state === 'failed') && 'text-destructive',
        )}
      >
        {status}
      </p>
      {(view.state === 'conflict' || view.state === 'failed') && (
        <Button
          size="sm"
          variant="outline"
          className="h-7 self-start px-2 text-xs"
          onClick={() => {
            run('edit:upload', view.id)
          }}
        >
          <Upload aria-hidden />
          {view.state === 'conflict' ? t('files.edit.uploadMine') : t('files.tryAgain')}
        </Button>
      )}
    </li>
  )
}

/** Files open in a local editor; each save goes to the server. */
export function EditsList() {
  const { t } = useTranslation()
  const edits = useEditsStore((state) => state.edits)
  if (edits.length === 0) return null
  return (
    <section
      aria-label={t('files.edit.title')}
      data-edits=""
      className="flex max-h-[35%] min-h-0 flex-col border-t border-border"
    >
      <h3 className="px-3 pt-2 pb-1 text-xs font-medium">{t('files.edit.title')}</h3>
      <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
        {edits.map((view) => (
          <EditRow key={view.id} view={view} />
        ))}
      </ul>
    </section>
  )
}
