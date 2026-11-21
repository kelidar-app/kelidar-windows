import type { ErrorCode } from '@shared/errors'
import type { FileEntry, LocalFile } from '@shared/sftp'
import { api } from '@renderer/lib/api'
import { useEditsStore } from '@renderer/stores/edits'
import { useFilesStore, type Folder } from '@renderer/stores/files'
import { useHostsStore } from '@renderer/stores/hosts'
import { showNotice } from '@renderer/stores/notice'
import { useSettingsStore } from '@renderer/stores/settings'
import { activePaneId, useTabsStore, type Pane } from '@renderer/stores/tabs'
import { useTransfersStore } from '@renderer/stores/transfers'
import { joinRemote, parentOf } from './remote-paths'

/** Keys in the file list. The shortcut cheat sheet and the menus show them too. */
export const FILE_KEYS = {
  open: 'Enter',
  up: 'Backspace',
  rename: 'F2',
  remove: 'Delete',
  refresh: 'F5',
  newFolder: 'F7',
  upload: 'Ctrl+U',
  download: 'Ctrl+S',
  permissions: 'Ctrl+I',
  bookmark: 'Ctrl+D',
  goTo: 'Ctrl+L',
  copyPath: 'Ctrl+Shift+C',
  selectAll: 'Ctrl+A',
  menu: 'Shift+F10',
  follow: 'F6',
  integration: 'Shift+F6',
} as const

type Result = { ok: true } | { ok: false; code: ErrorCode }

export function paneOf(paneId: string): Pane | undefined {
  return useTabsStore.getState().panes[paneId]
}

export function folderOf(paneId: string): Folder | undefined {
  return useFilesStore.getState().folders[paneId]
}

/** The pane the files panel of the active tab shows, while that panel is open. */
export function activeFilesPane(): string | undefined {
  const { tabs, activeId } = useTabsStore.getState()
  const tab = tabs.find((item) => item.id === activeId)
  if (tab?.filesOpen !== true) return undefined
  const id = activePaneId()
  return id !== undefined && folderOf(id)?.path != null ? id : undefined
}

export function selectedEntries(paneId: string): FileEntry[] {
  const folder = folderOf(paneId)
  if (folder === undefined) return []
  const names = new Set(folder.selected)
  return folder.entries.filter((entry) => names.has(entry.name))
}

const isFolder = (entry: FileEntry): boolean =>
  entry.kind === 'directory' || entry.linkTarget === 'directory'

function fail(code: ErrorCode): Result {
  showNotice({ kind: 'error', code })
  return { ok: false, code }
}

/** Enter on a row: a folder opens; a file opens in the user's editor. */
export function openEntry(paneId: string, name: string): void {
  const folder = folderOf(paneId)
  const entry = folder?.entries.find((item) => item.name === name)
  if (folder?.path == null || entry === undefined) return
  if (isFolder(entry)) {
    void useFilesStore.getState().open(paneId, folder.sessionId, joinRemote(folder.path, name))
  } else {
    void editEntry(paneId, name)
  }
}

/**
 * "Open in editor": main fetches the file to a private folder, opens it in
 * the default app (Notepad for anything Windows would run) and uploads every
 * save.
 */
export async function editEntry(paneId: string, name: string): Promise<void> {
  const folder = folderOf(paneId)
  if (folder?.path == null) return
  const result = await api.invoke('edit:open', {
    sessionId: folder.sessionId,
    path: joinRemote(folder.path, name),
  })
  if (!result.ok) {
    fail(result.error.code)
    return
  }
  useEditsStore.getState().apply(result.data)
}

export function editSelected(paneId: string): void {
  const files = selectedEntries(paneId).filter((entry) => !isFolder(entry))
  const [first] = files
  if (first !== undefined) void editEntry(paneId, first.name)
}

export function goTo(paneId: string, path: string | undefined): void {
  const folder = folderOf(paneId)
  if (folder === undefined) return
  void useFilesStore.getState().open(paneId, folder.sessionId, path)
}

export function goUp(paneId: string): void {
  const path = folderOf(paneId)?.path
  if (path == null || path === '/') return
  goTo(paneId, parentOf(path))
}

export function refresh(paneId: string): void {
  void useFilesStore.getState().refresh(paneId)
}

/** Upload, step 1 from the button: main's open dialog. */
export async function uploadPicked(paneId: string): Promise<void> {
  const result = await api.invoke('files:pickUpload')
  if (!result.ok) {
    fail(result.error.code)
    return
  }
  if (result.data.length > 0) await uploadFiles(paneId, result.data)
}

/** Upload, step 1 from a drop on the panel or a terminal: the dropped files. */
export async function uploadDropped(paneId: string, files: readonly File[], dir?: string) {
  if (files.length === 0) return
  const result = await api.grantDroppedFiles(files)
  if (!result.ok) {
    fail(result.error.code)
    return
  }
  if (result.data.length > 0) await uploadFiles(paneId, result.data, dir)
}

/**
 * Upload, step 2: asks before replacing files of the same name, then
 * queues. `dir` defaults to the folder shown.
 */
