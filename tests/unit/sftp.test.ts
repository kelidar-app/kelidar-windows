import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppError } from '../../src/main/ipc/app-error'
import { editorFor } from '../../src/main/platform/editor-choice'
import { uniqueLocalPath, windowsSafeName } from '../../src/main/platform/file-names'
import { mapLocalReadError, mapSftpError } from '../../src/main/sftp/errors'
import { Pacer } from '../../src/main/sftp/pacer'
import { entryFrom, kindOf } from '../../src/main/sftp/remote-fs'
import {
  MAX_FINISHED_KEPT,
  TransferQueue,
  WaitAndRetry,
  type TransferContext,
} from '../../src/main/sftp/transfer-queue'
import type { EventSink } from '../../src/main/ssh/event-sink'
import { ipcContract } from '../../src/shared/ipc'
import type { TransferView } from '../../src/shared/sftp'

const ID = '7f1c2c6e-2a55-4c3b-9b1e-0d3f6a4b8c21'

class Sink implements EventSink {
  readonly views: TransferView[] = []
  constructor(readonly id: number) {}
  send(_event: string, payload: unknown): void {
    this.views.push(payload as TransferView)
  }
  isDestroyed(): boolean {
    return false
  }
}

/** A job the test finishes by hand. */
function manualJob() {
  const runs: { context: TransferContext; resolve: () => void; reject: (e: unknown) => void }[] = []
  const job = (context: TransferContext) =>
    new Promise<void>((resolve, reject) => {
      runs.push({ context, resolve, reject })
    })
  return { job, runs }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

describe('pacer', () => {
  it('grows while round trips stay near the fastest, shrinks when they queue', () => {
    let now = 0
    const pacer = new Pacer({ start: 4, min: 2, max: 16, targetDelayMs: 25 }, () => now)
    for (let i = 0; i < 200; i++) {
      now += 5
      pacer.sample(20)
    }
    expect(pacer.limit).toBe(16)
    for (let i = 0; i < 50; i++) {
      now += 300
      pacer.sample(200)
    }
    expect(pacer.limit).toBe(2)
  })

  it('cuts at most once per round trip', () => {
    let now = 0
    const pacer = new Pacer({ start: 10, min: 2, max: 64 }, () => now)
    pacer.sample(10)
    now += 1
    pacer.sample(500)
    const afterOne = pacer.limit
    now += 1
    pacer.sample(500)
    expect(pacer.limit).toBe(afterOne)
    expect(afterOne).toBe(7)
  })

  it('forgets an old fastest round trip after a while', () => {
    let now = 0
    const pacer = new Pacer({ baseWindowMs: 1000 }, () => now)
    pacer.sample(5)
    now += 1500
    pacer.sample(100)
    now += 1500
    pacer.sample(100)
    expect(pacer.baseRtt).toBe(100)
  })
})

describe('Windows file names', () => {
  it('replaces characters Windows refuses and avoids device names', () => {
    expect(windowsSafeName('report:2026?.txt')).toBe('report_2026_.txt')
    expect(windowsSafeName('a<b>c|d*e"f\\g')).toBe('a_b_c_d_e_f_g')
    expect(windowsSafeName('trailing. . ')).toBe('trailing')
    expect(windowsSafeName('CON')).toBe('_CON')
    expect(windowsSafeName('nul.txt')).toBe('_nul.txt')
    expect(windowsSafeName('...')).toBe('file')
    expect(windowsSafeName('tab\there')).toBe('tab_here')
    expect(windowsSafeName(`${'x'.repeat(300)}.tar.gz`)).toHaveLength(200)
    expect(windowsSafeName(`${'x'.repeat(300)}.tar.gz`).endsWith('.gz')).toBe(true)
  })

  it('numbers a name that is taken', async () => {
    const taken = new Set([path.join('C:\\d', 'a.txt'), path.join('C:\\d', 'a (2).txt')])
    const pick = (name: string) =>
      uniqueLocalPath('C:\\d', name, (candidate) => Promise.resolve(taken.has(candidate)))
    expect(await pick('a.txt')).toBe(path.join('C:\\d', 'a (3).txt'))
    expect(await pick('b.txt')).toBe(path.join('C:\\d', 'b.txt'))
    taken.add(path.join('C:\\d', '.bashrc'))
    expect(await pick('.bashrc')).toBe(path.join('C:\\d', '.bashrc (2)'))
  })
})

describe('opening a fetched file', () => {
  it('never lets a file from a server start a program', () => {
    for (const name of [
      'setup.exe',
      'run.BAT',
      'x.ps1',
      'deploy.sh',
      'tool.py',
      'a.lnk',
      'k.reg',
    ]) {
      expect(editorFor(`C:/t/${name}`), name).toBe('notepad')
    }
    expect(editorFor('C:/t/.bashrc')).toBe('notepad')
    expect(editorFor('C:/t/Dockerfile')).toBe('notepad')
    expect(editorFor('C:/t/nginx.conf')).toBe('default')
    expect(editorFor('C:/t/photo.png')).toBe('default')
    expect(editorFor('C:/t/report.md')).toBe('default')
  })
})

describe('SFTP errors and entries', () => {
  const sftpError = (code: number, message = 'x') => Object.assign(new Error(message), { code })

  it('maps SFTP status codes and lost channels', () => {
    expect(mapSftpError(sftpError(2))).toBe('SFTP_NOT_FOUND')
    expect(mapSftpError(sftpError(3))).toBe('SFTP_PERMISSION_DENIED')
    expect(mapSftpError(sftpError(4))).toBe('SFTP_FAILED')
    expect(mapSftpError(sftpError(7))).toBe('SSH_CONNECTION_LOST')
    expect(mapSftpError(new Error('No response from server'))).toBe('SSH_CONNECTION_LOST')
    expect(mapSftpError(new Error('Unable to start subsystem: sftp'))).toBe('SFTP_UNAVAILABLE')
    expect(mapSftpError(new AppError('SFTP_EXISTS'))).toBe('SFTP_EXISTS')
    expect(mapSftpError('weird', 'SFTP_UNAVAILABLE')).toBe('SFTP_UNAVAILABLE')
  })

  it('maps local read failures', () => {
    const local = (code: string) => Object.assign(new Error('x'), { code })
    expect(mapLocalReadError(local('ENOENT'))).toBe('LOCAL_FILE_UNREADABLE')
    expect(mapLocalReadError(local('EISDIR'))).toBe('LOCAL_NOT_A_FILE')
  })

  it('reads the kind and permission bits from the mode', () => {
    expect(kindOf(0o040755)).toBe('directory')
    expect(kindOf(0o100644)).toBe('file')
    expect(kindOf(0o120777)).toBe('symlink')
    expect(kindOf(0o020666)).toBe('other')
    expect(kindOf(undefined)).toBe('other')
    expect(entryFrom('run.sh', { mode: 0o104755, size: 10, mtime: 2 })).toEqual({
      name: 'run.sh',
      kind: 'file',
      size: 10,
      mtime: 2000,
      mode: 0o4755,
    })
  })
})

describe('transfer queue', () => {
  const add = (queue: TransferQueue, sink: Sink, job: (c: TransferContext) => Promise<void>) =>
    queue.add(sink, {
      sessionId: ID,
      direction: 'upload',
      name: 'f',
      remotePath: '/f',
      job,
    })

  it('runs two at a time, in order', async () => {
    const queue = new TransferQueue()
    const sink = new Sink(1)
    const { job, runs } = manualJob()
    const views = [1, 2, 3].map(() => add(queue, sink, job))
    await flush()
    expect(runs).toHaveLength(2)
    expect(queue.list(sink).map((v) => v.state)).toEqual(['running', 'running', 'queued'])
    runs[0]?.resolve()
    await flush()
    expect(runs).toHaveLength(3)
    expect(queue.get(sink, views[0]?.id ?? '').state).toBe('done')
  })

  it('cancels, retries, and keeps windows apart', async () => {
    const queue = new TransferQueue()
    const sink = new Sink(1)
    const other = new Sink(2)
    const { job, runs } = manualJob()
    const view = add(queue, sink, job)
    await flush()
    expect(() => {
      queue.cancel(other, view.id)
    }).toThrow(AppError)
    queue.cancel(sink, view.id)
    expect(runs[0]?.context.signal.aborted).toBe(true)
    expect(queue.get(sink, view.id).state).toBe('cancelled')
    expect(queue.list(other)).toEqual([])

    queue.retry(sink, view.id)
    await flush()
    expect(runs).toHaveLength(2)
    runs[1]?.reject(new AppError('SFTP_PERMISSION_DENIED'))
    await flush()
    expect(queue.get(sink, view.id)).toMatchObject({
      state: 'failed',
      error: 'SFTP_PERMISSION_DENIED',
    })
    queue.clearFinished(sink)
    expect(queue.list(sink)).toEqual([])
  })

  it('waits off the running slots and goes first once the connection is back', async () => {
    const queue = new TransferQueue({ concurrency: 1 })
    const sink = new Sink(1)
    const { job, runs } = manualJob()
    const first = add(queue, sink, job)
    const second = add(queue, sink, job)
    await flush()
    let back: () => void = () => undefined
    runs[0]?.reject(
      new WaitAndRetry(
        new Promise<void>((resolve) => {
          back = resolve
        }),
      ),
    )
    await flush()
    expect(queue.get(sink, first.id).state).toBe('waiting')
    expect(queue.get(sink, second.id).state).toBe('running')
    back()
    await flush()
    expect(queue.get(sink, first.id).state).toBe('queued')
    runs[1]?.resolve()
    await flush()
    // The waiting transfer runs before anything queued after it.
    expect(runs).toHaveLength(3)
    expect(queue.get(sink, first.id).state).toBe('running')
  })

  it('throttles progress and keeps a bounded history', async () => {
    let now = 0
    const queue = new TransferQueue({ now: () => now })
    const sink = new Sink(1)
    const { job, runs } = manualJob()
    add(queue, sink, job)
    await flush()
    const before = sink.views.length
    for (let i = 1; i <= 10; i++) runs[0]?.context.progress(i * 100, 1000)
    expect(sink.views.length).toBe(before)
    now += 300
    runs[0]?.context.progress(1100, 1000)
    expect(sink.views.at(-1)).toMatchObject({ bytes: 1100, size: 1000 })
    runs[0]?.resolve()
    await flush()

    const done = () => Promise.resolve()
    for (let i = 0; i < MAX_FINISHED_KEPT + 5; i++) add(queue, sink, done)
    await flush()
    await flush()
    add(queue, sink, done)
    expect(queue.list(sink).length).toBeLessThanOrEqual(MAX_FINISHED_KEPT + 1)
  })
})

describe('SFTP IPC schemas', () => {
  it('accepts absolute remote paths only', () => {
    const schema = ipcContract['sftp:delete'].request
    expect(schema.safeParse({ sessionId: ID, path: '/var/log' }).success).toBe(true)
    expect(schema.safeParse({ sessionId: ID, path: 'var/log' }).success).toBe(false)
    expect(schema.safeParse({ sessionId: ID, path: '/a\0b' }).success).toBe(false)
    expect(schema.safeParse({ sessionId: ID, path: `/${'a'.repeat(5000)}` }).success).toBe(false)
  })

  it('takes permission bits only for chmod', () => {
    const schema = ipcContract['sftp:chmod'].request
    expect(schema.safeParse({ sessionId: ID, path: '/a', mode: 0o755 }).success).toBe(true)
    expect(schema.safeParse({ sessionId: ID, path: '/a', mode: 0o100755 }).success).toBe(false)
    expect(schema.safeParse({ sessionId: ID, path: '/a', mode: -1 }).success).toBe(false)
  })

  it('uploads tokens, never local paths', () => {
    const schema = ipcContract['transfer:upload'].request
    const base = { sessionId: ID, remoteDir: '/tmp', overwrite: false }
    expect(schema.safeParse({ ...base, files: [ID] }).success).toBe(true)
    expect(schema.safeParse({ ...base, files: ['C:\\Users\\me\\.ssh\\id_ed25519'] }).success).toBe(
      false,
    )
    expect(schema.safeParse({ ...base, files: [] }).success).toBe(false)
    expect(schema.safeParse({ ...base, files: [ID], localPath: 'C:\\x' }).success).toBe(false)
  })
})
