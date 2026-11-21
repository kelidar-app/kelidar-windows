import { describe, expect, it } from 'vitest'
import {
  modeOctal,
  modeString,
  parseOctal,
  secondsLeft,
  sizeParts,
  sortEntries,
} from '../../src/renderer/features/files/format'
import {
  baseName,
  crumbs,
  isValidName,
  joinRemote,
  parentOf,
  resolveTyped,
} from '../../src/renderer/features/files/remote-paths'
import type { FileEntry } from '../../src/shared/sftp'

const entry = (name: string, fields: Partial<FileEntry> = {}): FileEntry => ({
  name,
  kind: 'file',
  size: 0,
  mtime: 0,
  mode: 0o644,
  ...fields,
})

describe('remote paths', () => {
  it('joins, climbs and splits POSIX paths', () => {
    expect(joinRemote('/home/me', 'a.txt')).toBe('/home/me/a.txt')
    expect(joinRemote('/', 'etc')).toBe('/etc')
    expect(parentOf('/home/me')).toBe('/home')
    expect(parentOf('/home')).toBe('/')
    expect(parentOf('/')).toBe('/')
    expect(parentOf('/var/log/')).toBe('/var')
    expect(baseName('/var/log')).toBe('log')
    expect(baseName('/')).toBe('/')
    expect(crumbs('/var/log/nginx').map((c) => c.path)).toEqual([
      '/',
      '/var',
      '/var/log',
      '/var/log/nginx',
    ])
    expect(crumbs('/')).toEqual([{ name: '/', path: '/' }])
  })

  it('resolves what the user types against the folder shown', () => {
    expect(resolveTyped('logs', '/var', '/home/me')).toBe('/var/logs')
    expect(resolveTyped('../etc', '/var/log', '/home/me')).toBe('/var/etc')
    expect(resolveTyped('/etc/nginx/', '/var', '/home/me')).toBe('/etc/nginx')
    expect(resolveTyped('~', '/var', '/home/me')).toBe('/home/me')
    expect(resolveTyped('~/www', '/var', '/home/me')).toBe('/home/me/www')
    expect(resolveTyped('../../..', '/a', '/h')).toBe('/')
    expect(resolveTyped('  ', '/a', '/h')).toBeNull()
  })

  it('accepts names without a slash that are not . or ..', () => {
    expect(isValidName('notes.txt')).toBe(true)
    expect(isValidName('.env')).toBe(true)
    expect(isValidName('a/b')).toBe(false)
    expect(isValidName('..')).toBe(false)
    expect(isValidName('   ')).toBe(false)
    expect(isValidName('x'.repeat(256))).toBe(false)
  })
})

describe('file formatting', () => {
  it('sizes in binary steps', () => {
    expect(sizeParts(0)).toEqual({ value: 0, unit: 'B' })
    expect(sizeParts(1023)).toEqual({ value: 1023, unit: 'B' })
    expect(sizeParts(1536)).toEqual({ value: 1.5, unit: 'KB' })
    expect(sizeParts(1024 ** 3)).toEqual({ value: 1, unit: 'GB' })
  })

  it('shows permissions like ls -l and as octal', () => {
    expect(modeString(0o755)).toBe('rwxr-xr-x')
    expect(modeString(0o640)).toBe('rw-r-----')
    expect(modeString(0o4755)).toBe('rwsr-xr-x')
    expect(modeString(0o1777)).toBe('rwxrwxrwt')
    expect(modeString(0o2644)).toBe('rw-r-Sr--')
    expect(modeOctal(0o644)).toBe('644')
    expect(modeOctal(0o4755)).toBe('4755')
    expect(modeOctal(0o7)).toBe('007')
    expect(parseOctal('755')).toBe(0o755)
    expect(parseOctal('0644')).toBe(0o644)
    expect(parseOctal('89')).toBeNull()
    expect(parseOctal('77777')).toBeNull()
  })

  it('sorts folders first, then by the chosen column', () => {
    const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
    const entries = [
      entry('file10.txt', { size: 5 }),
      entry('file2.txt', { size: 50 }),
      entry('zeta', { kind: 'directory' }),
      entry('link', { kind: 'symlink', linkTarget: 'directory' }),
      entry('Alpha.txt', { size: 500 }),
    ]
    expect(
      sortEntries(entries, { key: 'name', dir: 'asc' }, collator.compare).map((e) => e.name),
    ).toEqual(['link', 'zeta', 'Alpha.txt', 'file2.txt', 'file10.txt'])
    expect(
      sortEntries(entries, { key: 'size', dir: 'desc' }, collator.compare).map((e) => e.name),
    ).toEqual(['zeta', 'link', 'Alpha.txt', 'file2.txt', 'file10.txt'])
  })

  it('estimates the time left', () => {
    expect(secondsLeft(50, 100, 10)).toBe(5)
    expect(secondsLeft(50, null, 10)).toBeNull()
    expect(secondsLeft(50, 100, 0)).toBeNull()
    expect(secondsLeft(100, 100, 10)).toBeNull()
  })
})
