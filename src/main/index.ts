import path from 'node:path'
import os from 'node:os'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  powerMonitor,
  shell,
} from 'electron'
import { readdir, readFile, stat } from 'node:fs/promises'
import { autoUpdater } from 'electron-updater'
import { APP, APP_ORIGIN } from '@shared/app'
import { OS_RELEASE_COMMAND } from '@shared/host-extras'
import { pickDefaultLanguage, type Theme } from '@shared/settings'
import { configureAppPaths, importOverrideDir } from './app-paths'
import { GroupService } from './hosts/group-service'
import { HostService } from './hosts/host-service'
import { KeyUpgrades } from './hosts/key-upgrade'
import { KeyFileImports, MAX_KEY_FILE_BYTES } from './hosts/key-files'
import { parseOsRelease } from './hosts/os-release'
import { HostImports } from './importers/import-service'
import { expandIncludes } from './importers/ssh-config'
import { registerIpcHandlers } from './ipc/handlers'
import { registerHostHandlers } from './ipc/host-handlers'
import { registerKeychainHandlers } from './ipc/keychain-handlers'
import { registerImportHandlers } from './ipc/import-handlers'
import { registerSecurityHandlers } from './ipc/security-handlers'
import { registerUpdateHandlers } from './ipc/update-handlers'
import { UpdateService } from './updates/update-service'
import { registerSessionHandlers } from './ipc/session-handlers'
import { registerEditHandlers, registerSftpHandlers } from './ipc/sftp-handlers'
import { registerTunnelHandlers } from './ipc/tunnel-handlers'
import { TunnelManager } from './tunnels/tunnel-manager'
import { TunnelService } from './tunnels/tunnel-service'
import { createSinkRegistry } from './ipc/web-contents-sink'
import { createIpcRouter } from './ipc/router'
import { createOriginMatcher, createSenderCheck } from './ipc/sender'
import { Agents } from './keychain/agents'
import { IdentityService } from './keychain/identity-service'
import { KeyService } from './keychain/key-service'
import { countAgentKeys, openSshAgent, PageantAgent, pagentExePath } from './platform/agent'
import { readPuttySessions } from './platform/putty-registry'
import { applyWindowsAppIdentity } from './platform/windows'
import { AppTray } from './platform/tray'
import { AutoLock } from './security/auto-lock'
import { SecretClipboard } from './security/secret-clipboard'
import { handleAppProtocol, registerAppScheme } from './security/app-protocol'
import { applyDevelopmentCsp, denyAllPermissions, denyNavigationAndPopups } from './security/harden'
import { SettingsStore } from './settings/store'
import { KnownHosts } from './ssh/host-keys'
import { PromptBroker } from './ssh/prompts'
import { quickConnectTarget } from './ssh/quick-target'
import { SessionManager } from './ssh/session-manager'
import { SftpService } from './sftp/sftp-service'
import { RemoteEdits } from './sftp/remote-edit'
import { Staging } from './sftp/staging'
import { openForEditing } from './platform/open-file'
import { DataTransfer } from './vault/data-transfer'
import { EXPORT_EXTENSION } from './vault/export-file'
import { runVaultSelfTest, VAULT_SELF_TEST_FLAG } from './vault/self-test'
import { createSafeStorageWrapper } from './vault/safe-storage-wrapper'
import { VaultService } from './vault/service'
import { createMainWindow } from './window'

configureAppPaths()

if (process.argv.includes(VAULT_SELF_TEST_FLAG)) {
  // `<app> --vault-self-test`: checks the vault against the real safeStorage,
  // prints {"ok":true|false,...} (check names only) and exits. No window.
  void app.whenReady().then(async () => {
    const result = await runVaultSelfTest(createSafeStorageWrapper())
    process.stdout.write(`${JSON.stringify(result)}
`)
    app.exit(result.ok ? 0 : 1)
  })
} else if (!app.requestSingleInstanceLock()) {
  // Another instance owns this userData folder; it brings its window forward.
  app.quit()
} else {
  void start()
}

