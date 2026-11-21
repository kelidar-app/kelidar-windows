import { z } from 'zod'
import type { IpcError } from './errors'
import { groupSaveRequestSchema, groupViewSchema } from './groups'
import type { HostOs } from './host-extras'
import { hostSaveRequestSchema, hostViewSchema, keyFileInfoSchema } from './hosts'
import { importApplyRequestSchema, importApplyResponseSchema, importScanSchema } from './importers'
import {
  agentStatusSchema,
  identitySaveRequestSchema,
  identityViewSchema,
  keyGenerateRequestSchema,
  keyImportRequestSchema,
  keyUpgradePlanSchema,
  keyUpgradePrepareSchema,
  keyUpgradeRunSchema,
  keyViewSchema,
} from './keychain'
import type { AnyChannel, IpcChannel } from './ipc-channels'
import type { IpcEvent } from './ipc-events'
import { idSchema } from './records'
import {
  knownHostForgetSchema,
  promptAnswerSchema,
  sessionAckSchema,
  sessionDuplicateSchema,
  sessionIdSchema,
  sessionInputSchema,
  sessionOpenRequestSchema,
  sessionOpenResponseSchema,
  sessionResizeSchema,
  type PromptRequest,
  type SessionDataEvent,
  type SessionStateEvent,
} from './session'
import {
  backupInfoSchema,
  backupNameSchema,
  exportRequestSchema,
  exportResponseSchema,
  importPickResponseSchema,
  importRequestSchema,
  importSummarySchema,
  masterPasswordRequestSchema,
  secretCopyRequestSchema,
  secretCopyResponseSchema,
  typedPasswordSchema,
  vaultStatusSchema,
  type VaultStatus,
} from './security'
import { uiSettingsPatchSchema, uiSettingsSchema } from './settings'
import { trayLabelsSchema } from './tray'
import {
  tunnelIdSchema,
  tunnelSaveRequestSchema,
  tunnelViewSchema,
  type TunnelView,
} from './tunnels'
import { bookmarksSchema } from './remote-path'
import { shellIntegrationRequestSchema, shellIntegrationResponseSchema } from './shell-integration'
import {
  droppedFilesSchema,
  editActionSchema,
  editOpenRequestSchema,
  editViewSchema,
  filesDragOutSchema,
  localFileSchema,
  sftpChmodRequestSchema,
  sftpListRequestSchema,
  sftpListResponseSchema,
  sftpPathRequestSchema,
  sftpRenameRequestSchema,
  sftpStatResponseSchema,
  transferDownloadRequestSchema,
  transferIdSchema,
  transferUploadRequestSchema,
  transferViewSchema,
  type EditView,
  type LocalFile,
  type TransferView,
} from './sftp'
import { updateStatusSchema, type UpdateStatus } from './updates'

/**
 * The single IPC contract between renderer and main. Every channel is listed
 * in ipc-channels.ts and described here: the request main accepts and the
 * response it returns. Main parses each request with `request` and passes
 * each response through `response`, which strips unknown fields.
 */
const noPayload = z.undefined()
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/)

const byId = z.strictObject({ id: idSchema })

