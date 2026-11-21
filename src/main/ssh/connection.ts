import type { Client } from 'ssh2'
import type { ErrorCode } from '@shared/errors'
import { AppError } from '../ipc/app-error'

export type ConnectionState = 'connecting' | 'ready' | 'reconnecting' | 'closed'

/**
 * The SSH connection behind one or more tabs, for SFTP and tunnels. Main
 * only: the renderer names a session, main finds its connection.
 */
export interface SshConnection {
  readonly id: string
  state(): ConnectionState
  /** The signed-in client while ready; undefined while connecting or reconnecting. */
  client(): Client | undefined
  /** Why the connection closed, when it failed (sign-in refused, host key changed…). */
  error(): ErrorCode | undefined
  /** Called on every state change (a new client after a reconnect is a new 'ready'). */
  watch(listener: (state: ConnectionState) => void): () => void
}

/**
 * Resolves with the client once the connection is ready. Rejects with
 * `closedCode` when it closes first, or OPERATION_CANCELLED on abort.
 */
export function whenReady(
  connection: SshConnection,
  options: { signal?: AbortSignal; closedCode: AppError['code'] },
): Promise<Client> {
  const now = connection.client()
  if (now !== undefined) return Promise.resolve(now)
  if (connection.state() === 'closed') return Promise.reject(new AppError(options.closedCode))
  return new Promise<Client>((resolve, reject) => {
    const signal = options.signal
    const finish = (): void => {
      unwatch()
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      finish()
      reject(new AppError('OPERATION_CANCELLED'))
    }
    const unwatch = connection.watch((state) => {
      const client = connection.client()
      if (state === 'ready' && client !== undefined) {
        finish()
        resolve(client)
      } else if (state === 'closed') {
        finish()
        reject(new AppError(options.closedCode))
      }
    })
    if (signal?.aborted === true) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}
