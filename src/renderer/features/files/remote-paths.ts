/** POSIX paths on the server. The renderer has no node:path, so these are its own. */

/** Joins a folder and a name: /home/me + notes.txt → /home/me/notes.txt. */
export function joinRemote(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`
}

/** The folder above: /home/me → /home, / → /. */
export function parentOf(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

export function baseName(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || '/'
}

/** Each step of the path, for the breadcrumb: /, /home, /home/me. */
export function crumbs(path: string): { name: string; path: string }[] {
  const parts = path.split('/').filter((part) => part !== '')
  const steps = [{ name: '/', path: '/' }]
  let current = ''
  for (const part of parts) {
    current = `${current}/${part}`
    steps.push({ name: part, path: current })
  }
  return steps
}

/**
 * What the user typed in the path box, made absolute against the folder
 * shown: "logs" → /var/log/logs, "../etc" works, "~" and "~/x" start at the
 * home folder. Null when it is not a usable path.
 */
export function resolveTyped(typed: string, current: string, home: string): string | null {
  let value = typed.trim()
  if (value === '' || value.includes('\0')) return null
  if (value === '~' || value.startsWith('~/')) value = home + value.slice(1)
  const start = value.startsWith('/') ? [] : current.split('/').filter((part) => part !== '')
  for (const part of value.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') start.pop()
    else start.push(part)
  }
  return `/${start.join('/')}`
}

export function isHiddenName(name: string): boolean {
  return name.startsWith('.')
}

/** A name for a new file or folder: no slash, not . or .., not empty. */
export function isValidName(name: string): boolean {
  const value = name.trim()
  return (
    value !== '' &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\0') &&
    value.length <= 255
  )
}
