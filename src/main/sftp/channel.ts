import type { SFTPWrapper } from 'ssh2'
import { AppError } from '../ipc/app-error'
import { mapSftpError } from './errors'

interface ChannelState {
  closed: boolean
  /** Rejecters of requests still waiting for an answer. */
  pending: Set<(error: AppError) => void>
}

const channels = new WeakMap<SFTPWrapper, ChannelState>()

/**
 * Watches an SFTP channel so that no request waits forever: once it closes,
 * requests in flight and every later one fail with SSH_CONNECTION_LOST.
 * (ssh2 never answers a request sent on a closed channel.)
 */
export function trackSftp(sftp: SFTPWrapper): void {
  if (channels.has(sftp)) return
  const state: ChannelState = { closed: false, pending: new Set() }
  channels.set(sftp, state)
  const onGone = (): void => {
    state.closed = true
    for (const reject of state.pending) reject(new AppError('SSH_CONNECTION_LOST'))
    state.pending.clear()
  }
  sftp.on('close', onGone)
  sftp.on('end', onGone)
}

export function isSftpOpen(sftp: SFTPWrapper): boolean {
  return channels.get(sftp)?.closed !== true
}

/** Turns one of ssh2's callback calls into a promise with a mapped error. */
export function sftpCall<T>(
  sftp: SFTPWrapper,
  run: (done: (error: Error | undefined | null, value: T) => void) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const state = channels.get(sftp)
    if (state?.closed === true) {
      reject(new AppError('SSH_CONNECTION_LOST'))
      return
    }
    let settled = false
    const gone = (error: AppError): void => {
      if (settled) return
      settled = true
      reject(error)
    }
    state?.pending.add(gone)
    try {
      run((error, value) => {
        state?.pending.delete(gone)
        if (settled) return
        settled = true
        if (error instanceof Error) reject(new AppError(mapSftpError(error), { cause: error }))
        else resolve(value)
      })
    } catch (error) {
      // ssh2 throws when the channel is already closed.
      state?.pending.delete(gone)
      settled = true
      reject(new AppError(mapSftpError(error, 'SSH_CONNECTION_LOST'), { cause: error }))
    }
  })
}
