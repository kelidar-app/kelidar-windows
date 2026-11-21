import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  RotateCw,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { FINISHED_TRANSFER_STATES, type TransferView } from '@shared/sftp'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/cn'
import { activeTransfers, useTransfersStore } from '@renderer/stores/transfers'
import { secondsLeft } from './format'
import { useFormatters } from './use-formatters'

function TransferRow({ view }: { view: TransferView }) {
  const { t } = useTranslation()
  const format = useFormatters()
  const { cancel, retry, reveal } = useTransfersStore()
  const finished = FINISHED_TRANSFER_STATES.has(view.state)
  const percent =
    view.size === null || view.size === 0
      ? view.state === 'done'
        ? 100
        : 0
      : Math.min(100, Math.round((view.bytes / view.size) * 100))
  const remaining = view.state === 'running' ? secondsLeft(view.bytes, view.size, view.rate) : null
  const Icon = view.direction === 'upload' ? ArrowUpFromLine : ArrowDownToLine
  const detail =
    view.state === 'running'
      ? [
          view.size === null
            ? format.size(view.bytes)
            : t('files.transfers.progress', {
                done: format.size(view.bytes),
                total: format.size(view.size),
              }),
          ...(view.rate > 0 ? [format.rate(view.rate)] : []),
          ...(remaining === null ? [] : [format.seconds(remaining)]),
        ].join(' · ')
      : view.state === 'failed' && view.error !== undefined
        ? t(`errors.${view.error}`)
        : t(`files.transfers.states.${view.state}`)
  return (
    <li
      data-transfer={view.id}
      data-transfer-state={view.state}
      className="flex flex-col gap-1 px-3 py-2 text-xs"
    >
      <div className="flex items-center gap-2">
        <Icon
          aria-label={t(`files.transfers.${view.direction}`)}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <span dir="auto" className="min-w-0 flex-1 truncate text-sm" title={view.remotePath}>
          {view.name}
        </span>
        {!finished && (
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={t('files.transfers.cancel', { name: view.name })}
            title={t('files.transfers.cancelShort')}
            onClick={() => {
              cancel(view.id)
            }}
          >
            <X aria-hidden />
          </Button>
        )}
        {(view.state === 'failed' || view.state === 'cancelled') && (
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={t('files.transfers.retry', { name: view.name })}
            title={t('files.transfers.retryShort')}
            onClick={() => {
              retry(view.id)
            }}
          >
            <RotateCw aria-hidden />
          </Button>
        )}
        {view.state === 'done' && view.direction === 'download' && (
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={t('files.transfers.reveal', { name: view.name })}
            title={t('files.transfers.revealShort')}
            onClick={() => {
              reveal(view.id)
            }}
          >
            <FolderOpen aria-hidden />
          </Button>
        )}
      </div>
      {!finished && (
        <div
          role="progressbar"
          aria-label={view.name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-1 overflow-hidden rounded bg-muted"
        >
          <div
            className={cn(
              'h-full bg-primary transition-[width]',
              view.state === 'waiting' && 'bg-amber-500',
            )}
            style={{ width: `${String(percent)}%` }}
          />
        </div>
      )}
      <p
        className={cn(
          'truncate text-muted-foreground',
          view.state === 'failed' && 'text-destructive whitespace-normal',
        )}
      >
        {detail}
      </p>
    </li>
  )
}

/** The transfer queue of this window, under the file list. */
export function TransfersList() {
  const { t } = useTranslation()
  const transfers = useTransfersStore((state) => state.transfers)
  const expanded = useTransfersStore((state) => state.expanded)
  const setExpanded = useTransfersStore((state) => state.setExpanded)
  const clearFinished = useTransfersStore((state) => state.clearFinished)
  if (transfers.length === 0) return null
  const active = activeTransfers(transfers).length
  const hasFinished = active < transfers.length
  return (
    <section
      aria-label={t('files.transfers.title')}
      data-transfers=""
      className="flex max-h-[45%] min-h-0 flex-col border-t border-border"
    >
      <div className="flex items-center gap-2 px-2 py-1">
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-1 text-start text-xs font-medium hover:bg-muted"
          onClick={() => {
            setExpanded(!expanded)
          }}
        >
          {expanded ? (
            <ChevronDown aria-hidden className="size-3.5" />
          ) : (
            <ChevronUp aria-hidden className="size-3.5" />
          )}
          <span className="truncate">
            {active > 0
              ? t('files.transfers.active', { count: active })
              : t('files.transfers.title')}
          </span>
        </button>
        {hasFinished && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={clearFinished}>
            {t('files.transfers.clear')}
          </Button>
        )}
      </div>
      {expanded && (
        <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
          {[...transfers].reverse().map((view) => (
            <TransferRow key={view.id} view={view} />
          ))}
        </ul>
      )}
    </section>
  )
}
