import path from 'node:path'

const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i
// eslint-disable-next-line no-control-regex -- control characters are exactly what Windows refuses
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g
const MAX_NAME = 200

/**
 * A file name from a server, made safe for Windows: no reserved characters,
 * no trailing dot or space, not a device name like CON or NUL. Never empty.
 */
export function windowsSafeName(name: string): string {
  let safe = name.replace(FORBIDDEN, '_').replace(/[. ]+$/, '')
  if (safe === '' || safe === '.' || safe === '..') safe = 'file'
  if (RESERVED.test(safe)) safe = `_${safe}`
  if (safe.length > MAX_NAME) {
    const ext = path.extname(safe).slice(0, 20)
    safe = safe.slice(0, MAX_NAME - ext.length) + ext
  }
  return safe
}

/**
 * The first of name, "name (2).ext", "name (3).ext"… in `dir` that `taken`
 * says is free (it checks the disk and names already promised to others).
 */
export async function uniqueLocalPath(
  dir: string,
  name: string,
  taken: (candidate: string) => Promise<boolean>,
): Promise<string> {
  const ext = path.extname(name)
  const base = ext === '' || ext === name ? name : name.slice(0, -ext.length)
  for (let n = 1; n < 10_000; n++) {
    const candidate = path.join(dir, n === 1 ? name : `${base} (${String(n)})${ext}`)
    if (!(await taken(candidate))) return candidate
  }
  return path.join(dir, `${base} (${String(Date.now())})${ext}`)
}
