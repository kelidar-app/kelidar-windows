import { useState, type SyntheticEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ErrorCode } from '@shared/errors'
import { Button } from '@renderer/components/ui/button'
import { Dialog } from '@renderer/components/ui/dialog'
import { Field } from '@renderer/components/ui/field'
import { FormDialog, FormError } from '@renderer/components/ui/form-dialog'
import { Input } from '@renderer/components/ui/input'
import { useFilesStore, type FilesDialog } from '@renderer/stores/files'
import { reloadCommand, integrationSnippet, SHELL_RC, type Shell } from '@shared/shell-integration'
import { ChoiceGroup } from '@renderer/components/ui/choice-group'
import { api } from '@renderer/lib/api'
import { showNotice } from '@renderer/stores/notice'
import {
  answerOverwrite,
  paneOf,
  uploadFiles,
  changeMode,
  folderOf,
  makeFolder,
  removeEntries,
  renameEntry,
} from './actions'
import { modeOctal, modeString, parseOctal } from './format'
import { isValidName, resolveTyped } from './remote-paths'

/** The dialogs of the files panel, one at a time. */
export function FileDialogs() {
  const dialog = useFilesStore((state) => state.dialog)
  const close = useFilesStore((state) => state.closeDialog)
  if (dialog === null) return null
  switch (dialog.kind) {
    case 'mkdir':
      return <NameDialog key="mkdir" dialog={dialog} onDone={close} />
    case 'rename':
      return <NameDialog key={`rename:${dialog.name}`} dialog={dialog} onDone={close} />
    case 'delete':
      return <DeleteDialog dialog={dialog} onDone={close} />
    case 'chmod':
      return <ChmodDialog dialog={dialog} onDone={close} />
    case 'overwrite':
      return <OverwriteDialog dialog={dialog} onDone={close} />
    case 'uploadTarget':
      return <UploadTargetDialog dialog={dialog} onDone={close} />
    case 'integration':
      return <IntegrationDialog dialog={dialog} onDone={close} />
  }
}

function NameDialog({
  dialog,
  onDone,
}: {
  dialog: Extract<FilesDialog, { kind: 'mkdir' | 'rename' }>
  onDone: () => void
}) {
  const { t } = useTranslation()
  const renaming = dialog.kind === 'rename'
  const [name, setName] = useState(renaming ? dialog.name : '')
  const [error, setError] = useState<string | null>(null)
  const [failed, setFailed] = useState<ErrorCode | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault()
    if (!isValidName(name)) {
      setError(t('files.nameInvalid'))
      return
    }
    if (renaming && name.trim() === dialog.name) {
      onDone()
      return
    }
    setBusy(true)
    const run = renaming
      ? renameEntry(dialog.paneId, dialog.name, name)
      : makeFolder(dialog.paneId, name)
    void run.then((result) => {
      setBusy(false)
      if (result.ok) onDone()
      else setFailed(result.code)
    })
  }

  return (
    <FormDialog
      title={renaming ? t('files.renameTitle', { name: dialog.name }) : t('files.newFolderTitle')}
      description={t('files.inFolder', { path: folderOf(dialog.paneId)?.path ?? '' })}
      onDone={onDone}
      onSubmit={submit}
      busy={busy}
      submitLabel={renaming ? t('files.rename') : t('files.create')}
    >
      <Field label={t('files.name')} error={error}>
        {({ id, describedBy, invalid }) => (
          <Input
            id={id}
            dir="auto"
            autoFocus
            data-autofocus
            spellCheck={false}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
            onFocus={(event) => {
              // Select the name without its extension, like Explorer.
              const dot = event.target.value.lastIndexOf('.')
              event.target.setSelectionRange(0, dot > 0 ? dot : event.target.value.length)
            }}
          />
        )}
      </Field>
      <FormError message={failed === null ? undefined : t(`errors.${failed}`)} />
    </FormDialog>
  )
}

function NameList({ names }: { names: readonly string[] }) {
  const { t } = useTranslation()
  const shown = names.slice(0, 5)
  return (
    <ul className="flex flex-col gap-0.5 text-sm">
      {shown.map((name) => (
        <li key={name} dir="auto" className="truncate font-mono text-xs">
          {name}
        </li>
      ))}
      {names.length > shown.length && (
        <li className="text-xs text-muted-foreground">
          {t('files.andMore', { count: names.length - shown.length })}
        </li>
      )}
    </ul>
  )
}