export async function uploadFiles(paneId: string, files: readonly LocalFile[], dir?: string) {
  const folder = folderOf(paneId)
  const sessionId = paneOf(paneId)?.sessionId
  const target = dir ?? folder?.path ?? undefined
  if (sessionId === undefined || target === undefined) return
  let names: Set<string>
  if (folder !== undefined && target === folder.path && folder.sessionId === sessionId) {
    names = new Set(folder.entries.map((entry) => entry.name))
  } else {
    const listing = await api.invoke('sftp:list', { sessionId, path: target })
    if (!listing.ok) {
      fail(listing.error.code)
      return
    }
    names = new Set(listing.data.entries.map((entry) => entry.name))
  }
  const existing = files.filter((file) => names.has(file.name)).map((file) => file.name)
  if (existing.length > 0) {
    useFilesStore
      .getState()
      .showDialog({ kind: 'overwrite', paneId, dir: target, files: [...files], existing })
    return
  }
  await queueUpload(
    paneId,
    target,
    files.map((file) => file.token),
    false,
  )
}

/**
 * Files dropped on a terminal go to the folder its shell is in (with folder
 * tracking set up); otherwise the user says where.
 */
export async function dropOnTerminal(paneId: string, dropped: readonly File[]): Promise<void> {
  const sessionId = paneOf(paneId)?.sessionId
  if (sessionId === undefined || dropped.length === 0) return
  const granted = await api.grantDroppedFiles(dropped)
  if (!granted.ok) {
    fail(granted.error.code)
    return
  }
  if (granted.data.length === 0) return
  const cwd = useFilesStore.getState().cwd[paneId]
  if (cwd !== undefined) {
    await uploadFiles(paneId, granted.data, cwd)
    return
  }
  let suggested = folderOf(paneId)?.path ?? undefined
  if (suggested === undefined) {
    const home = await api.invoke('sftp:list', { sessionId })
    if (!home.ok) {
      fail(home.error.code)
      return
    }
    suggested = home.data.path
  }
  useFilesStore
    .getState()
    .showDialog({ kind: 'uploadTarget', paneId, files: granted.data, suggested })
}

/** The overwrite dialog's answer: replace those files, or upload only the new ones. */
export async function answerOverwrite(
  paneId: string,
  dir: string,
  files: readonly LocalFile[],
  existing: readonly string[],
  replace: boolean,
): Promise<void> {
  const taken = new Set(existing)
  const fresh = files.filter((file) => !taken.has(file.name)).map((file) => file.token)
  const replaced = files.filter((file) => taken.has(file.name)).map((file) => file.token)
  if (fresh.length > 0) await queueUpload(paneId, dir, fresh, false)
  if (replace && replaced.length > 0) await queueUpload(paneId, dir, replaced, true)
}

async function queueUpload(paneId: string, dir: string, tokens: string[], overwrite: boolean) {
  const sessionId = paneOf(paneId)?.sessionId
  if (sessionId === undefined || tokens.length === 0) return
  const result = await api.invoke('transfer:upload', {
    sessionId,
    remoteDir: dir,
    files: tokens,
    overwrite,
  })
  if (!result.ok) {
    fail(result.error.code)
    return
  }
  const transfers = useTransfersStore.getState()
  for (const view of result.data) transfers.apply(view)
  transfers.setExpanded(true)
}

export async function downloadNames(paneId: string, names: readonly string[]): Promise<void> {
  const folder = folderOf(paneId)
  if (folder?.path == null) return
  const files = folder.entries.filter((entry) => names.includes(entry.name) && !isFolder(entry))
  if (files.length === 0) {
    if (names.length > 0) fail('SFTP_IS_DIRECTORY')
    return
  }
  const path = folder.path
  const result = await api.invoke('transfer:download', {
    sessionId: folder.sessionId,
    paths: files.map((entry) => joinRemote(path, entry.name)),
  })
  if (!result.ok) {
    fail(result.error.code)
    return
  }
  const transfers = useTransfersStore.getState()
  for (const view of result.data) transfers.apply(view)
  if (result.data.length > 0) transfers.setExpanded(true)
}

export function downloadSelected(paneId: string): void {
  void downloadNames(
    paneId,
    selectedEntries(paneId).map((entry) => entry.name),
  )
}

/** Dragging rows out to File Explorer: main fetches them, then Windows takes over. */
export async function dragOut(paneId: string, names: readonly string[]): Promise<void> {
  const folder = folderOf(paneId)
  if (folder?.path == null) return
  const path = folder.path
  const result = await api.invoke('files:dragOut', {
    sessionId: folder.sessionId,
    paths: names.map((name) => joinRemote(path, name)),
  })
  if (!result.ok) fail(result.error.code)
}

export async function makeFolder(paneId: string, name: string): Promise<Result> {
  const folder = folderOf(paneId)
  if (folder?.path == null) return { ok: false, code: 'SFTP_NOT_FOUND' }
  const result = await api.invoke('sftp:mkdir', {
    sessionId: folder.sessionId,
    path: joinRemote(folder.path, name.trim()),
  })
  if (!result.ok) return { ok: false, code: result.error.code }
  await useFilesStore.getState().refresh(paneId)
  useFilesStore.getState().select(paneId, [name.trim()], name.trim())
  return { ok: true }
}

