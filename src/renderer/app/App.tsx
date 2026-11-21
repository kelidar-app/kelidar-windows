import { useEffect } from 'react'
import { FileDialogs } from '@renderer/features/files/FileDialogs'
import { startTransferEvents } from '@renderer/features/files/transfer-events'
import { GroupFormDialog } from '@renderer/features/hosts/GroupForm'
import { HostFormDialog } from '@renderer/features/hosts/HostForm'
import { HostsView } from '@renderer/features/hosts/HostsView'
import { TunnelFormDialog } from '@renderer/features/tunnels/TunnelForm'
import { TunnelsView } from '@renderer/features/tunnels/TunnelsView'
import { KeychainDialogs } from '@renderer/features/keychain/KeychainDialogs'
import { KeychainView } from '@renderer/features/keychain/KeychainView'
import { useFirstRunImport } from '@renderer/features/import/first-run'
import { ImportDialogs } from '@renderer/features/import/ImportDialogs'
import { LockScreen } from '@renderer/features/security/LockScreen'
import { SecurityDialogs } from '@renderer/features/security/SecurityDialogs'
import { PromptDialogs } from '@renderer/features/sessions/PromptDialogs'
import { SettingsView } from '@renderer/features/settings/SettingsView'
import { Workspace } from '@renderer/features/terminal/Workspace'
import { PasteGuardDialog } from '@renderer/features/terminal/PasteGuardDialog'
import { RestartDialog } from '@renderer/features/settings/RestartDialog'
import { subscribeToEdits } from '@renderer/stores/edits'
import { subscribeToHostOs } from '@renderer/stores/hosts'
import { subscribeToTunnels } from '@renderer/stores/tunnels'
import { subscribeToUpdates } from '@renderer/stores/updates'
import { subscribeToPrompts } from '@renderer/stores/prompts'
import { subscribeToVault, useVaultStore } from '@renderer/stores/security'
import { HOME_TAB, startTabs, useTabsStore } from '@renderer/stores/tabs'
import { useUiStore } from '@renderer/stores/ui'
import { cn } from '@renderer/lib/cn'
import { CommandPalette } from './CommandPalette'
import { Notice } from './Notice'
import { ShortcutsDialog } from './ShortcutsDialog'
import { useGlobalShortcuts } from './shortcuts'
import { Sidebar } from './Sidebar'
import { TitleBar } from './TitleBar'
import { useTitleBarOverlaySync } from './title-bar-overlay'
import { useTraySync } from './tray-sync'

export function App() {
  useGlobalShortcuts()
  useTitleBarOverlaySync()
  useTraySync()
  const section = useUiStore((state) => state.section)
  const activeId = useTabsStore((state) => state.activeId)
  const locked = useVaultStore((state) => state.status.state === 'locked')
  useEffect(() => {
    startTabs()
    const stopPrompts = subscribeToPrompts()
    const stopVault = subscribeToVault()
    const stopHostOs = subscribeToHostOs()
    const stopUpdates = subscribeToUpdates()
    const stopTransfers = startTransferEvents()
    const stopEdits = subscribeToEdits()
    const stopTunnels = subscribeToTunnels()
    return () => {
      stopTunnels()
      stopEdits()
      stopTransfers()
      stopUpdates()
      stopPrompts()
      stopVault()
      stopHostOs()
    }
  }, [])
  useFirstRunImport()

  const homeActive = activeId === HOME_TAB
  return (
    <>
      {locked && <LockScreen />}
      <AppShell hidden={locked} homeActive={homeActive} section={section} />
    </>
  )
}

/**
 * Everything but the lock screen. While locked it stays mounted (terminals
 * keep their scrollback and connections) but is hidden and inert, and no
 * dialog is shown: a modal would cover the lock screen.
 */
function AppShell({
  hidden,
  homeActive,
  section,
}: {
  hidden: boolean
  homeActive: boolean
  section: ReturnType<typeof useUiStore.getState>['section']
}) {
  return (
    <div
      data-app-shell=""
      inert={hidden}
      aria-hidden={hidden}
      className={cn('h-full flex-col bg-background text-foreground', hidden ? 'hidden' : 'flex')}
    >
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col">
          {!hidden && homeActive && section === 'hosts' && <HostsView />}
          {!hidden && homeActive && section === 'keychain' && <KeychainView />}
          {!hidden && homeActive && section === 'tunnels' && <TunnelsView />}
          {!hidden && homeActive && section === 'settings' && <SettingsView />}
          {/* Terminals stay mounted while hidden, so their scrollback survives. */}
          <Workspace />
        </main>
      </div>
      {!hidden && (
        <>
          <HostFormDialog />
          <GroupFormDialog />
          <KeychainDialogs />
          <SecurityDialogs />
          <ImportDialogs />
          <RestartDialog />
          <PromptDialogs />
          <PasteGuardDialog />
          <FileDialogs />
          <TunnelFormDialog />
          <CommandPalette />
          <ShortcutsDialog />
          <Notice />
        </>
      )}
    </div>
  )
}
