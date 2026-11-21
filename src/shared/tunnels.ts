import { z } from 'zod'
import { ERROR_CODES } from './errors'
import { idSchema, portSchema, timestampSchema } from './records'

/**
 * Tunnels (port forwarding) over a saved host's connection:
 * - local: a port on this computer reaches targetHost:targetPort as seen from the server;
 * - remote: a port on the server reaches targetHost:targetPort as seen from this computer;
 * - dynamic: a SOCKS5 proxy on this computer; each app says where it wants to go.
 */
export const TUNNEL_TYPES = ['local', 'remote', 'dynamic'] as const
export const tunnelTypeSchema = z.enum(TUNNEL_TYPES)
export type TunnelType = z.infer<typeof tunnelTypeSchema>

/** Ready-made tunnels the form offers (Step 3.6). Kept on the record for "Open in browser". */
export const TUNNEL_PRESETS = ['mysql', 'postgres', 'redis', 'web', 'share'] as const
export const tunnelPresetSchema = z.enum(TUNNEL_PRESETS)
export type TunnelPreset = z.infer<typeof tunnelPresetSchema>

/** A host name, IPv4 or IPv6 address (no brackets), no spaces or URL parts. */
export const tunnelHostSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9._:-]+$/)

export const LOOPBACK = '127.0.0.1'

export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\./.test(host)
}

export const tunnelRecordFields = {
  name: z.string().trim().min(1).max(200),
  hostId: idSchema,
  type: tunnelTypeSchema,
  /** Where the tunnel listens: on this computer (local, dynamic) or on the server (remote). */
  bindHost: tunnelHostSchema,
  bindPort: portSchema,
  /** Where connections go (not for dynamic). */
  targetHost: tunnelHostSchema.optional(),
  targetPort: portSchema.optional(),
  /** Starts when Kelidar starts. */
  autoStart: z.boolean().optional(),
  preset: tunnelPresetSchema.optional(),
}

/** local and remote need a target; dynamic has none. */
function targetMatchesType(value: {
  type: TunnelType
  targetHost?: string | undefined
  targetPort?: number | undefined
}): boolean {
  return value.type === 'dynamic'
    ? value.targetHost === undefined && value.targetPort === undefined
    : value.targetHost !== undefined && value.targetPort !== undefined
}

export const tunnelSaveRequestSchema = z
  .strictObject({ id: idSchema.optional(), ...tunnelRecordFields })
  .refine(targetMatchesType, { message: 'target does not match type' })
export type TunnelSaveRequest = z.input<typeof tunnelSaveRequestSchema>

export const TUNNEL_STATUSES = [
  'off',
  /** Connecting, or binding the port. */
  'starting',
  'on',
  /** The connection dropped; the tunnel comes back with it. */
  'reconnecting',
  'error',
] as const
export const tunnelStatusSchema = z.enum(TUNNEL_STATUSES)
export type TunnelStatus = z.infer<typeof tunnelStatusSchema>

export const tunnelViewSchema = z.object({
  id: idSchema,
  ...tunnelRecordFields,
  autoStart: z.boolean(),
  /** The host's name, for the list. */
  hostName: z.string(),
  status: tunnelStatusSchema,
  /** Why it stopped (status error), or why the last connection through it failed. */
  error: z.enum(ERROR_CODES).optional(),
  /** Connections open through the tunnel right now. */
  connections: z.int().min(0),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})
export type TunnelView = z.infer<typeof tunnelViewSchema>

export const tunnelIdSchema = z.strictObject({ id: idSchema })

/** The database presets and their usual ports. */
export const DATABASE_PORTS = { mysql: 3306, postgres: 5432, redis: 6379 } as const
export type DatabasePreset = keyof typeof DATABASE_PORTS

/** Ports that usually serve a web page, so a local tunnel to them gets "Open in browser". */
export const WEB_PORTS: ReadonlySet<number> = new Set([
  80, 443, 3000, 5000, 5173, 8000, 8080, 8081, 8443, 8888, 9000, 9090,
])
const HTTPS_PORTS: ReadonlySet<number> = new Set([443, 8443])

/**
 * The address to open in a browser for a local tunnel to a web page (the
 * "Web panel" preset, or a usual web port), or null for any other tunnel.
 */
export function tunnelWebUrl(tunnel: {
  type: TunnelType
  preset?: TunnelPreset | undefined
  bindHost: string
  bindPort: number
  targetPort?: number | undefined
}): string | null {
  if (tunnel.type !== 'local') return null
  const port = tunnel.targetPort
  if (tunnel.preset !== 'web' && (port === undefined || !WEB_PORTS.has(port))) return null
  const scheme = port !== undefined && HTTPS_PORTS.has(port) ? 'https' : 'http'
  const any = tunnel.bindHost === '0.0.0.0' || tunnel.bindHost === '::'
  const host = isLoopback(tunnel.bindHost) || any ? 'localhost' : tunnel.bindHost
  const shown = host.includes(':') ? `[${host}]` : host
  return `${scheme}://${shown}:${String(tunnel.bindPort)}/`
}