/** Never log error messages or payloads: later phases handle secrets. Name and code only. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = 'code' in error && typeof error.code === 'string' ? ` (${error.code})` : ''
    return `${error.name}${code}`
  }
  return typeof error
}

async function start(): Promise<void> {
  const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
  const rendererUrl = devServerUrl ?? `${APP_ORIGIN}/index.html`
  const allowedOrigins = [APP_ORIGIN]
  if (devServerUrl !== undefined) allowedOrigins.push(new URL(devServerUrl).origin)

  registerAppScheme()
  app.enableSandbox()
  applyWindowsAppIdentity()
  denyNavigationAndPopups({ isAppUrl: createOriginMatcher(allowedOrigins), homeUrl: rendererUrl })

  let mainWindow: BrowserWindow | null = null

  app.on('second-instance', () => {
    if (mainWindow === null) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  await app.whenReady()

  denyAllPermissions()
  // No application menu: its accelerators (Ctrl+W closes the window, Ctrl+R
  // reloads) would fight the terminal and tab shortcuts.
  Menu.setApplicationMenu(null)
  handleAppProtocol(path.join(__dirname, '../renderer'))
  if (devServerUrl !== undefined) applyDevelopmentCsp(devServerUrl)

  const settings = await SettingsStore.open({
    directory: app.getPath('userData'),
    defaultLanguage: pickDefaultLanguage(app.getPreferredSystemLanguages()),
    onWarning: (message) => {
      console.warn(`[settings] ${message}`)
    },
  })

  const vaults = new VaultService({
    directory: app.getPath('userData'),
    wrapper: createSafeStorageWrapper(),
  })
  const keyFiles = new KeyFileImports()
  const hosts = new HostService(vaults, keyFiles)
  const groups = new GroupService(vaults)
  const keys = new KeyService(vaults, keyFiles)
  const identities = new IdentityService(vaults, keyFiles)
  const pagentPath = pagentExePath(app.getAppPath())
  const agents = new Agents(
    {
      openssh: () => openSshAgent(),
      pageant: () => new PageantAgent(pagentPath),
      count: (agent) => countAgentKeys(agent),
    },
    () => settings.getUi().agent,
  )
  const prompts = new PromptBroker()
  const knownHosts = new KnownHosts(vaults)
  const sessions = new SessionManager({
    resolveHost: (id) => hosts.connectTarget(id),
    resolveQuick: (input) => quickConnectTarget(input, os.homedir()),
    knownHosts,
    prompts,
    log: (message) => {
      console.log(`[ssh] ${message}`)
    },
    agents,
    onConnected: (hostId) => {
      hosts.markConnected(hostId).catch((error: unknown) => {
        console.warn(`[hosts] could not record the connection: ${describeError(error)}`)
      })
    },
    // The host's badge: read once, only while the setting is on (it names the command).
    osProbe: {
      command: OS_RELEASE_COMMAND,
      wanted: async (hostId) => settings.getUi().detectOs && (await hosts.needsOs(hostId)),
      onResult: (hostId, output) => {
        const os = parseOsRelease(output)
        if (os === undefined) return
        hosts
          .setOs(hostId, os)
          .then(() => {
            for (const win of BrowserWindow.getAllWindows()) {
              if (!win.isDestroyed()) win.webContents.send('host:os', { hostId, os })
            }
          })
          .catch((error: unknown) => {
            console.warn(`[hosts] could not record the system: ${describeError(error)}`)
          })
      },
    },
  })
  const upgrades = new KeyUpgrades({
    vaults,
    hosts,
    keys,
    runCommand: (owner, target, command, options) =>
      sessions.runCommand(owner, target, command, options),
  })
  const secretClipboard = new SecretClipboard(
    {
      writeText: (text) => clipboard.writeText(text),
      readText: () => clipboard.readText(),
      clear: () => {
        clipboard.clear()
      },
    },
    () => settings.getUi().clipboardClearSeconds,
  )
  const transfer = new DataTransfer(vaults)

  // Locked: secrets leave memory (sessions stay open), and every window is told.
  vaults.onChange((status) => {
    if (status.state === 'locked') {
      sessions.forgetSecrets()
      keyFiles.clear()
      upgrades.clear()
      void secretClipboard.clear()
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('vault:state', status)
    }
  })
  const autoLock = new AutoLock({
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    onSystemLock: (listener) => {
      powerMonitor.on('lock-screen', listener)
      powerMonitor.on('suspend', listener)
      return () => {
        powerMonitor.off('lock-screen', listener)
        powerMonitor.off('suspend', listener)
      }
    },
    settings: () => settings.getUi(),
    lock: () => {
      void vaults.lock()
    },
  })
  autoLock.start()

  const sftp = new SftpService({
    connectionOf: (owner, sessionId) => sessions.connection(owner, sessionId),
  })

  // Files open in a local editor: a private folder of their own, never swept by age.
  const edits = new RemoteEdits({
    sftp,
    root: path.join(app.getPath('temp'), `${APP.protocolHost}-edit`),
    openLocal: openForEditing,
  })
  // Copies left by a crash: the editors that had them are gone too.
  void edits.stopAll()

  const tunnelStore = new TunnelService(vaults)
  const tunnels = new TunnelManager({
    tunnels: tunnelStore,
    lease: (owner, hostId) => sessions.lease(owner, hostId),
    emit: (view) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('tunnel:state', view)
      }
    },
  })

  const sinkOf = createSinkRegistry((sink) => {
    tunnels.ownerGone(sink)
    void edits.dropAllFor(sink)
    sftp.dropAllFor(sink)
    sessions.closeAllFor(sink)
  })
  // Files fetched for drag and drop: a private folder in the user's temp folder.
  const staging = new Staging(path.join(app.getPath('temp'), `${APP.protocolHost}-staging`))
  void staging.removeAll()
  setInterval(() => {
    void staging.sweep()
  }, 60_000).unref()
  app.on('before-quit', () => {
    autoLock.stop()
    void secretClipboard.clear()
    tunnels.stopAll()
    sftp.stopAll()
    sessions.closeAll()
  })

  const applyTheme = (theme: Theme): void => {
    nativeTheme.themeSource = theme
  }
  applyTheme(settings.getUi().theme)

  let flushed = false
  app.on('will-quit', (event) => {
    if (flushed) return
    event.preventDefault()
    void Promise.allSettled([
      settings.flush(),
      vaults.flush(),
      staging.removeAll(),
      edits.stopAll(),
    ]).finally(() => {
      flushed = true
      app.quit()
    })
  })

  const router = createIpcRouter(ipcMain, {
    isTrustedSender: createSenderCheck(allowedOrigins),
    onInternalError: (channel, error) => {
      console.error(`[ipc] ${channel} failed: ${describeError(error)}`)
    },
  })

  const created = createMainWindow({
    settings,
    rendererUrl,
    preloadPath: path.join(__dirname, '../preload/index.js'),
  })
  mainWindow = created.win
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  registerHostHandlers(router, {
    hosts,
    groups,
    keyFiles,
    sessionCredential: (event, sessionId) =>
      sessions.usedCredential(sinkOf(event.sender), sessionId),
    chooseKeyFile: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile', 'showHiddenFiles', 'dontAddToRecent'],
        defaultPath: path.join(os.homedir(), '.ssh'),
      }
      const result = await (owner === null
        ? dialog.showOpenDialog(options)
        : dialog.showOpenDialog(owner, options))
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
  })

  registerKeychainHandlers(router, {
    keys,
    identities,
    agents,
    upgrades,
    ownerOf: (event) => sinkOf(event.sender),
  })

  registerSecurityHandlers(router, {
    vaults,
    hosts,
    identities,
    clipboard: secretClipboard,
    transfer,
    chooseExportPath: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const day = new Date().toISOString().slice(0, 10)
      const options: Electron.SaveDialogOptions = {
        defaultPath: path.join(
          app.getPath('documents'),
          `${APP.protocolHost}-backup-${day}.${EXPORT_EXTENSION}`,
        ),
        filters: [{ name: APP.name, extensions: [EXPORT_EXTENSION] }],
        properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
      }
      const result = await (owner === null
        ? dialog.showSaveDialog(options)
        : dialog.showSaveDialog(owner, options))
      return result.canceled || result.filePath === '' ? null : result.filePath
    },
    chooseImportPath: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: APP.name, extensions: [EXPORT_EXTENSION] }],
        defaultPath: app.getPath('documents'),
      }
      const result = await (owner === null
        ? dialog.showOpenDialog(options)
        : dialog.showOpenDialog(owner, options))
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
  })

  const importDir = importOverrideDir()
  const home = importDir ?? os.homedir()
  const configFiles = {
    readFile: (filePath: string) => readFile(filePath, 'utf8'),
    listDir: (dir: string) => readdir(dir).catch(() => []),
  }
  const sshContext = { home, localUser: os.userInfo().username }
  registerImportHandlers(router, {
    imports: new HostImports(vaults, {
      ...sshContext,
      readSshConfig: async () => {
        const text = await readFile(path.join(home, '.ssh', 'config'), 'utf8').catch(() => null)
        return text === null ? null : expandIncludes(text, configFiles, sshContext)
      },
      readPutty: () =>
        importDir === undefined
          ? readPuttySessions()
          : readFile(path.join(importDir, 'putty.reg'), 'utf8').catch(() => null),
      readKeyFile: async (filePath) => {
        const info = await stat(filePath)
        if (!info.isFile() || info.size > MAX_KEY_FILE_BYTES) throw new Error('not a key file')
        return readFile(filePath, 'utf8')
      },
    }),
  })

  // Only the installed app updates itself: a development build has nothing to replace.
  autoUpdater.logger = null
  const updates = new UpdateService({
    updater: app.isPackaged ? autoUpdater : null,
    currentVersion: app.getVersion(),
    emit: (status) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('update:status', status)
      }
    },
  })
  registerUpdateHandlers(router, { updates })
  if (settings.getUi().checkUpdates) {
    // A little after start, so the first window is not slowed down.
    setTimeout(() => {
      void updates.check()
    }, 10_000).unref()
  }

  registerSessionHandlers(router, {
    sessions,
    prompts,
    knownHosts,
    ownerOf: (event) => sinkOf(event.sender),
  })

  registerSftpHandlers(router, {
    sftp,
    ownerOf: (event) => sinkOf(event.sender),
    chooseUploadFiles: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
      }
      const result = await (owner === null
        ? dialog.showOpenDialog(options)
        : dialog.showOpenDialog(owner, options))
      return result.canceled ? null : result.filePaths
    },
    chooseDownloadTarget: async (event, suggestedName) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const downloads = app.getPath('downloads')
      if (suggestedName !== undefined) {
        const options: Electron.SaveDialogOptions = {
          defaultPath: path.join(downloads, suggestedName),
          properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
        }
        const result = await (owner === null
          ? dialog.showSaveDialog(options)
          : dialog.showSaveDialog(owner, options))
        return result.canceled || result.filePath === ''
          ? null
          : { kind: 'file', path: result.filePath }
      }
      const options: Electron.OpenDialogOptions = {
        defaultPath: downloads,
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      }
      const result = await (owner === null
        ? dialog.showOpenDialog(options)
        : dialog.showOpenDialog(owner, options))
      const folder = result.filePaths[0]
      return result.canceled || folder === undefined ? null : { kind: 'folder', path: folder }
    },
    stagingDir: () => staging.create(),
    startDrag: async (event, files) => {
      const first = files[0]
      if (first === undefined || event.sender.isDestroyed()) return
      const icon = await app.getFileIcon(first, { size: 'normal' })
      event.sender.startDrag({ file: first, files, icon })
    },
    reveal: (localPath) => {
      shell.showItemInFolder(localPath)
    },
  })

  registerEditHandlers(router, { edits, ownerOf: (event) => sinkOf(event.sender) })
  registerTunnelHandlers(router, {
    tunnels: tunnelStore,
    manager: tunnels,
    ownerOf: (event) => sinkOf(event.sender),
  })

  // "Start with Kelidar" tunnels, once the window can answer questions (a new
  // server key) and the vault is open (after the master password, if any).
  const owner = sinkOf(created.win.webContents)
  let autoStarted = false
  const autoStart = (): void => {
    if (autoStarted) return
    autoStarted = true
    void tunnels.autoStart(owner)
  }
  created.win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      void vaults.status().then((status) => {
        if (status.state === 'unlocked') autoStart()
      })
      vaults.onChange((status) => {
        if (status.state === 'unlocked') autoStart()
      })
    }, 1500)
  })

  // The icon next to the clock, and "close to tray".
  const showWindow = (): void => {
    const win = created.win
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  const tray = new AppTray(
    async () => {
      const status = await vaults.status()
      if (status.state !== 'unlocked') {
        return { locked: true, canLock: false, recent: [], tunnels: tunnels.runningViews() }
      }
      const recent = (await hosts.list())
        .filter((host) => host.lastConnectedAt !== undefined)
        .sort((a, b) => (b.lastConnectedAt ?? '').localeCompare(a.lastConnectedAt ?? ''))
        .map((host) => ({ id: host.id, name: host.name }))
      return {
        locked: false,
        canLock: status.masterPassword,
        recent,
        tunnels: await tunnels.list().catch(() => tunnels.runningViews()),
      }
    },
    {
      open: showWindow,
      connect: (hostId) => {
        showWindow()
        if (!created.win.isDestroyed()) created.win.webContents.send('tray:connect', { hostId })
      },
      setTunnel: (id, on) => {
        if (on) void tunnels.start(owner, id)
        else tunnels.stop(id)
      },
      lock: () => {
        void vaults.lock()
      },
      quit: () => {
        app.quit()
      },
    },
  )
  void tray.create()
  router.handle('tray:labels', (labels) => {
    tray.setLabels(labels)
    return undefined
  })
  let quitting = false
  let toldAboutTray = false
  app.on('before-quit', () => {
    quitting = true
    tray.destroy()
  })
  created.win.on('close', (event) => {
    if (quitting || !settings.getUi().closeToTray) return
    event.preventDefault()
    created.win.hide()
    if (!toldAboutTray && Notification.isSupported()) {
      toldAboutTray = true
      const labels = tray.getLabels()
      new Notification({ title: labels.hiddenTitle, body: labels.hiddenBody }).show()
    }
  })

  registerIpcHandlers(router, {
    settings,
    applyTheme,
    onTitleBarColored: (win) => {
      if (win === created.win) created.markTitleBarColored()
    },
  })
}
