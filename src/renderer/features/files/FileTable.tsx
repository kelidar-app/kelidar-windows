import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  File,
  FilePen,
  FileSymlink,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSymlink,
  LockKeyhole,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { FileEntry } from '@shared/sftp'
import { Menu, type MenuAnchor, type MenuEntry } from '@renderer/components/ui/menu'
import { cn } from '@renderer/lib/cn'
import { useFilesStore, type Folder as FolderState } from '@renderer/stores/files'
import { useSettingsStore } from '@renderer/stores/settings'
import {
  askDelete,
  askNewFolder,
  askPermissions,
  askRename,
  copyPath,
  downloadSelected,
  dragOut,
  editSelected,
  FILE_KEYS,
  goUp,
  openEntry,
  refresh,
  showIntegration,
  toggleBookmark,
  toggleFollow,
  uploadDropped,
  uploadPicked,
} from './actions'
import { draggingFiles } from './drag'
import { modeOctal, modeString, sortEntries, type SortKey } from './format'
import { isHiddenName, joinRemote } from './remote-paths'
import { useFormatters } from './use-formatters'

const isFolderEntry = (entry: FileEntry): boolean =>
  entry.kind === 'directory' || entry.linkTarget === 'directory'

function EntryIcon({ entry }: { entry: FileEntry }) {
  const folder = isFolderEntry(entry)
  const Icon =
    entry.kind === 'symlink' ? (folder ? FolderSymlink : FileSymlink) : folder ? Folder : File
  return (
    <Icon
      aria-hidden
      className={cn('size-4 shrink-0', folder ? 'text-primary' : 'text-muted-foreground')}
    />
  )
}

/**
 * The listing of one folder: sortable columns, selection with Ctrl and
 * Shift, the keys in FILE_KEYS, a context menu, files dropped from
 * Explorer (on a folder row: into that folder) and rows dragged out.
 */
