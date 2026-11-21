import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { startTestServer, type TestServer } from '../integration/helpers/ssh-server'
import type { RendererApi } from '../../src/shared/ipc'
import { closeAll, launch } from './launch'

const PASSWORD = 'e2e-Pass-Heron-3471'

/** Where screenshots of the panel go when KELIDAR_E2E_SHOTS is set (for a look by hand). */
const SHOTS = process.env['KELIDAR_E2E_SHOTS']

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS !== undefined) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

/**
 * Phase 3 smoke test. Step 3.2 (Files panel): Ctrl+3 opens the files of the
 * tab's server beside the terminal; the list sorts, and the keys of the file
 * list create, rename, chmod, bookmark and delete. Step 3.4 (Follow the
 * terminal): an OSC 7 report moves the panel, and the setup adds its lines
 * to ~/.bashrc. Later steps add to this file.
 */
test('Phase 3 smoke: the files panel beside the terminal', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'kelidar-e2e-p3-'))
  const root = await mkdtemp(path.join(os.tmpdir(), 'kelidar-e2e-p3-root-'))
  let server: TestServer | undefined
  try {
    server = await startTestServer({ password: PASSWORD, sftpRoot: root })
    const home = path.join(root, 'home', 'tester')
    await writeFile(path.join(home, 'readme.txt'), 'hello from the server')
    await writeFile(path.join(home, '.bashrc'), '# shell')
    await mkdir(path.join(home, 'www'))
    await writeFile(path.join(home, 'www', 'index.html'), '<h1>hi</h1>')

    const { page, consoleErrors } = await launch(userData)

    await page.keyboard.press('Control+n')
    const dialog = page.getByRole('dialog', { name: 'New host' })
    await dialog.getByLabel('Name', { exact: true }).fill('Files box')
    await dialog.getByLabel('Address').fill('127.0.0.1')
    await dialog.getByLabel('User name').fill('tester')
    await dialog.getByRole('textbox', { name: 'Password' }).fill(PASSWORD)
    await dialog.getByRole('button', { name: 'More options' }).click()
    await dialog.getByLabel('Port').fill(String(server.port))
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()

    await page.getByRole('button', { name: 'Connect to Files box' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Trust and connect' }).click()
    await expect(page.locator('[data-pane-state="ready"]')).toBeVisible()

    // Ctrl+3: the panel opens on the home folder and takes focus.
    await page.keyboard.press('Control+3')
    const panel = page.locator('[data-files-panel]')
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('navigation', { name: 'Path on the server' })).toContainText(
      'tester',
    )
    const rows = panel.locator('[data-file-row]')
    // Folders first, then files by name; hidden files show by default.
    await expect(rows).toHaveText([/www/, /\.bashrc/, /readme\.txt/])
    await expect(panel.locator('[data-file-row][tabindex="0"]')).toBeFocused()
    await shot(page, 'files-panel')

    // F7: a new folder.
    await page.keyboard.press('F7')
    let form = page.getByRole('dialog', { name: 'New folder' })
    await form.getByLabel('Name').fill('backups')
    await form.getByRole('button', { name: 'Create' }).click()
    await expect(form).toBeHidden()
    await expect(rows.first()).toHaveText(/backups/)
    expect(await readdir(home)).toContain('backups')

    // F2 on the file: rename.
    await rows.filter({ hasText: 'readme.txt' }).click()
    await page.keyboard.press('F2')
    form = page.getByRole('dialog', { name: 'Rename readme.txt' })
    await form.getByLabel('Name').fill('notes.txt')
    await form.getByRole('button', { name: 'Rename' }).click()
    await expect(form).toBeHidden()
    await expect(rows.filter({ hasText: 'notes.txt' })).toHaveAttribute('aria-selected', 'true')

    // Ctrl+I: permissions with checkboxes and the number kept in step.
    await page.keyboard.press('Control+i')
    form = page.getByRole('dialog', { name: 'Permissions' })
    await expect(form.getByLabel('As a number')).toHaveValue('644')
    await form.getByLabel('Group: Read').uncheck()
    await form.getByLabel('Everyone else: Read').uncheck()
    await expect(form.getByLabel('As a number')).toHaveValue('600')
    await shot(page, 'files-chmod')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toBeHidden()
    expect(server.sftp.modes.get('/home/tester/notes.txt')).toBe(0o600)

    // The context menu on a row.
    await rows.filter({ hasText: 'notes.txt' }).click({ button: 'right' })
    const menu = page.getByRole('menu', { name: 'File actions' })
    await expect(menu.getByRole('menuitem', { name: /Download/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()

    // Enter opens a folder, Backspace goes back up; Ctrl+D bookmarks it.
    await rows.filter({ hasText: 'www' }).click()
    await page.keyboard.press('Enter')
    await expect(rows).toHaveText([/index\.html/])
    await page.keyboard.press('Control+d')
    await panel.getByRole('button', { name: 'Bookmarks' }).click()
    await expect(page.getByRole('menuitem', { name: '/home/tester/www' })).toBeVisible()
    await page.keyboard.press('Escape')
    await rows.first().click()
    await page.keyboard.press('Backspace')
    await expect(rows.first()).toHaveText(/backups/)

    // Delete asks first, then removes it from the server.
    await rows.filter({ hasText: 'backups' }).click()
    await page.keyboard.press('Delete')
    const confirm = page.getByRole('alertdialog', { name: 'Delete this item?' })
    await confirm.getByRole('button', { name: 'Delete' }).click()
    await expect(confirm).toBeHidden()
    await expect(rows.filter({ hasText: 'backups' })).toHaveCount(0)
    expect(await readdir(home)).not.toContain('backups')

    // The palette lists the file actions with their keys.
    await page.keyboard.press('Control+Shift+P')
    await page.keyboard.type('new folder')
    await expect(page.getByRole('option', { name: /New folder.*F7/ })).toBeVisible()
    await page.keyboard.press('Escape')

    // Ctrl+3 with focus in the panel closes it.
    await rows.first().click()
    await page.keyboard.press('Control+3')
    await expect(panel).toBeHidden()

    // Step 3.4: the shell reports its folder (OSC 7); the panel follows it.
    await page.keyboard.press('Control+3')
    await expect(panel).toBeVisible()
    const sessionId = (await page.locator('[data-pane-id]').getAttribute('data-session-id')) ?? ''
    // The test server echoes what is typed, so the report comes back like a shell's.
    await page.evaluate(
      ([id, data]) =>
        (window as unknown as { api: RendererApi }).api.invoke('session:input', {
          sessionId: id ?? '',
          data: data ?? '',
        }),
      [sessionId, '\x1b]7;file://files-box/home/tester/www\x1b\\'],
    )
    await expect(rows).toHaveText([/index\.html/])
    await expect(panel.locator('[data-files-action="follow"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // Folder tracking setup: the exact lines, added to ~/.bashrc with one click.
    await panel.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'Set up folder tracking…' }).click()
    const setup = page.getByRole('dialog', { name: 'Let the files panel follow the terminal' })
    await expect(setup.locator('[data-integration-snippet]')).toContainText('PROMPT_COMMAND')
    await shot(page, 'files-integration')
    await setup.getByRole('button', { name: 'Add to ~/.bashrc' }).click()
    await expect(setup.getByRole('status')).toContainText('Added to /home/tester/.bashrc.')
    expect(await readFile(path.join(home, '.bashrc'), 'utf8')).toContain('# >>> kelidar')
    await setup.getByRole('button', { name: 'Close' }).click()
    await expect(setup).toBeHidden()

    expect(consoleErrors).toEqual([])
  } finally {
    await closeAll()
    await server?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