function DeleteDialog({
  dialog,
  onDone,
}: {
  dialog: Extract<FilesDialog, { kind: 'delete' }>
  onDone: () => void
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<ErrorCode | null>(null)
  const folder = folderOf(dialog.paneId)
  const folders = (folder?.entries ?? []).filter(
    (entry) => dialog.names.includes(entry.name) && entry.kind === 'directory',
  ).length
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={onDone}
      title={t('files.deleteTitle', { count: dialog.names.length })}
      description={folders > 0 ? t('files.deleteFolders') : t('files.deleteBody')}
      footer={
        <>
          <Button variant="outline" autoFocus data-autofocus onClick={onDone}>
            {t('common.cancel')}
          </Button>
          <Button
            disabled={busy}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              setBusy(true)
              void removeEntries(dialog.paneId, dialog.names).then((result) => {
                setBusy(false)
                if (result.ok) onDone()
                else setFailed(result.code)
              })
            }}
          >
            {t('files.delete')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <NameList names={dialog.names} />
        <FormError message={failed === null ? undefined : t(`errors.${failed}`)} />
      </div>
    </Dialog>
  )
}

const WHO = ['owner', 'group', 'others'] as const
const WHAT = ['read', 'write', 'execute'] as const
const bit = (who: number, what: number): number => 1 << ((2 - who) * 3 + (2 - what))

