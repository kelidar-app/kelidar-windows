import { ArrowRight, Globe, Monitor, Server, type LucideIcon } from 'lucide-react'
import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import type { TunnelType } from '@shared/tunnels'
import { hostPort } from './tunnel-text'

interface Node {
  icon: LucideIcon
  title: string
  /** The address and port (always shown in LTR order). */
  address?: string
  note?: string
}

/**
 * The tunnel's path as three (or two) boxes with arrows: where a program
 * connects, the server it goes through, and where it arrives. Updates as
 * the form changes.
 */
export function TunnelPath({
  type,
  bindHost,
  bindPort,
  hostName,
  targetHost,
  targetPort,
}: {
  type: TunnelType
  bindHost: string
  bindPort: number | null
  hostName: string
  targetHost: string
  targetPort: number | null
}) {
  const { t } = useTranslation()
  const port = (value: number | null): string => (value === null ? '…' : String(value))
  const at = (host: string, value: number | null): string =>
    value === null ? `${host === '' ? '…' : host}:…` : hostPort(host === '' ? '…' : host, value)
  const computer: Node = {
    icon: Monitor,
    title: t('tunnels.path.computer'),
  }
  const server: Node = {
    icon: Server,
    title: hostName === '' ? t('tunnels.path.server') : hostName,
  }
  let nodes: Node[]
  if (type === 'local') {
    nodes = [
      { ...computer, address: at(bindHost, bindPort) },
      { ...server, note: t('tunnels.path.through') },
      { icon: Globe, title: t('tunnels.path.target'), address: at(targetHost, targetPort) },
    ]
  } else if (type === 'remote') {
    nodes = [
      { ...server, address: `${bindHost}:${port(bindPort)}`, note: t('tunnels.path.onServer') },
      { ...computer, address: at(targetHost, targetPort) },
    ]
  } else {
    nodes = [
      { ...computer, address: at(bindHost, bindPort), note: 'SOCKS5' },
      { ...server, note: t('tunnels.path.through') },
      { icon: Globe, title: t('tunnels.path.anywhere') },
    ]
  }
  return (
    <figure
      data-tunnel-path={type}
      aria-label={t('tunnels.path.label')}
      className="flex items-stretch gap-2 rounded-lg border border-border bg-muted/50 p-3"
    >
      {nodes.map((node, index) => {
        const Icon = node.icon
        return (
          <Fragment key={index}>
            {index > 0 && (
              <ArrowRight
                aria-hidden
                className="mt-3 size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md bg-card px-2 py-2 text-center shadow-sm">
              <Icon aria-hidden className="size-5 text-primary" />
              <span dir="auto" className="w-full truncate text-xs font-medium">
                {node.title}
              </span>
              {node.address !== undefined && (
                <code dir="ltr" className="w-full truncate font-mono text-xs">
                  {node.address}
                </code>
              )}
              {node.note !== undefined && (
                <span className="text-[11px] text-muted-foreground">{node.note}</span>
              )}
            </div>
          </Fragment>
        )
      })}
    </figure>
  )
}