export function FileTable({ paneId, folder }: { paneId: string; folder: FolderState }) {
  const { t, i18n } = useTranslation()
  const sort = useFilesStore((state) => state.sort)
  const setSort = useFilesStore((state) => state.setSort)
  const select = useFilesStore((state) => state.select)
  const setCursor = useFilesStore((state) => state.setCursor)
  const showHidden = useSettingsStore((state) => state.settings.filesShowHidden)
  const format = useFormatters()
  const [menu, setMenu] = useState<MenuAnchor | null>(null)
  const [dropRow, setDropRow] = useState<string | null>(null)
  const bodyRef = useRef<HTMLTableSectionElement>(null)
  const typed = useRef({ text: '', at: 0 })

  const collator = useMemo(
    () => new Intl.Collator(i18n.language, { numeric: true, sensitivity: 'base' }),
    [i18n.language],
  )
  const rows = useMemo(
    () =>
      sortEntries(
        showHidden ? folder.entries : folder.entries.filter((entry) => !isHiddenName(entry.name)),
        sort,
        collator.compare,
      ),
    [folder.entries, showHidden, sort, collator],
  )
  const selected = new Set(folder.selected)
  const cursor = rows.some((row) => row.name === folder.cursor)
    ? folder.cursor
    : (rows[0]?.name ?? null)

  const focusRow = (name: string): void => {
    bodyRef.current?.querySelector<HTMLElement>(`[data-file-row="${CSS.escape(name)}"]`)?.focus()
  }

  const moveTo = (index: number, extend: boolean): void => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))]
    if (row === undefined) return
    if (extend) {
      const anchor = folder.anchor ?? cursor ?? row.name
      const from = rows.findIndex((item) => item.name === anchor)
      const to = rows.indexOf(row)
      const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((item) => item.name)
      select(paneId, range, anchor)
      setCursor(paneId, row.name)
    } else {
      select(paneId, [row.name], row.name)
    }
    focusRow(row.name)
  }

  const onRowClick = (event: MouseEvent, name: string): void => {
    if (event.ctrlKey) {
      const next = selected.has(name)
        ? folder.selected.filter((item) => item !== name)
        : [...folder.selected, name]
      select(paneId, next, name)
      setCursor(paneId, name)
    } else if (event.shiftKey) {
      moveTo(
        rows.findIndex((row) => row.name === name),
        true,
      )
    } else {
      select(paneId, [name], name)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>): void => {
    const index = rows.findIndex((row) => row.name === cursor)
    const ctrl = event.ctrlKey && !event.altKey
    const handled = (): void => {
      event.preventDefault()
      event.stopPropagation()
    }
    const key = event.key
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      handled()
      moveTo(index + (key === 'ArrowDown' ? 1 : -1), event.shiftKey)
    } else if (key === 'Home' || key === 'End') {
      handled()
      moveTo(key === 'Home' ? 0 : rows.length - 1, event.shiftKey)
    } else if (key === 'PageDown' || key === 'PageUp') {
      handled()
      moveTo(index + (key === 'PageDown' ? 10 : -10), event.shiftKey)
    } else if (key === 'Enter' && cursor !== null) {
      handled()
      openEntry(paneId, cursor)
    } else if (key === 'Backspace') {
      handled()
      goUp(paneId)
    } else if (key === 'F2') {
      handled()
      askRename(paneId)
    } else if (key === 'Delete') {
      handled()
      askDelete(paneId)
    } else if (key === 'F5') {
      handled()
      refresh(paneId)
    } else if (key === 'F7') {
      handled()
      askNewFolder(paneId)
    } else if (key === 'F6') {
      handled()
      if (event.shiftKey) showIntegration(paneId)
      else toggleFollow(paneId)
    } else if ((key === 'F10' && event.shiftKey) || key === 'ContextMenu') {
      handled()
      const row = bodyRef.current?.querySelector<HTMLElement>(
        `[data-file-row="${CSS.escape(cursor ?? '')}"]`,
      )
      if (row !== null && row !== undefined) setMenu({ element: row })
    } else if (ctrl && event.code === 'KeyA' && !event.shiftKey) {
      handled()
      select(
        paneId,
        rows.map((row) => row.name),
        folder.anchor,
      )
    } else if (ctrl && event.code === 'KeyU' && !event.shiftKey) {
      handled()
      void uploadPicked(paneId)
    } else if (ctrl && event.code === 'KeyS' && !event.shiftKey) {
      handled()
      downloadSelected(paneId)
    } else if (ctrl && event.code === 'KeyI' && !event.shiftKey) {
      handled()
      askPermissions(paneId)
    } else if (ctrl && event.code === 'KeyD' && !event.shiftKey) {
      handled()
      void toggleBookmark(paneId)
    } else if (ctrl && event.code === 'KeyC' && event.shiftKey) {
      handled()
      copyPath(paneId)
    } else if (ctrl && event.code === 'KeyL' && !event.shiftKey) {
      handled()
      useFilesStore.getState().requestPathEdit()
    } else if (key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // Type the first letters of a name to jump to it.
      const now = event.timeStamp
      const text = (now - typed.current.at < 800 ? typed.current.text : '') + key.toLowerCase()
      typed.current = { text, at: now }
      const found = rows.findIndex((row) => row.name.toLowerCase().startsWith(text))
      if (found >= 0) {
        handled()
        moveTo(found, false)
      }
    }
  }

  const sortHeader = (key: SortKey, label: string, className?: string) => {
    const active = sort.key === key
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
        className={cn('sticky top-0 z-10 bg-card px-2 py-1.5 text-start font-medium', className)}
      >
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded hover:text-foreground"
          onClick={() => {
            setSort(key)
          }}
        >
          {label}
          {active &&
            (sort.dir === 'asc' ? (
              <ArrowUp aria-hidden className="size-3" />
            ) : (
              <ArrowDown aria-hidden className="size-3" />
            ))}
        </button>
      </th>
    )
  }

  const one = folder.selected.length === 1
  const some = folder.selected.length > 0
  const selectedFiles = folder.entries.filter(
    (entry) => selected.has(entry.name) && !isFolderEntry(entry),
  )
  const onlyFolder =
    one && folder.entries.some((entry) => entry.name === folder.selected[0] && isFolderEntry(entry))
  const menuEntries: MenuEntry[] = some
    ? [
        ...(onlyFolder
          ? [
              {
                id: 'open',
                label: t('files.open'),
                icon: FolderOpen,
                shortcut: FILE_KEYS.open,
                onSelect: () => {
                  openEntry(paneId, folder.selected[0] ?? '')
                },
              },
            ]
          : []),
        {
          id: 'edit',
          label: t('files.edit.open'),
          icon: FilePen,
          shortcut: onlyFolder ? undefined : FILE_KEYS.open,
          disabled: selectedFiles.length !== 1,
          onSelect: () => {
            editSelected(paneId)
          },
        },
        {
          id: 'download',
          label: t('files.download'),
          icon: Download,
          shortcut: FILE_KEYS.download,
          disabled: selectedFiles.length === 0,
          onSelect: () => {
            downloadSelected(paneId)
          },
        },
        { id: 'sep1', separator: true },
        {
          id: 'rename',
          label: t('files.rename'),
          icon: Pencil,
          shortcut: FILE_KEYS.rename,
          disabled: !one,
          onSelect: () => {
            askRename(paneId)
          },
        },
        {
          id: 'permissions',
          label: t('files.permissions'),
          icon: LockKeyhole,
          shortcut: FILE_KEYS.permissions,
          onSelect: () => {
            askPermissions(paneId)
          },
        },
        {
          id: 'copyPath',
          label: t('files.copyPath'),
          icon: Copy,
          shortcut: FILE_KEYS.copyPath,
          disabled: !one,
          onSelect: () => {
            copyPath(paneId)
          },
        },
        { id: 'sep2', separator: true },
        {
          id: 'delete',
          label: t('files.delete'),
          icon: Trash2,
          shortcut: FILE_KEYS.remove,
          danger: true,
          onSelect: () => {
            askDelete(paneId)
          },
        },
      ]
    : [
        {
          id: 'upload',
          label: t('files.upload'),
          icon: Upload,
          shortcut: FILE_KEYS.upload,
          onSelect: () => {
            void uploadPicked(paneId)
          },
        },
        {
          id: 'newFolder',
          label: t('files.newFolder'),
          icon: FolderPlus,
          shortcut: FILE_KEYS.newFolder,
          onSelect: () => {
            askNewFolder(paneId)
          },
        },
        {
          id: 'refresh',
          label: t('files.refresh'),
          icon: RefreshCw,
          shortcut: FILE_KEYS.refresh,
          onSelect: () => {
            refresh(paneId)
          },
        },
        {
          id: 'copyFolderPath',
          label: t('files.copyFolderPath'),
          icon: Copy,
          onSelect: () => {
            copyPath(paneId)
          },
        },
      ]

  const onDrop = (event: DragEvent, row?: FileEntry): void => {
    if (!draggingFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    setDropRow(null)
    const dir =
      row !== undefined && isFolderEntry(row) && folder.path !== null
        ? joinRemote(folder.path, row.name)
        : undefined
    void uploadDropped(paneId, [...event.dataTransfer.files], dir)
  }

  return (
    <div
      className="min-h-0 flex-1 overflow-auto"
      onContextMenu={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        select(paneId, [], null)
        setMenu({ x: event.clientX, y: event.clientY })
      }}
    >
      <table
        role="grid"
        aria-label={t('files.listLabel', { path: folder.path ?? '' })}
        aria-multiselectable
        className="w-full table-fixed border-collapse text-sm"
      >
        <thead className="text-xs text-muted-foreground">
          <tr>
            {sortHeader('name', t('files.columns.name'), 'w-auto')}
            {sortHeader('size', t('files.columns.size'), 'w-20 text-end')}
            {sortHeader('mtime', t('files.columns.modified'), 'hidden w-36 @md:table-cell')}
            {sortHeader('mode', t('files.columns.permissions'), 'hidden w-24 @lg:table-cell')}
          </tr>
        </thead>
        <tbody ref={bodyRef} data-file-list="" onKeyDown={onKeyDown}>
          {rows.map((entry) => {
            const isSelected = selected.has(entry.name)
            const folderRow = isFolderEntry(entry)
            return (
              <tr
                key={entry.name}
                data-file-row={entry.name}
                data-kind={entry.kind}
                aria-selected={isSelected}
                tabIndex={entry.name === cursor ? 0 : -1}
                draggable={!folderRow}
                onFocus={() => {
                  if (folder.cursor !== entry.name) setCursor(paneId, entry.name)
                }}
                onClick={(event) => {
                  onRowClick(event, entry.name)
                }}
                onDoubleClick={() => {
                  openEntry(paneId, entry.name)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!isSelected) select(paneId, [entry.name], entry.name)
                  setMenu({ x: event.clientX, y: event.clientY })
                }}
                onDragStart={(event) => {
                  // Windows takes the drag over once main has fetched the files.
                  event.preventDefault()
                  const names = isSelected ? selectedFiles.map((item) => item.name) : [entry.name]
                  void dragOut(paneId, names)
                }}
                onDragOver={(event) => {
                  if (!draggingFiles(event)) return
                  event.preventDefault()
                  const target = folderRow ? entry.name : null
                  if (dropRow !== target) setDropRow(target)
                }}
                onDrop={(event) => {
                  onDrop(event, entry)
                }}
                className={cn(
                  'cursor-default outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                  isSelected ? 'bg-primary/15' : 'hover:bg-muted',
                  dropRow === entry.name && 'bg-primary/25 ring-2 ring-primary ring-inset',
                )}
              >
                <td className="truncate px-2 py-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <EntryIcon entry={entry} />
                    <span dir="auto" className="truncate">
                      {entry.name}
                    </span>
                  </span>
                </td>
                <td className="px-2 py-1 text-end text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                  {folderRow ? '' : format.size(entry.size)}
                </td>
                <td className="hidden truncate px-2 py-1 text-xs text-muted-foreground @md:table-cell">
                  {entry.mtime > 0 ? format.date(entry.mtime) : ''}
                </td>
                <td
                  dir="ltr"
                  title={modeOctal(entry.mode)}
                  className="hidden px-2 py-1 text-start font-mono text-xs text-muted-foreground @lg:table-cell"
                >
                  {modeString(entry.mode)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {rows.length === 0 && (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">
          {folder.entries.length === 0 ? t('files.empty') : t('files.onlyHidden')}
        </p>
      )}
      {folder.omitted > 0 && (
        <p role="status" className="px-4 py-2 text-xs text-muted-foreground">
          {t('files.omitted', { count: folder.omitted })}
        </p>
      )}
      {menu !== null && (
        <Menu
          anchor={menu}
          entries={menuEntries}
          label={t('files.menuLabel')}
          onClose={() => {
            setMenu(null)
          }}
        />
      )}
    </div>
  )
}
