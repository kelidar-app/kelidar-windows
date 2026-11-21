import {
  ArrowUp,
  Bookmark,
  BookmarkCheck,
  BookmarkPlus,
  ChevronRight,
  CircleAlert,
  Ellipsis,
  Eye,
  EyeOff,
  FolderPlus,
  Link,
  LoaderCircle,
  RefreshCw,
  Terminal,
  Unlink,
  Upload,
  X,
} from 'lucide-react'
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { MAX_FILES_PANEL_WIDTH, MIN_FILES_PANEL_WIDTH } from '@shared/settings'
import { Button } from '@renderer/components/ui/button'
import { Menu, type MenuAnchor, type MenuEntry } from '@renderer/components/ui/menu'
import { cn } from '@renderer/lib/cn'
import { useFilesStore, type Folder } from '@renderer/stores/files'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSettingsStore } from '@renderer/stores/settings'
import { useTabsStore, type Pane, type TerminalTab } from '@renderer/stores/tabs'
import {
  askNewFolder,
  bookmarksOf,
  FILE_KEYS,
  goTo,
  goUp,
  hostOfPane,
  toggleFollow,
  refresh,
  toggleBookmark,
  uploadDropped,
  uploadPicked,
} from './actions'
import { draggingFiles } from './drag'
import { FileTable } from './FileTable'
import { crumbs, resolveTyped } from './remote-paths'
import { EditsList } from './EditsList'
import { TransfersList } from './TransfersList'

const label = (text: string, shortcut: string): string => `${text} (${shortcut})`

/** The files panel beside a tab's terminal: the focused pane's server. */
export function FilesPanel({ tab }: { tab: TerminalTab }) {
  const { t } = useTranslation()
  const pane = useTabsStore((state) => state.panes[tab.focusedPaneId])
  const folder = useFilesStore((state) => (pane === undefined ? undefined : state.folders[pane.id]))
  const width = useSettingsStore((state) => state.settings.filesPanelWidth)
  const [draftWidth, setDraftWidth] = useState<number | null>(null)
  const [dropping, setDropping] = useState(false)
  const toggleFiles = useTabsStore((state) => state.toggleFiles)
  const focusRequest = useFilesStore((state) => state.focusRequest)
  const panelRef = useRef<HTMLElement>(null)

  // First listing, and a new listing after "Connect again" (a new session).
  const ready = pane?.state === 'ready'
  const follow = useSettingsStore((state) => state.settings.filesFollowTerminal)
  const cwd = useFilesStore((state) => (pane === undefined ? undefined : state.cwd[pane.id]))
  useEffect(() => {
    if (pane === undefined || !ready) return
    const current = useFilesStore.getState().folders[pane.id]
    if (current === undefined || current.sessionId !== pane.sessionId || current.error !== null) {
      const start = current?.path ?? (follow ? cwd : undefined) ?? undefined
      void useFilesStore.getState().open(pane.id, pane.sessionId, start)
    }
  }, [pane?.id, pane?.sessionId, ready, pane, follow, cwd])

  // Follow the terminal: the shell reported a new folder (OSC 7).
  useEffect(() => {
    if (!follow || cwd === undefined || pane === undefined || !ready) return
    const current = useFilesStore.getState().folders[pane.id]
    if (current?.path != null && current.path !== cwd && !current.loading) {
      void useFilesStore.getState().open(pane.id, pane.sessionId, cwd)
    }
  }, [follow, cwd, pane, ready])

  // "Show files" from the keyboard, or a dialog closed: focus the list, once it is there.
  const wantsFocus = useRef(false)
  const focusList = (): void => {
    const row = panelRef.current?.querySelector<HTMLElement>('[data-file-row][tabindex="0"]')
    if (row === null || row === undefined) return
    row.focus()
    wantsFocus.current = false
  }
  useEffect(() => {
    if (focusRequest === 0) return
    wantsFocus.current = true
    focusList()
  }, [focusRequest])
  // The listing arrived, or the focused row went away (a new folder, a delete).
  const entries = folder?.entries
  useEffect(() => {
    const active = document.activeElement
    if (wantsFocus.current || active === null || active === document.body) focusList()
  }, [entries])

  const onDragOver = (event: DragEvent): void => {
    if (!draggingFiles(event) || pane === undefined || folder?.path == null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dropping) setDropping(true)
  }

  return (
    <aside
      ref={panelRef}
      aria-label={t('files.title')}
      data-files-panel=""
      style={{ width: draftWidth ?? width }}
      className="@container relative flex min-h-0 shrink-0 flex-col border-s border-border bg-card text-card-foreground"
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(event) => {
        if (!draggingFiles(event) || pane === undefined) return
        event.preventDefault()
        setDropping(false)
        void uploadDropped(pane.id, [...event.dataTransfer.files])
      }}
    >
      <Resizer
        width={width}
        panel={panelRef}
        onDraft={setDraftWidth}
        onDone={(next) => {
          setDraftWidth(null)
          void useSettingsStore.getState().update({ filesPanelWidth: next })
        }}
      />
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <h2 className="min-w-0 flex-1 truncate px-1 text-sm font-semibold" dir="auto">
          {pane === undefined ? t('files.title') : t('files.titleFor', { name: pane.title })}
        </h2>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('files.close')}
          title={t('files.close')}
          onClick={() => {
            toggleFiles(tab.id, false)
          }}
        >
          <X aria-hidden />
        </Button>
      </div>
      {pane === undefined || folder?.path == null ? (
        <PanelStatus pane={pane} folder={folder} />
      ) : (
        <>
          <Toolbar pane={pane} folder={folder} />
          <PathBar paneId={pane.id} folder={folder} />
          {folder.error !== null && <ErrorBar paneId={pane.id} folder={folder} />}
          <div
            className={cn('relative flex min-h-0 flex-1 flex-col', folder.loading && 'opacity-70')}
          >
            <FileTable paneId={pane.id} folder={folder} />
          </div>
        </>
      )}
      <EditsList />
      <TransfersList />
      {dropping && (
        <div
          data-files-drop=""
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-primary bg-primary/10"
        >
          <span dir="auto" className="rounded-md bg-card px-3 py-2 text-sm font-medium shadow">
            {t('files.dropHere', { path: folder?.path ?? '' })}
          </span>
        </div>
      )}
    </aside>
  )
}

