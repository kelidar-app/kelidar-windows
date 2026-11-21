import type { FileEntry } from '@shared/sftp'

export type SortKey = 'name' | 'size' | 'mtime' | 'mode'
export interface Sort {
  key: SortKey
  dir: 'asc' | 'desc'
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const
export type SizeUnit = (typeof UNITS)[number]

/** 1536 → { value: 1.5, unit: 'KB' } (binary steps, as Windows shows sizes). */
export function sizeParts(bytes: number): { value: number; unit: SizeUnit } {
  let value = bytes
  let index = 0
  while (value >= 1024 && index < UNITS.length - 1) {
    value /= 1024
    index++
  }
  const unit = UNITS[index] ?? 'B'
  return { value: unit === 'B' ? value : Math.round(value * 10) / 10, unit }
}

/** "rwxr-x---", with s/t for setuid, setgid and sticky, like ls -l. */
export function modeString(mode: number): string {
  const triplet = (bits: number, special: boolean, specialChar: string): string => {
    const r = bits & 4 ? 'r' : '-'
    const w = bits & 2 ? 'w' : '-'
    const x = bits & 1
    const last = special ? (x ? specialChar : specialChar.toUpperCase()) : x ? 'x' : '-'
    return r + w + last
  }
  return (
    triplet((mode >> 6) & 7, (mode & 0o4000) !== 0, 's') +
    triplet((mode >> 3) & 7, (mode & 0o2000) !== 0, 's') +
    triplet(mode & 7, (mode & 0o1000) !== 0, 't')
  )
}

/** 0o755 → "755", 0o4755 → "4755". */
export function modeOctal(mode: number): string {
  const text = (mode & 0o7777).toString(8)
  return mode & 0o7000 ? text.padStart(4, '0') : text.padStart(3, '0')
}

/** "755" or "0755" → 0o755; null for anything else. */
export function parseOctal(text: string): number | null {
  const value = text.trim()
  if (!/^[0-7]{3,4}$/.test(value)) return null
  return parseInt(value, 8)
}

/** Folders (and links to folders) first, then by the chosen column. */
export function sortEntries(
  entries: readonly FileEntry[],
  sort: Sort,
  compareNames: (a: string, b: string) => number,
): FileEntry[] {
  const isDir = (entry: FileEntry): boolean =>
    entry.kind === 'directory' || entry.linkTarget === 'directory'
  const sign = sort.dir === 'asc' ? 1 : -1
  return [...entries].sort((a, b) => {
    const dirs = Number(isDir(b)) - Number(isDir(a))
    if (dirs !== 0) return dirs
    let result = 0
    if (sort.key === 'size') result = a.size - b.size
    else if (sort.key === 'mtime') result = a.mtime - b.mtime
    else if (sort.key === 'mode') result = a.mode - b.mode
    if (result === 0) result = compareNames(a.name, b.name)
    return result * sign
  })
}

/** Seconds to go at the current speed; null when unknown. */
export function secondsLeft(bytes: number, size: number | null, rate: number): number | null {
  if (size === null || rate <= 0 || bytes >= size) return null
  return Math.ceil((size - bytes) / rate)
}
