import { useTranslation } from 'react-i18next'
import type { TunnelView } from '@shared/tunnels'

/** host:port, with brackets around an IPv6 address. */
export function hostPort(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${String(port)}` : `${host}:${String(port)}`
}

/** A tunnel in one plain sentence: where it listens and where it leads. */
export function useTunnelText(): (tunnel: TunnelView) => string {
  const { t } = useTranslation()
  return (tunnel) => {
    const bind = hostPort(tunnel.bindHost, tunnel.bindPort)
    const target = hostPort(tunnel.targetHost ?? '', tunnel.targetPort ?? 0)
    switch (tunnel.type) {
      case 'local':
        return t('tunnels.describe.local', { bind, target, host: tunnel.hostName })
      case 'remote':
        return t('tunnels.describe.remote', { bind, target, host: tunnel.hostName })
      case 'dynamic':
        return t('tunnels.describe.dynamic', { bind, host: tunnel.hostName })
    }
  }
}