/** Before the first listing: connecting, reconnecting, or a failure with "Try again". */
function PanelStatus({ pane, folder }: { pane: Pane | undefined; folder: Folder | undefined }) {
  const { t } = useTranslation()
  if (pane !== undefined && folder?.error != null) {
    return (
      <div role="alert" className="flex flex-col gap-3 px-4 py-6 text-sm">
        <p className="flex items-start gap-2 text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{t(`errors.${folder.error}`)}</span>
        </p>
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => {
            void useFilesStore.getState().open(pane.id, pane.sessionId)
          }}
        >
          <RefreshCw aria-hidden />
          {t('files.tryAgain')}
        </Button>
      </div>
    )
  }
  const text =
    pane === undefined
      ? t('files.noPane')
      : pane.state === 'ready'
        ? t('files.loading')
        : pane.state === 'closed' || pane.state === 'error'
          ? t('files.disconnected')
          : t('files.waiting')
  const busy = pane !== undefined && pane.state !== 'closed' && pane.state !== 'error'
  return (
    <p role="status" className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
      {busy && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
      {text}
    </p>
  )
}

function ErrorBar({ paneId, folder }: { paneId: string; folder: Folder }) {
  const { t } = useTranslation()
  if (folder.error === null) return null
  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-2 text-xs"
    >
      <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
      <span className="min-w-0 flex-1">{t(`errors.${folder.error}`)}</span>
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-xs"
        onClick={() => {
          refresh(paneId)
        }}
      >
        {t('files.tryAgain')}
      </Button>
    </div>
  )
}

