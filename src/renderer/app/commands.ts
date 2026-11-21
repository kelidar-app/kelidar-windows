import {
  activeFilesPane,
  askDelete,
  askNewFolder,
  askPermissions,
  askRename,
  copyPath,
  downloadSelected,
  editSelected,
  FILE_KEYS,
  goUp,
  hostOfPane,
  refresh,
  selectedEntries,
  showIntegration,
  toggleBookmark,
  toggleFollow,
  uploadPicked,
} from '@renderer/features/files/actions'
import { FOCUS, paneIds } from '@renderer/features/terminal/layout'
import { terminalActions } from '@renderer/features/terminal/terminal-registry'
import { api } from '@renderer/lib/api'
import { useGroupFormStore, useHostFormStore, useHostsStore } from '@renderer/stores/hosts'
import { useImportStore } from '@renderer/stores/import'
import { updateReady, useUpdatesStore } from '@renderer/stores/updates'
import { useFilesStore } from '@renderer/stores/files'
import { useKeychainDialogStore } from '@renderer/stores/keychain'
import { useTransfersStore } from '@renderer/stores/transfers'
import { useTunnelsStore } from '@renderer/stores/tunnels'
import {
  copySavedPassword,
  useSecurityDialogStore,
  useVaultStore,
  type SecurityDialog,
} from '@renderer/stores/security'
import { useSettingsStore } from '@renderer/stores/settings'
import { activePaneId, HOME_TAB, useTabsStore, type Pane } from '@renderer/stores/tabs'
import { useTerminalUiStore } from '@renderer/stores/terminal-ui'
import { useUiStore } from '@renderer/stores/ui'
import { COMMAND_KEYS, findByKey, type CommandId, type KeyCombo } from './key-combos'

export { comboAria, comboLabel, type CommandId } from './key-combos'

export type CommandSection =
  'general' | 'hosts' | 'keychain' | 'security' | 'tabs' | 'terminal' | 'files'

/**
 * Every app action in one list. The keyboard handler, the command palette
 * and the shortcut cheat sheet all read it, so an action added here gets
 * all three. The shortcuts themselves are in key-combos.ts.
 */
export interface AppCommand {
  id: CommandId
  section: CommandSection
  combos: readonly KeyCombo[]
  /** For actions with a key in one place only (the file list): that key, for display. */
  hint?: string
  /** False when the action makes no sense at the moment (Close tab on Home). */
  available: () => boolean
  run: () => void
}

const onTerminalTab = (): boolean => useTabsStore.getState().activeId !== HOME_TAB
const always = (): boolean => true

function activePane(): Pane | undefined {
  const id = activePaneId()
  return id === undefined ? undefined : useTabsStore.getState().panes[id]
}

/** Pane focus and resize keys (Alt+Arrow) only act while the tab is split. */
function isSplit(): boolean {
  const { tabs, activeId } = useTabsStore.getState()
  const tab = tabs.find((item) => item.id === activeId)
  return tab !== undefined && paneIds(tab.layout).length > 1
}

function hasLiveSession(): boolean {
  const pane = activePane()
  return pane !== undefined && pane.state !== 'closed' && pane.state !== 'error'
}

function command(
  id: CommandId,
  section: CommandSection,
  run: () => void,
  available: () => boolean = always,
): AppCommand {
  return { id, section, combos: COMMAND_KEYS[id], available, run }
}

/** A file action on the files panel of the active tab; `hint` is its key in the list. */
function fileCommand(
  id: CommandId,
  hint: string,
  run: (paneId: string) => void,
  wanted: (paneId: string) => boolean = () => true,
): AppCommand {
  return {
    ...command(
      id,
      'files',
      () => {
        const paneId = activeFilesPane()
        if (paneId !== undefined) run(paneId)
      },
      () => {
        const paneId = activeFilesPane()
        return paneId !== undefined && wanted(paneId)
      },
    ),
    hint,
  }
}

const hasSelection = (paneId: string): boolean => selectedEntries(paneId).length > 0

/** Ctrl+3: opens the files panel, moves focus into it, or closes it when focus is there. */
function toggleFiles(): void {
  const { tabs: all, activeId, toggleFiles: toggle } = tabs()
  const tab = all.find((item) => item.id === activeId)
  if (tab === undefined) return
  const inPanel = document.activeElement?.closest('[data-files-panel]') != null
  if (tab.filesOpen === true && inPanel) {
    toggle(tab.id, false)
    const paneId = tab.focusedPaneId
    window.setTimeout(() => {
      terminalActions(paneId)?.focus()
    }, 0)
    return
  }
  toggle(tab.id, true)
  useFilesStore.getState().requestFocus()
}

const tabs = () => useTabsStore.getState()

const hasMasterPassword = (): boolean => {
  const { status } = useVaultStore.getState()
  return status.state === 'unlocked' && status.masterPassword
}

/**
 * The host "Copy password" acts on: the focused host in the list, else the
 * host of the active terminal. Only hosts that sign in with a saved password.
 */
