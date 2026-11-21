import { describe, expect, it } from 'vitest'
import {
  INTEGRATION_BEGIN,
  INTEGRATION_END,
  integrationSnippet,
  parseOsc7,
  reloadCommand,
} from '../../src/shared/shell-integration'

describe('OSC 7 folder reports', () => {
  it('reads the folder and ignores the host name', () => {
    expect(parseOsc7('file://web-01/var/www')).toBe('/var/www')
    expect(parseOsc7('file:///home/me')).toBe('/home/me')
    expect(parseOsc7('file://h/home/me/My%20Files/100%25')).toBe('/home/me/My Files/100%')
    expect(parseOsc7('file://h/srv/')).toBe('/srv')
    expect(parseOsc7('file://h/')).toBe('/')
    expect(parseOsc7('file://h/%D9%BE%D8%B1%D9%88%DA%98%D9%87')).toBe('/پروژه')
  })

  it('refuses anything that is not a folder report', () => {
    expect(parseOsc7('http://h/x')).toBeNull()
    expect(parseOsc7('file://h')).toBeNull()
    expect(parseOsc7('file://h/bad%ZZ')).toBeNull()
    expect(parseOsc7('file://h/a%00b')).toBeNull()
    expect(parseOsc7(`file://h/${'a'.repeat(5000)}`)).toBeNull()
  })
})

describe('shell integration lines', () => {
  it('are marked so they are added only once, and say how to load them', () => {
    for (const shell of ['bash', 'zsh'] as const) {
      const lines = integrationSnippet(shell).split('\n')
      expect(lines[0]).toBe(INTEGRATION_BEGIN)
      expect(lines.at(-1)).toBe(INTEGRATION_END)
      expect(integrationSnippet(shell)).toContain(String.raw`\033]7;file://`)
    }
    expect(integrationSnippet('bash')).toContain('PROMPT_COMMAND')
    expect(integrationSnippet('zsh')).toContain('add-zsh-hook precmd')
    expect(reloadCommand('bash')).toBe('source ~/.bashrc')
    expect(reloadCommand('zsh')).toBe('source ~/.zshrc')
  })
})