function Toolbar({ pane, folder }: { pane: Pane; folder: Folder }) {
  const { t } = useTranslation()
  const showHidden = useSettingsStore((state) => state.settings.filesShowHidden)
  // Re-render when the host's bookmarks change.
  useHostsStore((state) => state.hosts)
  const [menu, setMenu] = useState<MenuAnchor | null>(null)
  const [more, setMore] = useState<MenuAnchor | null>(null)
  const hostId = hostOfPane(pane.id)
  const bookmarks = bookmarksOf(pane.id)
  const follow = useSettingsStore((state) => state.settings.filesFollowTerminal)
  const tracked = useFilesStore((state) => state.cwd[pane.id] !== undefined)
  const following = follow && tracked
  const marked = folder.path !== null && bookmarks.includes(folder.path)

  const bookmarkEntries: MenuEntry[] = [
    {
      id: 'toggle',
      label: marked ? t('files.bookmarks.remove') : t('files.bookmarks.add'),
      icon: marked ? BookmarkCheck : BookmarkPlus,
      shortcut: FILE_KEYS.bookmark,
      disabled: hostId === undefined,
      onSelect: () => {
        void toggleBookmark(pane.id)
      },
    },
    ...(folder.home === null
      ? []
      : [
          {
            id: 'home',
            label: t('files.bookmarks.home'),
            onSelect: () => {
              goTo(pane.id, undefined)
            },
          },
        ]),
    ...(bookmarks.length > 0 ? [{ id: 'sep', separator: true as const }] : []),
    ...bookmarks.map((path) => ({
      id: `bookmark:${path}`,
      label: path,
      icon: Bookmark,
      onSelect: () => {
        goTo(pane.id, path)
      },
    })),
  ]
  const moreEntries: MenuEntry[] = [
    {
      id: 'integration',
      label: t('files.integration.open'),
      icon: Terminal,
      shortcut: FILE_KEYS.integration,
      onSelect: () => {
        useFilesStore.getState().showDialog({ kind: 'integration', paneId: pane.id })
      },
    },
    {
      id: 'hidden',
      label: showHidden ? t('files.hideHidden') : t('files.showHidden'),
      icon: showHidden ? EyeOff : Eye,
      onSelect: () => {
        void useSettingsStore.getState().update({ filesShowHidden: !showHidden })
      },
    },
  ]

  const tool = (
    text: string,
    shortcut: string | undefined,
    Icon: typeof ArrowUp,
    onClick: (button: HTMLElement) => void,
    options: { disabled?: boolean; pressed?: boolean; id?: string } = {},
  ) => (
    <Button
      size="icon"
      variant="ghost"
      aria-label={text}
      {...(shortcut === undefined
        ? {}
        : { 'aria-keyshortcuts': shortcut.replace('Ctrl', 'Control') })}
      {...(options.pressed === undefined ? {} : { 'aria-pressed': options.pressed })}
      {...(options.id === undefined ? {} : { 'data-files-action': options.id })}
      title={shortcut === undefined ? text : label(text, shortcut)}
      disabled={options.disabled}
      onClick={(event) => {
        onClick(event.currentTarget)
      }}
    >
      <Icon aria-hidden />
    </Button>
  )

  return (
    <div
      data-files-toolbar=""
      role="toolbar"
      aria-label={t('files.toolbar')}
      className="flex items-center gap-0.5 border-b border-border px-1 py-1"
    >
      {tool(
        t('files.up'),
        FILE_KEYS.up,
        ArrowUp,
        () => {
          goUp(pane.id)
        },
        { disabled: folder.path === '/', id: 'up' },
      )}
      {tool(
        t('files.refresh'),
        FILE_KEYS.refresh,
        RefreshCw,
        () => {
          refresh(pane.id)
        },
        { id: 'refresh' },
      )}
      {tool(
        t('files.newFolder'),
        FILE_KEYS.newFolder,
        FolderPlus,
        () => {
          askNewFolder(pane.id)
        },
        { id: 'newFolder' },
      )}
      {tool(
        t('files.upload'),
        FILE_KEYS.upload,
        Upload,
        () => {
          void uploadPicked(pane.id)
        },
        { id: 'upload' },
      )}
      <span className="flex-1" />
      {tool(
        following ? t('files.follow.on') : t('files.follow.off'),
        FILE_KEYS.follow,
        following ? Link : Unlink,
        () => {
          toggleFollow(pane.id)
        },
        { pressed: follow, id: 'follow' },
      )}
      {tool(
        t('files.bookmarks.title'),
        undefined,
        marked ? BookmarkCheck : Bookmark,
        (button) => {
          setMenu({ element: button })
        },
        { id: 'bookmarks' },
      )}
      {tool(
        t('files.more'),
        undefined,
        Ellipsis,
        (button) => {
          setMore({ element: button })
        },
        { id: 'more' },
      )}
      {menu !== null && (
        <Menu
          anchor={menu}
          entries={bookmarkEntries}
          label={t('files.bookmarks.title')}
          onClose={() => {
            setMenu(null)
          }}
        />
      )}
      {more !== null && (
        <Menu
          anchor={more}
          entries={moreEntries}
          label={t('files.more')}
          onClose={() => {
            setMore(null)
          }}
        />
      )}
      {hostId === undefined && <span className="sr-only">{t('files.bookmarks.needsHost')}</span>}
    </div>
  )
}