/** Checkboxes for read, write and execute; the octal value can be typed too. */
function ChmodDialog({
  dialog,
  onDone,
}: {
  dialog: Extract<FilesDialog, { kind: 'chmod' }>
  onDone: () => void
}) {
  const { t } = useTranslation()
  const [mode, setMode] = useState(dialog.mode & 0o7777)
  const [octal, setOctal] = useState(modeOctal(dialog.mode))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<ErrorCode | null>(null)
  const set = (next: number): void => {
    setMode(next)
    setOctal(modeOctal(next))
  }

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault()
    setBusy(true)
    void changeMode(dialog.paneId, dialog.names, mode).then((result) => {
      setBusy(false)
      if (result.ok) onDone()
      else setFailed(result.code)
    })
  }

  return (
    <FormDialog
      title={t('files.permissionsTitle', { count: dialog.names.length })}
      onDone={onDone}
      onSubmit={submit}
      busy={busy}
      submitLabel={t('common.save')}
    >
      <NameList names={dialog.names} />
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th scope="col" className="py-1 text-start font-medium">
              <span className="sr-only">{t('files.chmod.who')}</span>
            </th>
            {WHAT.map((what) => (
              <th key={what} scope="col" className="py-1 text-center font-medium">
                {t(`files.chmod.${what}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WHO.map((who, whoIndex) => (
            <tr key={who}>
              <th scope="row" className="py-1.5 text-start font-normal">
                {t(`files.chmod.${who}`)}
              </th>
              {WHAT.map((what, whatIndex) => {
                const mask = bit(whoIndex, whatIndex)
                return (
                  <td key={what} className="py-1.5 text-center">
                    <input
                      type="checkbox"
                      aria-label={t('files.chmod.cell', {
                        who: t(`files.chmod.${who}`),
                        what: t(`files.chmod.${what}`),
                      })}
                      className="size-4 accent-primary"
                      checked={(mode & mask) !== 0}
                      onChange={(event) => {
                        set(event.target.checked ? mode | mask : mode & ~mask)
                      }}
                      {...(whoIndex === 0 && whatIndex === 0
                        ? { autoFocus: true, 'data-autofocus': '' }
                        : {})}
                    />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <Field label={t('files.chmod.octal')} hint={t('files.chmod.octalHint')}>
        {({ id, describedBy }) => (
          <div className="flex items-center gap-3">
            <Input
              id={id}
              dir="ltr"
              inputMode="numeric"
              className="w-24 font-mono"
              aria-describedby={describedBy}
              value={octal}
              onChange={(event) => {
                setOctal(event.target.value)
                const parsed = parseOctal(event.target.value)
                if (parsed !== null) setMode(parsed)
              }}
            />
            <code dir="ltr" className="font-mono text-xs text-muted-foreground">
              {modeString(mode)}
            </code>
          </div>
        )}
      </Field>
      <FormError message={failed === null ? undefined : t(`errors.${failed}`)} />
    </FormDialog>
  )
}

function OverwriteDialog({
  dialog,
  onDone,
}: {
  dialog: Extract<FilesDialog, { kind: 'overwrite' }>
  onDone: () => void
}) {
  const { t } = useTranslation()
  const others = dialog.files.length - dialog.existing.length
  const answer = (replace: boolean): void => {
    onDone()
    void answerOverwrite(dialog.paneId, dialog.dir, dialog.files, dialog.existing, replace)
  }
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={onDone}
      title={t('files.overwriteTitle', { count: dialog.existing.length })}
      description={t('files.overwriteBody', { path: dialog.dir })}
      footer={
        <>
          <Button variant="outline" onClick={onDone}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="outline"
            autoFocus
            data-autofocus
            onClick={() => {
              answer(false)
            }}
          >
            {others > 0 ? t('files.overwriteSkip', { count: others }) : t('files.overwriteNone')}
          </Button>
          <Button
            onClick={() => {
              answer(true)
            }}
          >
            {t('files.overwriteReplace')}
          </Button>
        </>
      }
    >
      <NameList names={dialog.existing} />
    </Dialog>
  )
}

/** Files dropped on a terminal whose folder is unknown: which folder on the server? */
function UploadTargetDialog({
  dialog,
  onDone,
}: {
  dialog: Extract<FilesDialog, { kind: 'uploadTarget' }>
  onDone: () => void
}) {
  const { t } = useTranslation()
  const [path, setPath] = useState(dialog.suggested)
  const [error, setError] = useState<string | null>(null)
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault()
    const target = resolveTyped(path, dialog.suggested, dialog.suggested)
    if (target === null) {
      setError(t('files.uploadTarget.invalid'))
      return
    }
    onDone()
    void uploadFiles(dialog.paneId, dialog.files, target)
  }
  return (
    <FormDialog
      title={t('files.uploadTarget.title', { count: dialog.files.length })}
      description={t('files.uploadTarget.body')}
      onDone={onDone}
      onSubmit={submit}
      busy={false}
      submitLabel={t('files.upload')}
    >
      <NameList names={dialog.files.map((file) => file.name)} />
      <Field label={t('files.uploadTarget.folder')} error={error}>
        {({ id, describedBy, invalid }) => (
          <Input
            id={id}
            dir="ltr"
            autoFocus
            data-autofocus
            spellCheck={false}
            className="font-mono"
            aria-describedby={describedBy}
            aria-invalid={invalid}
            value={path}
            onChange={(event) => {
              setPath(event.target.value)
              setError(null)
            }}
          />
        )}
      </Field>
    </FormDialog>
  )
}

/**
 * Folder tracking: the exact lines for ~/.bashrc or ~/.zshrc, with "Add"
 * (appends them over SFTP, once) and "Copy". Nothing runs on the server
 * unless the user also clicks "Run it in this terminal".
 */
function IntegrationDialog({
  dialog,
  onDone,
}: {
  dialog: Extract<FilesDialog, { kind: 'integration' }>
  onDone: () => void
}) {
  const { t } = useTranslation()
  const [shell, setShell] = useState<Shell>('bash')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ status: 'added' | 'present'; file: string } | null>(null)
  const [failed, setFailed] = useState<ErrorCode | null>(null)
  const pane = paneOf(dialog.paneId)
  const snippet = integrationSnippet(shell)
  const reload = reloadCommand(shell)

  const add = (): void => {
    if (pane === undefined) return
    setBusy(true)
    setFailed(null)
    void api.invoke('shell:integrate', { sessionId: pane.sessionId, shell }).then((result) => {
      setBusy(false)
      if (result.ok) setDone(result.data)
      else setFailed(result.error.code)
    })
  }

  return (
    <Dialog
      open
      onClose={onDone}
      title={t('files.integration.title')}
      description={t('files.integration.body')}
      className="w-[min(40rem,calc(100vw-2rem))]"
      footer={
        <>
          <Button variant="outline" onClick={onDone}>
            {t('common.close')}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              void api.invoke('clipboard:writeText', { text: snippet }).then((result) => {
                if (result.ok) showNotice({ kind: 'info', key: 'files.integration.copied' })
              })
            }}
          >
            {t('files.integration.copy')}
          </Button>
          <Button disabled={busy || pane === undefined} autoFocus data-autofocus onClick={add}>
            {t('files.integration.add', { file: `~/${SHELL_RC[shell]}` })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <ChoiceGroup
          legend={t('files.integration.shell')}
          value={shell}
          choices={[
            { value: 'bash', label: 'bash' },
            { value: 'zsh', label: 'zsh' },
          ]}
          onChange={(next) => {
            setShell(next)
            setDone(null)
          }}
        />
        <div className="flex flex-col gap-1.5">
          <p className="text-sm">
            {t('files.integration.lines', { file: `~/${SHELL_RC[shell]}` })}
          </p>
          <pre
            dir="ltr"
            data-integration-snippet=""
            className="overflow-x-auto rounded-md bg-muted p-3 text-start font-mono text-xs whitespace-pre select-text"
          >
            {snippet}
          </pre>
          <p className="text-xs text-muted-foreground">{t('files.integration.tmux')}</p>
        </div>
        {done !== null && (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm"
          >
            <p>
              {done.status === 'added'
                ? t('files.integration.added', { file: done.file })
                : t('files.integration.present', { file: done.file })}
            </p>
            <p className="text-muted-foreground">{t('files.integration.reload')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code
                dir="ltr"
                className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs select-text"
              >
                {reload}
              </code>
              <Button
                size="sm"
                variant="outline"
                disabled={pane === undefined || pane.state !== 'ready'}
                onClick={() => {
                  if (pane === undefined) return
                  void api.invoke('session:input', {
                    sessionId: pane.sessionId,
                    data: `${reload}\r`,
                  })
                  onDone()
                }}
              >
                {t('files.integration.runNow')}
              </Button>
            </div>
          </div>
        )}
        <FormError message={failed === null ? undefined : t(`errors.${failed}`)} />
      </div>
    </Dialog>
  )
}