export const ipcContract = {
  /** Which agents run and how many keys they offer. Never the keys. */
  'agent:status': {
    request: noPayload,
    response: agentStatusSchema,
  },
  'app:getVersion': {
    request: noPayload,
    response: z.object({ version: z.string() }),
  },
  /** A Windows notification; the renderer writes the text in the user's language. */
  'app:notify': {
    request: z.strictObject({
      title: z.string().min(1).max(120),
      body: z.string().max(300),
    }),
    response: z.undefined(),
  },
  /** A link Ctrl+clicked in a terminal. Main opens http and https links only. */
  'app:openExternal': {
    request: z.strictObject({ url: z.string().max(2048) }),
    response: z.undefined(),
  },
  /** Terminal paste: the user's clipboard text, read in main on request. */
  'clipboard:readText': {
    request: noPayload,
    response: z.object({ text: z.string() }),
  },
  /** Terminal copy-on-select. Never used for secrets: main copies those itself. */
  'clipboard:writeText': {
    request: z.strictObject({ text: z.string().max(10_000_000) }),
    response: z.undefined(),
  },
  /** Manual backup: main asks where to save, then writes the encrypted file. */
  'data:export': {
    request: exportRequestSchema,
    response: exportResponseSchema,
  },
  /** Import, step 1: main shows the open dialog and checks the file. */
  'data:importPick': {
    request: noPayload,
    response: importPickResponseSchema,
  },
  /** Import, step 2: the file's password; its records are merged into the vault. */
  'data:import': {
    request: importRequestSchema,
    response: importSummarySchema,
  },
  /** Main's open dialog: files to upload, as tokens. Empty when the user cancels. */
  'files:pickUpload': {
    request: noPayload,
    response: z.array(localFileSchema),
  },
  /**
   * "Edit with the default app": main downloads the file to a private folder,
   * opens it in the user's editor and uploads every save. Progress arrives
   * as edit:update events.
   */
  'edit:open': {
    request: editOpenRequestSchema,
    response: editViewSchema,
  },
  'edit:list': {
    request: noPayload,
    response: z.array(editViewSchema),
  },
  /** Opens the local copy in the editor again. */
  'edit:reopen': {
    request: editActionSchema,
    response: z.undefined(),
  },
  /** After a conflict: upload the local copy over the server's changed file. */
  'edit:upload': {
    request: editActionSchema,
    response: z.undefined(),
  },
  /** Stops uploading saves and deletes the local copy. */
  'edit:stop': {
    request: editActionSchema,
    response: z.undefined(),
  },
  /**
   * Dragging files out of the panel: main downloads them to a private
   * folder, then starts the Windows drag. Resolves when the drag ends.
   */
  'files:dragOut': {
    request: filesDragOutSchema,
    response: z.undefined(),
  },
  /** Preload only: files dropped on the window, as tokens. */
  'files:grantDropped': {
    request: droppedFilesSchema,
    response: z.array(localFileSchema),
  },
  'groups:list': {
    request: noPayload,
    response: z.array(groupViewSchema),
  },
  'groups:save': {
    request: groupSaveRequestSchema,
    response: groupViewSchema,
  },
  /** Drag and drop: a group into another group, or to the top level (no parentId). */
  'groups:move': {
    request: z.strictObject({ id: idSchema, parentId: idSchema.optional() }),
    response: groupViewSchema,
  },
  /** Its hosts and subgroups move up to the deleted group's parent. */
  'groups:delete': {
    request: z.strictObject({ id: idSchema }),
    response: z.undefined(),
  },
  'hosts:list': {
    request: noPayload,
    response: z.array(hostViewSchema),
  },
  'hosts:save': {
    request: hostSaveRequestSchema,
    response: hostViewSchema,
  },
  'hosts:delete': {
    request: z.strictObject({ id: idSchema }),
    response: z.undefined(),
  },
  /** Drag and drop: a host into a group, or out of any group (no groupId). */
  'hosts:move': {
    request: z.strictObject({ id: idSchema, groupId: idSchema.optional() }),
    response: hostViewSchema,
  },
  /** The files panel's saved folders for a host, in order. */
  'hosts:setBookmarks': {
    request: z.strictObject({ id: idSchema, bookmarks: bookmarksSchema }),
    response: hostViewSchema,
  },
  'hosts:setFavorite': {
    request: z.strictObject({ id: idSchema, favorite: z.boolean() }),
    response: hostViewSchema,
  },
  /** Opens a file dialog in main. null when the user cancels. */
  'hosts:pickKeyFile': {
    request: noPayload,
    response: keyFileInfoSchema.nullable(),
  },
  /** Upgrade to key login, step 1: the key and the exact command, nothing run yet. */
  'hosts:upgradePrepare': {
    request: keyUpgradePrepareSchema,
    response: keyUpgradePlanSchema,
  },
  /** Step 2: install the key with the shown command, test it, switch the host to it. */
  'hosts:upgradeRun': {
    request: keyUpgradeRunSchema,
    response: hostViewSchema,
  },
  /** Reads ~/.ssh/config and PuTTY's saved sessions; a preview, never a key or password. */
  'import:scan': {
    request: noPayload,
    response: importScanSchema,
  },
  /** Saves the chosen rows of a scan as hosts. */
  'import:apply': {
    request: importApplyRequestSchema,
    response: importApplyResponseSchema,
  },
  'identities:list': {
    request: noPayload,
    response: z.array(identityViewSchema),
  },
  'identities:save': {
    request: identitySaveRequestSchema,
    response: identityViewSchema,
  },
  /** Refused while a host or group uses the identity. */
  'identities:delete': {
    request: byId,
    response: z.undefined(),
  },
  'keys:list': {
    request: noPayload,
    response: z.array(keyViewSchema),
  },
  'keys:generate': {
    request: keyGenerateRequestSchema,
    response: keyViewSchema,
  },
  /** A file chosen with hosts:pickKeyFile joins the Keychain. */
  'keys:import': {
    request: keyImportRequestSchema,
    response: keyViewSchema,
  },
  'keys:rename': {
    request: z.strictObject({ id: idSchema, name: z.string().trim().min(1).max(200) }),
    response: keyViewSchema,
  },
  /** Refused while a host or identity uses the key. */
  'keys:delete': {
    request: byId,
    response: z.undefined(),
  },
  /** Removes the trusted server key for an address and port (after a changed-key warning). */
  'knownHosts:forget': {
    request: knownHostForgetSchema,
    response: z.undefined(),
  },
  'prompt:answer': {
    request: promptAnswerSchema,
    response: z.undefined(),
  },
  /** Main puts a saved password on the clipboard and clears it later. The value never comes here. */
  'secret:copy': {
    request: secretCopyRequestSchema,
    response: secretCopyResponseSchema,
  },
  /** Starts connecting and returns at once; progress arrives as session:state events. */
  'session:open': {
    request: sessionOpenRequestSchema,
    response: sessionOpenResponseSchema,
  },
  'session:input': {
    request: sessionInputSchema,
    response: z.undefined(),
  },
  'session:resize': {
    request: sessionResizeSchema,
    response: z.undefined(),
  },
  'session:ack': {
    request: sessionAckSchema,
    response: z.undefined(),
  },
  'session:close': {
    request: sessionIdSchema,
    response: z.undefined(),
  },
  /** A new tab on the same connection: a new channel, no new sign-in. */
  'session:duplicate': {
    request: sessionDuplicateSchema,
    response: sessionOpenResponseSchema,
  },
  /**
   * The user pressed the sudo hotkey: main types the session's sign-in password,
   * only while a sudo password prompt is showing. The password never comes here.
   */
  'session:fillSudo': {
    request: sessionIdSchema,
    response: z.undefined(),
  },
  /** While reconnecting: try now instead of waiting for the next attempt. */
  'session:reconnectNow': {
    request: sessionIdSchema,
    response: z.undefined(),
  },
  /** A folder on the server of a tab's connection (its home folder without a path). */
  'sftp:list': {
    request: sftpListRequestSchema,
    response: sftpListResponseSchema,
  },
  'sftp:stat': {
    request: sftpPathRequestSchema,
    response: sftpStatResponseSchema,
  },
  /** Fails with SFTP_EXISTS when something has that name already. */
  'sftp:mkdir': {
    request: sftpPathRequestSchema,
    response: z.undefined(),
  },
  /** Never replaces: fails with SFTP_EXISTS when the new name is taken. */
  'sftp:rename': {
    request: sftpRenameRequestSchema,
    response: z.undefined(),
  },
  /** A file, a symlink (not its target) or a folder with everything in it. */
  'sftp:delete': {
    request: sftpPathRequestSchema,
    response: z.undefined(),
  },
  'sftp:chmod': {
    request: sftpChmodRequestSchema,
    response: z.undefined(),
  },
  /**
   * "Add to ~/.bashrc": appends the folder-reporting lines shown to the user
   * (shell-integration.ts), once. Nothing runs on the server.
   */
  'shell:integrate': {
    request: shellIntegrationRequestSchema,
    response: shellIntegrationResponseSchema,
  },
  'settings:get': {
    request: noPayload,
    response: uiSettingsSchema,
  },
  'settings:update': {
    request: uiSettingsPatchSchema,
    response: uiSettingsSchema,
  },
  /** Saved tunnels with their live state. */
  'tunnels:list': {
    request: noPayload,
    response: z.array(tunnelViewSchema),
  },
  /** A running tunnel starts again with the new settings. */
  'tunnels:save': {
    request: tunnelSaveRequestSchema,
    response: tunnelViewSchema,
  },
  'tunnels:delete': {
    request: tunnelIdSchema,
    response: z.undefined(),
  },
  /** Resolves once started or failed; status error and a code say why it could not. */
  'tunnels:start': {
    request: tunnelIdSchema,
    response: tunnelViewSchema,
  },
  'tunnels:stop': {
    request: tunnelIdSchema,
    response: tunnelViewSchema,
  },
  /** The tray menu's words in the user's language. */
  'tray:labels': {
    request: trayLabelsSchema,
    response: z.undefined(),
  },
  /** Queues files chosen earlier (tokens) for upload; progress arrives as transfer:update. */
  'transfer:upload': {
    request: transferUploadRequestSchema,
    response: z.array(transferViewSchema),
  },
  /** Main asks where to save, then queues the downloads. Empty when the user cancels. */
  'transfer:download': {
    request: transferDownloadRequestSchema,
    response: z.array(transferViewSchema),
  },
  'transfer:list': {
    request: noPayload,
    response: z.array(transferViewSchema),
  },
  'transfer:cancel': {
    request: transferIdSchema,
    response: z.undefined(),
  },
  /** A failed or cancelled transfer starts again from the beginning. */
  'transfer:retry': {
    request: transferIdSchema,
    response: z.undefined(),
  },
  /** Removes finished transfers from the list. */
  'transfer:clear': {
    request: noPayload,
    response: z.undefined(),
  },
  /** Shows a finished download in File Explorer. */
  'transfer:reveal': {
    request: transferIdSchema,
    response: z.undefined(),
  },
  'update:status': {
    request: noPayload,
    response: updateStatusSchema,
  },
  /** Checks GitHub Releases now; a new version downloads in the background. */
  'update:check': {
    request: noPayload,
    response: updateStatusSchema,
  },
  /** "Restart to update": quits, installs the downloaded version and starts it. */
  'update:install': {
    request: noPayload,
    response: z.undefined(),
  },
  'vault:status': {
    request: noPayload,
    response: vaultStatusSchema,
  },
  'vault:unlock': {
    request: z.strictObject({ password: typedPasswordSchema }),
    response: vaultStatusSchema,
  },
  /** Only with a master password; otherwise nothing happens. */
  'vault:lock': {
    request: noPayload,
    response: vaultStatusSchema,
  },
  'vault:setMasterPassword': {
    request: masterPasswordRequestSchema,
    response: vaultStatusSchema,
  },
  /** The automatic backups, newest first. */
  'vault:backups': {
    request: noPayload,
    response: z.array(backupInfoSchema),
  },
  /** Puts an automatic backup in place of the vault (the current one is kept as a backup). */
  'vault:restore': {
    request: z.strictObject({ name: backupNameSchema }),
    response: vaultStatusSchema,
  },
  'window:setTitleBarOverlay': {
    request: z.strictObject({ color: hexColor, symbolColor: hexColor }),
    response: z.undefined(),
  },
} as const satisfies Record<AnyChannel, { request: z.ZodType; response: z.ZodType }>