/** The path as clickable steps; click the empty end (or Ctrl+L) to type a path. */
function PathBar({ paneId, folder }: { paneId: string; folder: Folder }) {
  const { t } = useTranslation()
  const editRequest = useFilesStore((state) => state.editPathRequest)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const path = folder.path ?? '/'

  // Ctrl+L or "Go to a path": open the box (state adjusted while rendering, not in an effect).
  const [seenRequest, setSeenRequest] = useState(editRequest)
  if (editRequest !== seenRequest) {
    setSeenRequest(editRequest)
    setText(path)
    setEditing(true)
  }

  useEffect(() => {
    if (editing) inputRef.current?.select()
  }, [editing])

  if (editing) {
    const submit = (): void => {
      const target = resolveTyped(text, path, folder.home ?? '/')
      setEditing(false)
      if (target !== null) goTo(paneId, target)
    }
    return (
      <div className="border-b border-border px-2 py-1">
        <input
          ref={inputRef}
          dir="ltr"
          aria-label={t('files.pathLabel')}
          value={text}
          spellCheck={false}
          onChange={(event) => {
            setText(event.target.value)
          }}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setEditing(false)
            }
          }}
          onBlur={() => {
            setEditing(false)
          }}
          className="h-7 w-full rounded border border-input bg-background px-2 font-mono text-xs"
        />
      </div>
    )
  }

  const steps = crumbs(path)
  return (
    // Paths read in LTR order in both languages.
    <nav
      dir="ltr"
      aria-label={t('files.pathLabel')}
      className="flex min-h-9 items-center gap-0.5 overflow-x-auto border-b border-border px-2 py-1 text-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          setText(path)
          setEditing(true)
        }
      }}
    >
      {steps.map((step, index) => (
        <span key={step.path} className="flex shrink-0 items-center">
          {index > 1 && <ChevronRight aria-hidden className="size-3 text-muted-foreground" />}
          <button
            type="button"
            aria-current={index === steps.length - 1 ? 'location' : undefined}
            className={cn(
              'rounded px-1 py-0.5 font-mono hover:bg-muted',
              index === steps.length - 1 && 'font-semibold',
            )}
            onClick={() => {
              goTo(paneId, step.path)
            }}
          >
            {step.name}
          </button>
        </span>
      ))}
      <button
        type="button"
        className="ms-auto shrink-0 rounded px-1 py-0.5 text-muted-foreground hover:bg-muted"
        title={label(t('files.editPath'), FILE_KEYS.goTo)}
        onClick={() => {
          setText(path)
          setEditing(true)
        }}
      >
        {t('files.editPath')}
      </button>
    </nav>
  )
}

/** The edge between terminal and panel: drag it, or focus it and use the arrow keys. */
function Resizer({
  width,
  panel,
  onDraft,
  onDone,
}: {
  width: number
  panel: React.RefObject<HTMLElement | null>
  onDraft: (width: number | null) => void
  onDone: (width: number) => void
}) {
  const { t } = useTranslation()
  const clamp = (value: number): number =>
    Math.round(Math.min(MAX_FILES_PANEL_WIDTH, Math.max(MIN_FILES_PANEL_WIDTH, value)))

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    const box = panel.current?.getBoundingClientRect()
    if (box === undefined) return
    event.preventDefault()
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    let latest = width
    // The panel's far edge stays put; its inline-start edge follows the pointer.
    const { left: edgeX, right: farX } = box
    const move = (moveEvent: globalThis.PointerEvent): void => {
      latest = clamp(rtl ? moveEvent.clientX - edgeX : farX - moveEvent.clientX)
      onDraft(latest)
    }
    const up = (): void => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
      onDone(latest)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('files.resize')}
      aria-valuemin={MIN_FILES_PANEL_WIDTH}
      aria-valuemax={MAX_FILES_PANEL_WIDTH}
      aria-valuenow={width}
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
        const wider = rtl ? 'ArrowRight' : 'ArrowLeft'
        const narrower = rtl ? 'ArrowLeft' : 'ArrowRight'
        if (event.key !== wider && event.key !== narrower) return
        event.preventDefault()
        onDone(clamp(width + (event.key === wider ? 32 : -32)))
      }}
      className="absolute inset-y-0 start-0 z-10 -ms-0.5 w-1 cursor-col-resize bg-transparent transition-colors hover:bg-primary focus-visible:bg-primary"
    />
  )
}
