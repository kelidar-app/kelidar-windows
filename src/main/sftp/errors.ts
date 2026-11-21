import type { ErrorCode } from '@shared/errors'
import { AppError } from '../ipc/app-error'

/** SFTP status codes (draft-ietf-secsh-filexfer-02), as ssh2 puts them on `error.code`. */
const STATUS = {
  EOF: 1,
  NO_SUCH_FILE: 2,
  PERMISSION_DENIED: 3,
  FAILURE: 4,
  NO_CONNECTION: 6,
  CONNECTION_LOST: 7,
  OP_UNSUPPORTED: 8,
} as const

function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

/**
 * An ssh2 SFTP failure as one error code. Messages are never passed on: they
 * can name paths on the server.
 */
export function mapSftpError(error: unknown, fallback: ErrorCode = 'SFTP_FAILED'): ErrorCode {
  if (error instanceof AppError) return error.code
  const code = codeOf(error)
  if (code === STATUS.NO_SUCH_FILE) return 'SFTP_NOT_FOUND'
  if (code === STATUS.PERMISSION_DENIED) return 'SFTP_PERMISSION_DENIED'
  if (code === STATUS.NO_CONNECTION || code === STATUS.CONNECTION_LOST) {
    return 'SSH_CONNECTION_LOST'
  }
  if (error instanceof Error) {
    // ssh2 says this when the channel or the connection went away mid-request.
    if (
      /no response from server|not connected|channel (is )?(not open|closed)/i.test(error.message)
    ) {
      return 'SSH_CONNECTION_LOST'
    }
    if (/unable to start subsystem|subsystem request failed/i.test(error.message)) {
      return 'SFTP_UNAVAILABLE'
    }
  }
  return fallback
}

/** A failure reading a file on this computer. */
export function mapLocalReadError(error: unknown): ErrorCode {
  if (error instanceof AppError) return error.code
  return codeOf(error) === 'EISDIR' ? 'LOCAL_NOT_A_FILE' : 'LOCAL_FILE_UNREADABLE'
}
