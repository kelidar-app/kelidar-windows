import { z } from 'zod'

/**
 * The tray menu's words. Main has no translations, so the renderer sends
 * them in the user's language (and again when the language changes);
 * English stands in until then.
 */
const label = z.string().min(1).max(120)

export const trayLabelsSchema = z.strictObject({
  open: label,
  recent: label,
  noRecent: label,
  tunnels: label,
  noTunnels: label,
  reconnecting: label,
  failed: label,
  locked: label,
  lock: label,
  quit: label,
  /** Shown once when closing the window leaves Kelidar running in the tray. */
  hiddenTitle: label,
  hiddenBody: z.string().min(1).max(300),
})
export type TrayLabels = z.infer<typeof trayLabelsSchema>
