import { useState, type SyntheticEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ErrorCode } from '@shared/errors'
import { Button } from '@renderer/components/ui/button'
import { Dialog } from '@renderer/components/ui/dialog'
import { Field } from '@renderer/components/ui/field'
import { FormDialog, FormError } from '@renderer/components/ui/form-dialog'
import { Input } from '@renderer/components/ui/input'
import { useFilesStore, type FilesDialog } from '@renderer/stores/files'
import {
  answerOverwrite,
  changeMode,
  folderOf,
  makeFolder,
  removeEntries,
  renameEntry,
} from './actions'
import { modeOctal, modeString, parseOctal } from './format'
import { isValidName } from './remote-paths'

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
