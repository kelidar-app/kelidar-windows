import type { DragEvent } from 'react'

/** True when the drag carries files from File Explorer (not text or a tab). */
export function draggingFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes('Files')
}