function passwordHostId(): string | undefined {
  const focused = document.activeElement?.closest<HTMLElement>('[data-host-item]')
  const pane = activePane()
  const id =
    focused?.dataset['hostId'] ?? (pane?.source.kind === 'host' ? pane.source.hostId : undefined)
  const host = useHostsStore.getState().hosts.find((item) => item.id === id)
  return host?.signIn.method === 'password' ? host.id : undefined
}

function securityDialog(dialog: SecurityDialog): () => void {
  return () => {
    useUiStore.getState().showSection('settings')
    useSecurityDialogStore.getState().show(dialog)
  }
}

export const COMMANDS: readonly AppCommand[] = [
  command('palette', 'general', () => {
    useUiStore.getState().setPaletteOpen(true)
  }),
  command('shortcuts', 'general', () => {
    useUiStore.getState().setShortcutsOpen(true)
  }),
  command(
    'checkUpdates',
    'general',
    () => {
      useUiStore.getState().showSection('settings')
      void useUpdatesStore.getState().check()
    },
    () => useUpdatesStore.getState().status?.state !== 'disabled',
  ),
  command(
    'installUpdate',
    'general',
    () => {
      useUpdatesStore.getState().restart()
    },
    updateReady,
  ),
  command('hosts', 'general', () => {
    useUiStore.getState().showSection('hosts')
  }),
  command('keychain', 'general', () => {
    useUiStore.getState().showSection('keychain')
  }),
  command('tunnels', 'general', () => {
    useUiStore.getState().showSection('tunnels')
  }),
  command('newTunnel', 'general', () => {
    useUiStore.getState().showSection('tunnels')
    void useHostsStore.getState().load()
    useTunnelsStore.getState().openForm({ mode: 'new' })
  }),
  command('settings', 'general', () => {
    useUiStore.getState().showSection('settings')
  }),
  command('newHost', 'hosts', () => {
    useUiStore.getState().showSection('hosts')
    useHostFormStore.getState().openNew()
  }),
  command('newGroup', 'hosts', () => {
    useUiStore.getState().showSection('hosts')
    useGroupFormStore.getState().openNew()
  }),
  command('importHosts', 'hosts', () => {
    useUiStore.getState().showSection('hosts')
    useImportStore.getState().open({ kind: 'preview' })
  }),
  command('smartPaste', 'hosts', () => {
    useUiStore.getState().showSection('hosts')
    useImportStore.getState().open({ kind: 'smartPaste' })
  }),
  command('searchHosts', 'hosts', () => {
    useUiStore.getState().focusHostSearch()
  }),
  command('toggleHostsView', 'hosts', () => {
    const settings = useSettingsStore.getState()
    useUiStore.getState().showSection('hosts')
    void settings.update({ hostsView: settings.settings.hostsView === 'cards' ? 'list' : 'cards' })
  }),
  command('newIdentity', 'keychain', () => {
    useUiStore.getState().showSection('keychain')
    useKeychainDialogStore.getState().open({ kind: 'identity' })
  }),
  command('generateKey', 'keychain', () => {
    useUiStore.getState().showSection('keychain')
    useKeychainDialogStore.getState().open({ kind: 'generateKey' })
  }),
  command('importKey', 'keychain', () => {
    useUiStore.getState().showSection('keychain')
    useKeychainDialogStore.getState().open({ kind: 'importKey' })
  }),
  command(
    'lockNow',
    'security',
    () => {
      void useVaultStore.getState().lock()
    },
    hasMasterPassword,
  ),
  command(
    'copyPassword',
    'security',
    () => {
      const id = passwordHostId()
      if (id !== undefined) void copySavedPassword('host', id)
    },
    () => passwordHostId() !== undefined,
  ),
  command('masterPassword', 'security', securityDialog('masterPassword')),
  command('exportData', 'security', securityDialog('export')),
  command('importData', 'security', securityDialog('import')),
  command('restoreBackup', 'security', securityDialog('restore')),
  command('newTab', 'tabs', () => {
    useUiStore.getState().focusQuickConnect()
  }),
  command(
    'duplicateTab',
    'tabs',
    () => {
      void tabs().duplicate(tabs().activeId)
    },
    hasLiveSession,
  ),
  command(
    'closeTab',
    'tabs',
    () => {
      tabs().close(tabs().activeId)
    },
    onTerminalTab,
  ),
  command('nextTab', 'tabs', () => {
    tabs().activateNext(1)
  }),
  command('previousTab', 'tabs', () => {
    tabs().activateNext(-1)
  }),
  command(
    'renameTab',
    'tabs',
    () => {
      tabs().startRename()
    },
    onTerminalTab,
  ),
  command(
    'splitRight',
    'terminal',
    () => {
      void tabs().split('beside')
    },
    onTerminalTab,
  ),
  command(
    'splitDown',
    'terminal',
    () => {
      void tabs().split('below')
    },
    onTerminalTab,
  ),
  command(
    'closePane',
    'terminal',
    () => {
      const id = activePaneId()
      if (id !== undefined) tabs().closePane(id)
    },
    onTerminalTab,
  ),
  command(
    'focusLeft',
    'terminal',
    () => {
      tabs().moveFocus(FOCUS.left)
    },
    isSplit,
  ),
  command(
    'focusRight',
    'terminal',
    () => {
      tabs().moveFocus(FOCUS.right)
    },
    isSplit,
  ),
  command(
    'focusUp',
    'terminal',
    () => {
      tabs().moveFocus(FOCUS.up)
    },
    isSplit,
  ),
  command(
    'focusDown',
    'terminal',
    () => {
      tabs().moveFocus(FOCUS.down)
    },
    isSplit,
  ),
  command(
    'resizeLeft',
    'terminal',
    () => {
      tabs().resizeFocused(FOCUS.left)
    },
    isSplit,
  ),
  command(
    'resizeRight',
    'terminal',
    () => {
      tabs().resizeFocused(FOCUS.right)
    },
    isSplit,
  ),
  command(
    'resizeUp',
    'terminal',
    () => {
      tabs().resizeFocused(FOCUS.up)
    },
    isSplit,
  ),
  command(
    'resizeDown',
    'terminal',
    () => {
      tabs().resizeFocused(FOCUS.down)
    },
    isSplit,
  ),
  command(
    'paste',
    'terminal',
    () => {
      const id = activePaneId()
      if (id !== undefined) terminalActions(id)?.paste()
    },
    onTerminalTab,
  ),
  command(
    'searchTerminal',
    'terminal',
    () => {
      const id = activePaneId()
      if (id !== undefined) terminalActions(id)?.openSearch()
    },
    onTerminalTab,
  ),
  command('zoomIn', 'terminal', () => {
    useTerminalUiStore.getState().zoomBy(1)
  }),
  command('zoomOut', 'terminal', () => {
    useTerminalUiStore.getState().zoomBy(-1)
  }),
  command('zoomReset', 'terminal', () => {
    useTerminalUiStore.getState().resetZoom()
  }),
  command('toggleFiles', 'files', toggleFiles, onTerminalTab),
  command(
    'showTransfers',
    'files',
    () => {
      tabs().toggleFiles(undefined, true)
      useTransfersStore.getState().setExpanded(true)
    },
    () => onTerminalTab() && useTransfersStore.getState().transfers.length > 0,
  ),
  fileCommand(
    'filesEdit',
    FILE_KEYS.open,
    editSelected,
    (paneId) =>
      selectedEntries(paneId).length === 1 &&
      selectedEntries(paneId).every((entry) => entry.kind === 'file'),
  ),
  fileCommand('filesUpload', FILE_KEYS.upload, (paneId) => {
    void uploadPicked(paneId)
  }),
  fileCommand('filesDownload', FILE_KEYS.download, downloadSelected, hasSelection),
  fileCommand('filesNewFolder', FILE_KEYS.newFolder, askNewFolder),
  fileCommand(
    'filesRename',
    FILE_KEYS.rename,
    askRename,
    (paneId) => selectedEntries(paneId).length === 1,
  ),
  fileCommand('filesDelete', FILE_KEYS.remove, askDelete, hasSelection),
  fileCommand('filesPermissions', FILE_KEYS.permissions, askPermissions, hasSelection),
  fileCommand('filesRefresh', FILE_KEYS.refresh, refresh),
  fileCommand('filesUp', FILE_KEYS.up, goUp),
  fileCommand(
    'filesBookmark',
    FILE_KEYS.bookmark,
    (paneId) => {
      void toggleBookmark(paneId)
    },
    (paneId) => hostOfPane(paneId) !== undefined,
  ),
  fileCommand('filesGoTo', FILE_KEYS.goTo, () => {
    useFilesStore.getState().requestPathEdit()
  }),
  fileCommand('filesCopyPath', FILE_KEYS.copyPath, copyPath),
  fileCommand('filesFollow', FILE_KEYS.follow, toggleFollow),
  fileCommand('filesIntegration', FILE_KEYS.integration, showIntegration),
  command(
    'fillSudo',
    'terminal',
    () => {
      const pane = activePane()
      if (pane !== undefined) void api.invoke('session:fillSudo', { sessionId: pane.sessionId })
    },
    () => activePane()?.sudo?.canFill === true,
  ),
]

export function commandById(id: CommandId): AppCommand {
  const found = COMMANDS.find((item) => item.id === id)
  if (found === undefined) throw new Error(`Unknown command ${id}`)
  return found
}

/** The command a key press runs, or null for keys the app leaves alone. */
export function commandForKey(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey' | 'code'>,
  inTerminal: boolean,
  commands: readonly AppCommand[] = COMMANDS,
): AppCommand | null {
  return findByKey(event, inTerminal, commands)
}
