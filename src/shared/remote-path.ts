import { z } from 'zod'

/** Paths on a server: POSIX, absolute. No other shared imports, so records.ts can use it. */
export const MAX_REMOTE_PATH = 4096

/** An absolute path on the server: starts with /, no NUL byte. */
export const remotePathSchema = z
  .string()
  .min(1)
  .max(MAX_REMOTE_PATH)
  .refine((value) => value.startsWith('/') && !value.includes('\0'), 'not an absolute path')

/** One name inside a folder: no slash, not . or .. */
export const remoteNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (value) => !value.includes('/') && !value.includes('\0') && value !== '.' && value !== '..',
    'not a file name',
  )

/** Saved folders per host, for one click in the files panel. */
export const MAX_BOOKMARKS = 50
export const bookmarksSchema = z.array(remotePathSchema).max(MAX_BOOKMARKS)
