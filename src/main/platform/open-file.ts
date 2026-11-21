import { spawn } from 'node:child_process'
import path from 'node:path'
import { shell } from 'electron'
import { editorFor } from './editor-choice'

/**
 * Opens a local file for editing, never running it. Resolves false when
 * Windows could not open it.
 */
export async function openForEditing(filePath: string): Promise<boolean> {
  if (editorFor(filePath) === 'default') {
    const error = await shell.openPath(filePath)
    if (error === '') return true
  }
  return new Promise<boolean>((resolve) => {
    const notepad = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'notepad.exe')
    const child = spawn(notepad, [filePath], { detached: true, stdio: 'ignore' })
    child.once('error', () => {
      resolve(false)
    })
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}
