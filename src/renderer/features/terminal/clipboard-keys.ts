/** A key press the terminal answers with the clipboard instead of sending it to the server. */
export type ClipboardKey = 'copy' | 'paste'

type KeyPress = Pick<KeyboardEvent, 'type' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>

/**
 * With the setting on, Ctrl+C copies when text is selected (otherwise it stays
 * the interrupt key) and Ctrl+V pastes. Physical keys, so a Persian layout works too.
 */
export function clipboardKey(
  event: KeyPress,
  options: { enabled: boolean; hasSelection: boolean },
): ClipboardKey | null {
  if (!options.enabled || event.type !== 'keydown') return null
  if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return null
  if (event.code === 'KeyC') return options.hasSelection ? 'copy' : null
  if (event.code === 'KeyV') return 'paste'
  return null
}
