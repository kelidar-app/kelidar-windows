import { z } from 'zod'
import { ERROR_CODES } from './errors'
import { idSchema } from './records'
import { remotePathSchema } from './remote-path'

export { MAX_REMOTE_PATH, remoteNameSchema, remotePathSchema } from './remote-path'

/**
 * Files on a server (SFTP) and the transfer queue. Remote paths are POSIX
 * paths on the server. Local paths never come from the renderer: main picks
 * them with its own dialogs, or hands out a token for a file the user chose.
 */

/** One listing sends at most this many entries; the rest are counted. */
export const MAX_LIST_ENTRIES = 20_000
/** A recursive delete stops before touching more than this many items. */
export const MAX_DELETE_ITEMS = 50_000
/** Files in one upload or download request. */
export const MAX_FILES_PER_REQUEST = 500
/** Dragging files out of the panel downloads them first; at most this much. */
export const MAX_DRAG_OUT_BYTES = 64 * 1024 * 1024
export const MAX_DRAG_OUT_FILES = 20

export const ENTRY_KINDS = ['file', 'directory', 'symlink', 'other'] as const
export const entryKindSchema = z.enum(ENTRY_KINDS)
export type EntryKind = z.infer<typeof entryKindSchema>

export const fileEntrySchema = z.object({
  name: z.string(),
  kind: entryKindSchema,
  /** For a symlink: what it points to ('missing' when the target is gone). */
  linkTarget: z.enum(['file', 'directory', 'other', 'missing']).optional(),
  size: z.number().min(0),
  /** Last change, in milliseconds since 1970. */
  mtime: z.number(),
  /** Permission bits only (0o7777). */
  mode: z.int().min(0).max(0o7777),
  uid: z.int().min(0).optional(),
  gid: z.int().min(0).optional(),
})
export type FileEntry = z.infer<typeof fileEntrySchema>

export const sftpListRequestSchema = z.strictObject({
  sessionId: idSchema,
  /** The folder to list; the user's home folder when omitted. */
  path: remotePathSchema.optional(),
})

export const sftpListResponseSchema = z.object({
  /** The folder's canonical path (after resolving ~, . and symlinks). */
  path: z.string(),
  entries: z.array(fileEntrySchema),
  /** Entries left out because the folder holds more than MAX_LIST_ENTRIES. */
  omitted: z.int().min(0),
})
export type SftpListResponse = z.infer<typeof sftpListResponseSchema>

export const sftpPathRequestSchema = z.strictObject({
  sessionId: idSchema,
  path: remotePathSchema,
})

export const sftpStatResponseSchema = fileEntrySchema.extend({ path: z.string() })
export type SftpStatResponse = z.infer<typeof sftpStatResponseSchema>

export const sftpRenameRequestSchema = z.strictObject({
  sessionId: idSchema,
  from: remotePathSchema,
  to: remotePathSchema,
})

export const sftpChmodRequestSchema = z.strictObject({
  sessionId: idSchema,
  path: remotePathSchema,
  mode: z.int().min(0).max(0o7777),
})

// --- Local files -----------------------------------------------------------

/** A file on this computer the user chose; the renderer only ever sees the token. */
export const localFileSchema = z.object({
  token: idSchema,
  name: z.string(),
  size: z.number().min(0),
})
export type LocalFile = z.infer<typeof localFileSchema>

// --- Transfers -------------------------------------------------------------

export const TRANSFER_STATES = [
  'queued',
  'running',
  /** The connection dropped; the transfer starts again once it is back. */
  'waiting',
  'done',
  'failed',
  'cancelled',
] as const
export const transferStateSchema = z.enum(TRANSFER_STATES)
export type TransferState = z.infer<typeof transferStateSchema>

export const transferViewSchema = z.object({
  id: idSchema,
  /** The tab that started it (it keeps going while another tab shares the connection). */
  sessionId: idSchema,
  direction: z.enum(['upload', 'download']),
  name: z.string(),
  remotePath: z.string(),
  /** Where a download is saved, for display and "Show in folder". */
  localPath: z.string().optional(),
  state: transferStateSchema,
  bytes: z.number().min(0),
  /** Total size; null while not known yet. */
  size: z.number().min(0).nullable(),
  /** Smoothed speed in bytes per second while running. */
  rate: z.number().min(0),
  error: z.enum(ERROR_CODES).optional(),
  startedAt: z.number().optional(),
  finishedAt: z.number().optional(),
})
export type TransferView = z.infer<typeof transferViewSchema>

export const FINISHED_TRANSFER_STATES: ReadonlySet<TransferState> = new Set([
  'done',
  'failed',
  'cancelled',
])

export const transferUploadRequestSchema = z.strictObject({
  sessionId: idSchema,
  /** The folder on the server to upload into. */
  remoteDir: remotePathSchema,
  files: z.array(idSchema).min(1).max(MAX_FILES_PER_REQUEST),
  /** Replace files of the same name (their permissions are kept). */
  overwrite: z.boolean(),
})

export const transferDownloadRequestSchema = z.strictObject({
  sessionId: idSchema,
  paths: z.array(remotePathSchema).min(1).max(MAX_FILES_PER_REQUEST),
})

export const transferIdSchema = z.strictObject({ id: idSchema })

export const filesDragOutSchema = z.strictObject({
  sessionId: idSchema,
  paths: z.array(remotePathSchema).min(1).max(MAX_DRAG_OUT_FILES),
})

/** Paths of files dropped on the window, from the preload (never from page code). */
export const droppedFilesSchema = z.strictObject({
  paths: z.array(z.string().min(1).max(32_767)).min(1).max(MAX_FILES_PER_REQUEST),
})

// --- Edit with a local app ---------------------------------------------------

/** Files larger than this are downloaded, not opened for editing. */
export const MAX_EDIT_BYTES = 50 * 1024 * 1024

export const EDIT_STATES = [
  /** Opened in the editor; every save is uploaded. */
  'watching',
  'uploading',
  /** The file changed on the server since it was opened: the user decides. */
  'conflict',
  'failed',
  /** Stopped (by the user, or the connection closed); the local copy is gone. */
  'closed',
] as const

export const editViewSchema = z.object({
  id: idSchema,
  sessionId: idSchema,
  name: z.string(),
  remotePath: z.string(),
  state: z.enum(EDIT_STATES),
  /** When the last save reached the server. */
  savedAt: z.number().optional(),
  error: z.enum(ERROR_CODES).optional(),
})
export type EditView = z.infer<typeof editViewSchema>

export const editOpenRequestSchema = z.strictObject({
  sessionId: idSchema,
  path: remotePathSchema,
})

export const editActionSchema = z.strictObject({ id: idSchema })