export type IpcContract = typeof ipcContract
export type IpcRequest<C extends AnyChannel> = z.input<IpcContract[C]['request']>
export type IpcParsedRequest<C extends AnyChannel> = z.output<IpcContract[C]['request']>
export type IpcResponse<C extends AnyChannel> = z.output<IpcContract[C]['response']>

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

/** Arguments after the channel name: none for channels without a payload. */
export type IpcInvokeArgs<C extends IpcChannel> =
  undefined extends IpcRequest<C> ? [] : [payload: IpcRequest<C>]

/** Payloads of the events main pushes to the renderer. Main is trusted, so these are types only. */
export interface IpcEventPayloads {
  'session:data': SessionDataEvent
  'session:state': SessionStateEvent
  /** A sudo password prompt appeared or went away; canFill: a saved password exists. */
  'session:sudo': { sessionId: string; prompt: boolean; canFill: boolean }
  'prompt:request': PromptRequest
  'prompt:cancel': { promptId: string }
  /** The vault was locked, unlocked, restored or failed. */
  'vault:state': VaultStatus
  /** A host's system was read after its first connection. */
  'host:os': { hostId: string; os: HostOs }
  /** Update checks, download progress, and "ready to install". */
  'update:status': UpdateStatus
  /** A transfer was queued, made progress or finished. */
  'transfer:update': TransferView
  /** A file open in a local editor was saved, uploaded, or stopped. */
  'edit:update': EditView
  /** A tunnel started, stopped, failed, or its connections changed. */
  'tunnel:state': TunnelView
  /** A recent host was picked in the tray menu: open a tab for it. */
  'tray:connect': { hostId: string }
}
export type IpcEventPayload<E extends IpcEvent> = IpcEventPayloads[E]

/** The one object the preload exposes to the renderer as `window.api`. */
export interface RendererApi {
  invoke<C extends IpcChannel>(
    channel: C,
    ...args: IpcInvokeArgs<C>
  ): Promise<IpcResult<IpcResponse<C>>>
  /** Subscribes to an event from main. Returns the unsubscribe function. */
  on<E extends IpcEvent>(event: E, listener: (payload: IpcEventPayload<E>) => void): () => void
  /**
   * Files dropped on the window (from a drop event's dataTransfer): main
   * hands back a token per file to upload. Page code never sees their paths.
   */
  grantDroppedFiles(files: readonly File[]): Promise<IpcResult<LocalFile[]>>
}
