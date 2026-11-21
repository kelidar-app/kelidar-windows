import { create } from 'zustand'
import type { ErrorCode } from '@shared/errors'
import type { FileEntry, LocalFile } from '@shared/sftp'
import type { Sort, SortKey } from '@renderer/features/files/format'
import { api } from '@renderer/lib/api'

/** What the files panel shows for one terminal pane. */
export interface Folder {
  /** The session the listing came from (a reconnect gives the pane a new one). */
  sessionId: string
  /** The folder shown; null before the first listing. */
  path: string | null
  /** The user's home folder on the server, learned from the first listing. */
  home: string | null
  entries: FileEntry[]
  omitted: number
  loading: boolean
  error: ErrorCode | null
  /** Names of the selected entries. */
  selected: string[]
  /** Where a Shift+click or Shift+Arrow selection starts. */
  anchor: string | null
  /** The row with keyboard focus. */
  cursor: string | null
}

/** The dialogs of the files panel; one at a time. */
export type FilesDialog =
  | { kind: 'mkdir'; paneId: string }
  | { kind: 'rename'; paneId: string; name: string }
  | { kind: 'delete'; paneId: string; names: string[] }
  | { kind: 'chmod'; paneId: string; names: string[]; mode: number }
  | { kind: 'overwrite'; paneId: string; dir: string; files: LocalFile[]; existing: string[] }
  /** Files dropped on a terminal whose folder is unknown: where to? */
  | { kind: 'uploadTarget'; paneId: string; files: LocalFile[]; suggested: string }
  /** The lines that make the shell report its folder, with "Add to ~/.bashrc". */
  | { kind: 'integration'; paneId: string }

interface FilesState {
  folders: Record<string, Folder>
  /** Each terminal pane's folder, as its shell reports it (OSC 7). */
  cwd: Record<string, string>
  setCwd: (paneId: string, path: string) => void
  sort: Sort
  dialog: FilesDialog | null
  /** Increments when the file list should take focus. */
  focusRequest: number
  /** Increments when the path box should open for typing (Ctrl+L). */
  editPathRequest: number
  requestFocus: () => void
  requestPathEdit: () => void
  /** Lists `path` (the home folder when omitted) for a pane. */
  open: (paneId: string, sessionId: string, path?: string) => Promise<boolean>
  refresh: (paneId: string) => Promise<void>
  select: (paneId: string, names: string[], anchor?: string | null) => void
  setCursor: (paneId: string, name: string | null) => void
  setSort: (key: SortKey) => void
  showDialog: (dialog: FilesDialog) => void
  closeDialog: () => void
  forget: (paneId: string) => void
}

const empty = (sessionId: string): Folder => ({
  sessionId,
  path: null,
  home: null,
  entries: [],
  omitted: 0,
  loading: false,
  error: null,
  selected: [],
  anchor: null,
  cursor: null,
})

/** Listing requests per pane; a slower, older answer never replaces a newer one. */
const requests = new Map<string, number>()

export const useFilesStore = create<FilesState>()((set, get) => {
  const update = (paneId: string, change: (folder: Folder) => Partial<Folder>): void => {
    set((state) => {
      const folder = state.folders[paneId]
      return folder === undefined
        ? {}
        : { folders: { ...state.folders, [paneId]: { ...folder, ...change(folder) } } }
    })
  }

  return {
    folders: {},
    cwd: {},
    sort: { key: 'name', dir: 'asc' },

    setCwd: (paneId, path) => {
      if (get().cwd[paneId] === path) return
      set((state) => ({ cwd: { ...state.cwd, [paneId]: path } }))
    },
    dialog: null,
    focusRequest: 0,
    editPathRequest: 0,

    requestFocus: () => {
      set((state) => ({ focusRequest: state.focusRequest + 1 }))
    },

    requestPathEdit: () => {
      set((state) => ({ editPathRequest: state.editPathRequest + 1 }))
    },

    open: async (paneId, sessionId, path) => {
      const ticket = (requests.get(paneId) ?? 0) + 1
      requests.set(paneId, ticket)
      set((state) => {
        const before = state.folders[paneId]
        const folder =
          before?.sessionId === sessionId
            ? before
            : {
                ...empty(sessionId),
                ...(before === undefined ? {} : { path: before.path, home: before.home }),
              }
        return {
          folders: { ...state.folders, [paneId]: { ...folder, sessionId, loading: true } },
        }
      })
      const result = await api.invoke(
        'sftp:list',
        path === undefined ? { sessionId } : { sessionId, path },
      )
      if (requests.get(paneId) !== ticket) return false
      if (!result.ok) {
        update(paneId, () => ({ loading: false, error: result.error.code }))
        return false
      }
      update(paneId, (folder) => {
        const same = folder.path === result.data.path
        const names = new Set(result.data.entries.map((entry) => entry.name))
        const selected = same ? folder.selected.filter((name) => names.has(name)) : []
        const cursor =
          same && folder.cursor !== null && names.has(folder.cursor) ? folder.cursor : null
        return {
          path: result.data.path,
          home: folder.home ?? (path === undefined ? result.data.path : null),
          entries: result.data.entries,
          omitted: result.data.omitted,
          loading: false,
          error: null,
          selected,
          anchor: same ? folder.anchor : null,
          cursor,
        }
      })
      return true
    },

    refresh: async (paneId) => {
      const folder = get().folders[paneId]
      if (folder === undefined) return
      await get().open(paneId, folder.sessionId, folder.path ?? undefined)
    },

    select: (paneId, names, anchor) => {
      update(paneId, (folder) => ({
        selected: names,
        ...(anchor === undefined ? {} : { anchor }),
        cursor: names.at(-1) ?? folder.cursor,
      }))
    },

    setCursor: (paneId, name) => {
      update(paneId, () => ({ cursor: name }))
    },

    setSort: (key) => {
      set((state) => ({
        sort:
          state.sort.key === key
            ? { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' }
            : { key, dir: key === 'name' ? 'asc' : 'desc' },
      }))
    },

    showDialog: (dialog) => {
      set({ dialog })
    },

    closeDialog: () => {
      // Back to the file list, where the dialog was opened from.
      set((state) => ({ dialog: null, focusRequest: state.focusRequest + 1 }))
    },

    forget: (paneId) => {
      requests.delete(paneId)
      set((state) => ({
        folders: Object.fromEntries(Object.entries(state.folders).filter(([id]) => id !== paneId)),
        cwd: Object.fromEntries(Object.entries(state.cwd).filter(([id]) => id !== paneId)),
      }))
    },
  }
})
