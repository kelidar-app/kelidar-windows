import path from 'node:path'
import {
  INTEGRATION_BEGIN,
  integrationSnippet,
  SHELL_RC,
  type Shell,
  type ShellIntegrationResponse,
} from '@shared/shell-integration'
import type { RemoteFs } from './remote-fs'

/** Startup files bigger than this are left alone. */
const MAX_RC_BYTES = 1024 * 1024

/**
 * Adds the folder-reporting lines to ~/.bashrc or ~/.zshrc, once: when the
 * marker is already there nothing is written. Only appends; the rest of the
 * file is never rewritten.
 */
export async function addShellIntegration(
  fs: RemoteFs,
  shell: Shell,
): Promise<ShellIntegrationResponse> {
  const home = await fs.realpath('.')
  const file = path.posix.join(home, SHELL_RC[shell])
  const current = await fs.readText(file, MAX_RC_BYTES)
  if (current?.includes(INTEGRATION_BEGIN) === true) return { status: 'present', file }
  const size = current === null ? 0 : Buffer.byteLength(current, 'utf8')
  const separator = current === null || current === '' || current.endsWith('\n') ? '' : '\n'
  await fs.appendText(file, `${separator}\n${integrationSnippet(shell)}\n`, size)
  return { status: 'added', file }
}
