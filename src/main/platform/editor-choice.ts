import path from 'node:path'

/**
 * Types Windows would run instead of show: programs, scripts, shortcuts and
 * installers. A file from a server must never start a program, so these open
 * in Notepad. (Python, Perl and shell scripts run on a double-click when their
 * interpreter is installed, so they are on the list too.)
 */
const RUNNABLE = new Set([
  'exe',
  'com',
  'scr',
  'pif',
  'cpl',
  'msi',
  'msp',
  'msc',
  'msix',
  'msixbundle',
  'appx',
  'appxbundle',
  'appref-ms',
  'application',
  'gadget',
  'dll',
  'ocx',
  'sys',
  'drv',
  'bat',
  'cmd',
  'ps1',
  'psm1',
  'psd1',
  'ps1xml',
  'psc1',
  'vb',
  'vbs',
  'vbe',
  'js',
  'jse',
  'wsf',
  'wsh',
  'wsc',
  'hta',
  'jar',
  'reg',
  'inf',
  'lnk',
  'url',
  'scf',
  'chm',
  'settingcontent-ms',
  'library-ms',
  'search-ms',
  'searchconnector-ms',
  'diagcab',
  'xll',
  'xbap',
  'py',
  'pyw',
  'pyz',
  'pyc',
  'pl',
  'rb',
  'sh',
  'bash',
  'zsh',
  'ksh',
  'csh',
  'tcl',
  'lua',
  'php',
  'mht',
  'mhtml',
  'website',
  'theme',
  'themepack',
  'deskthemepack',
])

/** Which program opens a file fetched for editing: its usual app, or Notepad. */
export function editorFor(filePath: string): 'default' | 'notepad' {
  const name = path.basename(filePath)
  const ext = path.extname(name).slice(1).toLowerCase()
  // No extension (Dockerfile) or a dotfile (.bashrc): Windows has no app for them.
  if (ext === '') return 'notepad'
  return RUNNABLE.has(ext) ? 'notepad' : 'default'
}
