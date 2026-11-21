/**
 * Channel names only, with no runtime dependencies, so the sandboxed preload
 * can import it. The schemas for each channel live in ipc.ts.
 */
export const IPC_CHANNELS = [
  'agent:status',
  'app:getVersion',
  'app:notify',
  'app:openExternal',
  'clipboard:readText',
  'clipboard:writeText',
  'data:export',
  'data:importPick',
  'data:import',
  'edit:open',
  'edit:list',
  'edit:reopen',
  'edit:upload',
  'edit:stop',
  'files:pickUpload',
  'files:dragOut',
  'groups:list',
  'groups:save',
  'groups:delete',
  'groups:move',
  'hosts:list',
  'hosts:save',
  'hosts:delete',
  'hosts:setFavorite',
  'hosts:setBookmarks',
  'hosts:move',
  'hosts:pickKeyFile',
  'hosts:upgradePrepare',
  'hosts:upgradeRun',
  'import:scan',
  'import:apply',
  'identities:list',
  'identities:save',
  'identities:delete',
  'keys:list',
  'keys:generate',
  'keys:import',
  'keys:rename',
  'keys:delete',
  'knownHosts:forget',
  'prompt:answer',
  'secret:copy',
  'session:open',
  'session:input',
  'session:resize',
  'session:ack',
  'session:close',
  'session:duplicate',
  'session:reconnectNow',
  'session:fillSudo',
  'sftp:list',
  'sftp:stat',
  'sftp:mkdir',
  'sftp:rename',
  'sftp:delete',
  'sftp:chmod',
  'shell:integrate',
  'settings:get',
  'settings:update',
  'tunnels:list',
  'tunnels:save',
  'tunnels:delete',
  'tunnels:start',
  'tunnels:stop',
  'tray:labels',
  'transfer:upload',
  'transfer:download',
  'transfer:list',
  'transfer:cancel',
  'transfer:retry',
  'transfer:clear',
  'transfer:reveal',
  'update:status',
  'update:check',
  'update:install',
  'vault:status',
  'vault:unlock',
  'vault:lock',
  'vault:setMasterPassword',
  'vault:backups',
  'vault:restore',
  'window:setTitleBarOverlay',
] as const

export type IpcChannel = (typeof IPC_CHANNELS)[number]

/**
 * Channels only the preload calls, never page code: window.api.invoke
 * refuses them. 'files:grantDropped' takes the paths of files the user
 * dropped on the window, which only the preload can read (webUtils).
 */
export const PRELOAD_CHANNELS = ['files:grantDropped'] as const
export type PreloadChannel = (typeof PRELOAD_CHANNELS)[number]

/** Every channel main handles. */
export type AnyChannel = IpcChannel | PreloadChannel

/** A channel page code may invoke (the preload's own channels are not). */
export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && (IPC_CHANNELS as readonly string[]).includes(value)
}