export async function renameEntry(paneId: string, from: string, to: string): Promise<Result> {
  const folder = folderOf(paneId)
  if (folder?.path == null) return { ok: false, code: 'SFTP_NOT_FOUND' }
  const result = await api.invoke('sftp:rename', {
    sessionId: folder.sessionId,
    from: joinRemote(folder.path, from),
    to: joinRemote(folder.path, to.trim()),
  })
  if (!result.ok) return { ok: false, code: result.error.code }
  await useFilesStore.getState().refresh(paneId)
  useFilesStore.getState().select(paneId, [to.trim()], to.trim())
  return { ok: true }
}

export async function removeEntries(paneId: string, names: readonly string[]): Promise<Result> {
  const folder = folderOf(paneId)
  if (folder?.path == null) return { ok: false, code: 'SFTP_NOT_FOUND' }
  const path = folder.path
  for (const name of names) {
    const result = await api.invoke('sftp:delete', {
      sessionId: folder.sessionId,
      path: joinRemote(path, name),
    })
    if (!result.ok) {
      await useFilesStore.getState().refresh(paneId)
      return { ok: false, code: result.error.code }
    }
  }
  await useFilesStore.getState().refresh(paneId)
  return { ok: true }
}

export async function changeMode(
  paneId: string,
  names: readonly string[],
  mode: number,
): Promise<Result> {
  const folder = folderOf(paneId)
  if (folder?.path == null) return { ok: false, code: 'SFTP_NOT_FOUND' }
  const path = folder.path
  for (const name of names) {
    const result = await api.invoke('sftp:chmod', {
      sessionId: folder.sessionId,
      path: joinRemote(path, name),
      mode,
    })
    if (!result.ok) {
      await useFilesStore.getState().refresh(paneId)
      return { ok: false, code: result.error.code }
    }
  }
  await useFilesStore.getState().refresh(paneId)
  return { ok: true }
}

// --- Dialogs and small actions ----------------------------------------------

export function askNewFolder(paneId: string): void {
  useFilesStore.getState().showDialog({ kind: 'mkdir', paneId })
}

export function askRename(paneId: string): void {
  const [entry] = selectedEntries(paneId)
  if (entry !== undefined)
    useFilesStore.getState().showDialog({ kind: 'rename', paneId, name: entry.name })
}

export function askDelete(paneId: string): void {
  const names = selectedEntries(paneId).map((entry) => entry.name)
  if (names.length > 0) useFilesStore.getState().showDialog({ kind: 'delete', paneId, names })
}

export function askPermissions(paneId: string): void {
  const entries = selectedEntries(paneId)
  const first = entries[0]
  if (first === undefined) return
  useFilesStore.getState().showDialog({
    kind: 'chmod',
    paneId,
    names: entries.map((entry) => entry.name),
    mode: first.mode,
  })
}

/** The selected entry's path (or the folder's) on the clipboard. */
export function copyPath(paneId: string): void {
  const folder = folderOf(paneId)
  if (folder?.path == null) return
  const [entry] = selectedEntries(paneId)
  const text = entry === undefined ? folder.path : joinRemote(folder.path, entry.name)
  void api.invoke('clipboard:writeText', { text }).then((result) => {
    if (result.ok) showNotice({ kind: 'info', key: 'files.pathCopied' })
  })
}

/**
 * "Follow the terminal" on or off. Turning it on before the shell reports
 * its folder opens the setup (the lines for ~/.bashrc).
 */
export function toggleFollow(paneId: string): void {
  const settings = useSettingsStore.getState()
  const next = !settings.settings.filesFollowTerminal
  void settings.update({ filesFollowTerminal: next })
  const cwd = useFilesStore.getState().cwd[paneId]
  if (next && cwd === undefined) {
    useFilesStore.getState().showDialog({ kind: 'integration', paneId })
  } else if (next && cwd !== undefined) goTo(paneId, cwd)
}

export function showIntegration(paneId: string): void {
  useFilesStore.getState().showDialog({ kind: 'integration', paneId })
}

/** The saved host behind a pane, for bookmarks (Quick Connect sessions have none). */
export function hostOfPane(paneId: string): string | undefined {
  const source = paneOf(paneId)?.source
  return source?.kind === 'host' ? source.hostId : undefined
}

export function bookmarksOf(paneId: string): string[] {
  const hostId = hostOfPane(paneId)
  return useHostsStore.getState().hosts.find((host) => host.id === hostId)?.bookmarks ?? []
}

/** Adds the folder shown to the host's bookmarks, or removes it. */
export async function toggleBookmark(paneId: string, path?: string): Promise<void> {
  const hostId = hostOfPane(paneId)
  const target = path ?? folderOf(paneId)?.path ?? undefined
  if (hostId === undefined || target === undefined) return
  const current = bookmarksOf(paneId)
  const next = current.includes(target)
    ? current.filter((item) => item !== target)
    : [...current, target]
  const result = await useHostsStore.getState().setBookmarks(hostId, next)
  if (!result.ok) fail(result.code)
}
