import { DATABASE_PORTS, LOOPBACK, type TunnelPreset, type TunnelType } from '@shared/tunnels'

/** What the form edits, as typed (ports as text until saved). */
export interface TunnelDraft {
  name: string
  hostId: string
  type: TunnelType
  /** Only this computer (127.0.0.1) or other computers too (0.0.0.0). */
  shared: boolean
  bindPort: string
  targetHost: string
  targetPort: string
  autoStart: boolean
  /** The preset it was made from; kept while the type matches. */
  preset: TunnelPreset | undefined
}

/** What each preset fills in. Ports here are the usual ones; any can be changed. */
export function presetDraft(preset: TunnelPreset, current: TunnelDraft): TunnelDraft {
  const base = { ...current, preset, name: '' }
  if (preset === 'web') {
    return { ...base, type: 'local', targetHost: 'localhost', targetPort: '8080', bindPort: '8080' }
  }
  if (preset === 'share') {
    return { ...base, type: 'remote', bindPort: '8080', targetHost: LOOPBACK, targetPort: '3000' }
  }
  const port = String(DATABASE_PORTS[preset])
  return { ...base, type: 'local', targetHost: 'localhost', targetPort: port, bindPort: port }
}

export const PRESET_TYPE: Record<TunnelPreset, TunnelType> = {
  mysql: 'local',
  postgres: 'local',
  redis: 'local',
  web: 'local',
  share: 'remote',
}

/** A port typed in the form, or null when it is not one. */
export const parsePort = (text: string): number | null => {
  const value = Number(text.trim())
  return Number.isInteger(value) && value >= 1 && value <= 65_535 ? value : null
}
