import { z } from 'zod'
import { idSchema } from './records'

/**
 * Optional shell integration: a few lines in ~/.bashrc or ~/.zshrc make the
 * shell report its folder after every command (OSC 7, "file://host/path"),
 * so the files panel can follow the terminal. Nothing else changes, and
 * Kelidar adds the lines only when the user clicks "Add".
 */
export const SHELLS = ['bash', 'zsh'] as const
export const shellSchema = z.enum(SHELLS)
export type Shell = z.infer<typeof shellSchema>

export const INTEGRATION_BEGIN = '# >>> kelidar: report the folder to Kelidar (OSC 7) >>>'
export const INTEGRATION_END = '# <<< kelidar <<<'

/** The startup file of each shell, under the home folder. */
export const SHELL_RC: Record<Shell, string> = { bash: '.bashrc', zsh: '.zshrc' }

const BODY: Record<Shell, readonly string[]> = {
  bash: [
    '__kelidar_osc7() { local p="${PWD//\\%/%25}"; printf \'\\033]7;file://%s%s\\033\\\\\' "$HOSTNAME" "${p// /%20}"; }',
    'case ";${PROMPT_COMMAND[*]};" in *";__kelidar_osc7;"*) ;; *) PROMPT_COMMAND="__kelidar_osc7${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;; esac',
  ],
  zsh: [
    '__kelidar_osc7() { local p="${PWD//\\%/%25}"; printf \'\\033]7;file://%s%s\\033\\\\\' "$HOST" "${p// /%20}"; }',
    'autoload -Uz add-zsh-hook && add-zsh-hook precmd __kelidar_osc7',
  ],
}

/** The exact lines added to the shell's startup file. */
export function integrationSnippet(shell: Shell): string {
  return [INTEGRATION_BEGIN, ...BODY[shell], INTEGRATION_END].join('\n')
}

/** Runs the startup file again in the shell that is open now. */
export function reloadCommand(shell: Shell): string {
  return `source ~/${SHELL_RC[shell]}`
}

export const shellIntegrationRequestSchema = z.strictObject({
  sessionId: idSchema,
  shell: shellSchema,
})

export const shellIntegrationResponseSchema = z.object({
  /** added: the lines were appended; present: they were there already. */
  status: z.enum(['added', 'present']),
  /** The file, like /home/me/.bashrc. */
  file: z.string(),
})
export type ShellIntegrationResponse = z.infer<typeof shellIntegrationResponseSchema>

/**
 * The folder from an OSC 7 report ("file://host/home/me/My%20Files"), or
 * null when it is not one. The host part is ignored: it is the server's own
 * name, which need not match the address Kelidar connected to.
 */
export function parseOsc7(data: string): string | null {
  const match = /^file:\/\/[^/]*(\/.*)$/.exec(data.trim())
  const encoded = match?.[1]
  if (encoded === undefined || encoded.length > 4096) return null
  let path: string
  try {
    path = decodeURIComponent(encoded)
  } catch {
    return null
  }
  if (path.includes('\0') || !path.startsWith('/')) return null
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}
