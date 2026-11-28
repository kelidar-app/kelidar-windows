import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostView } from '../../src/shared/hosts'
import type { SessionOpenResponse, SessionState } from '../../src/shared/session'
import type { EditView, LocalFile, SftpListResponse, TransferView } from '../../src/shared/sftp'
import { createHarness, FakeSink, waitFor, type Harness } from './helpers/harness'
import { startDropProxy, startTestServer, type TestServer } from './helpers/ssh-server'

const PASSWORD = 'pw-Files-5521-secret'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return dir
}

interface Setup {
  h: Harness
  srv: TestServer
  /** The server's "/" on disk. */
  root: string
  /** The user's home folder on disk. */
  home: string
  /** A folder on "this computer". */
  pc: string
  sessionId: string
}

function trustAll(h: Harness): void {
  const answered = new Set<string>()
  const timer = setInterval(() => {
    for (const prompt of h.sink.prompts()) {
      if (prompt.kind !== 'hostKey' || answered.has(prompt.promptId)) continue
      answered.add(prompt.promptId)
      void h.call('prompt:answer', {
        promptId: prompt.promptId,
        answer: { kind: 'hostKey', trust: true },
      })
    }
  }, 5)
  cleanups.push(() => {
    clearInterval(timer)
    return Promise.resolve()
  })
}

function settled(h: Harness, sessionId: string, wanted: SessionState[] = ['ready', 'error']) {
  return waitFor(() => h.sink.states(sessionId).find((s) => wanted.includes(s.state)), {
    label: `state ${wanted.join('/')}`,
  })
}

async function connect(
  options: {
    sftp?: boolean
    latencyMs?: number
    viaDropProxy?: boolean
    harness?: Parameters<typeof createHarness>[0]
  } = {},
): Promise<Setup & { relay?: Awaited<ReturnType<typeof startDropProxy>> }> {
  const root = await tempDir('kelidar-sftp-root-')
  const pc = await tempDir('kelidar-sftp-pc-')
  const h = await createHarness(options.harness)
  cleanups.push(h.close)
  const srv = await startTestServer({
    password: PASSWORD,
    ...(options.sftp === false ? {} : { sftpRoot: root }),
    ...(options.latencyMs === undefined ? {} : { sftpLatencyMs: options.latencyMs }),
  })
  cleanups.push(srv.close)
  let port = srv.port
  let relay: Awaited<ReturnType<typeof startDropProxy>> | undefined
  if (options.viaDropProxy === true) {
    relay = await startDropProxy(srv.port)
    cleanups.push(relay.close)
    port = relay.port
  }
  trustAll(h)
  const host = await h.call<HostView>('hosts:save', {
    name: 'files',
    address: '127.0.0.1',
    port,
    username: 'tester',
    auth: { type: 'password', password: PASSWORD },
  })
  const { sessionId } = await h.call<SessionOpenResponse>('session:open', {
    hostId: host.id,
    cols: 80,
    rows: 24,
  })
  expect(await settled(h, sessionId)).toMatchObject({ state: 'ready' })
  return {
    h,
    srv,
    root,
    home: path.join(root, 'home', 'tester'),
    pc,
    sessionId,
    ...(relay === undefined ? {} : { relay }),
  }
}

function transfers(h: Harness, sink: FakeSink = h.sink): Map<string, TransferView[]> {
  const byId = new Map<string, TransferView[]>()
  for (const event of sink.events) {
    if (event.event !== 'transfer:update') continue
    const list = byId.get(event.payload.id) ?? []
    list.push(event.payload)
    byId.set(event.payload.id, list)
  }
  return byId
}

function finished(h: Harness, id: string) {
  return waitFor(
    () => {
      const last = transfers(h).get(id)?.at(-1)
      return last !== undefined && ['done', 'failed', 'cancelled'].includes(last.state)
        ? last
        : undefined
    },
    { label: `transfer ${id.slice(0, 8)} finished`, timeout: 60_000 },
  )
}

async function pick(h: Harness, files: string[]): Promise<LocalFile[]> {
  h.fileDialogs.uploadFiles = files
  return h.call<LocalFile[]>('files:pickUpload')
}

async function eventually(check: () => Promise<boolean>, label: string): Promise<void> {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > 10_000) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const sha256 = async (file: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex')

describe('SFTP file operations', () => {
  it('lists the home folder and creates, renames, chmods and deletes', async () => {
    const { h, home, sessionId, srv } = await connect()
    await writeFile(path.join(home, 'notes.txt'), 'hello')
    await mkdir(path.join(home, 'logs', 'old'), { recursive: true })
    await writeFile(path.join(home, 'logs', 'old', 'a.log'), 'a')
    await writeFile(path.join(home, 'logs', 'b.log'), 'b')

    const listing = await h.call<SftpListResponse>('sftp:list', { sessionId })
    expect(listing.path).toBe('/home/tester')
    expect(listing.omitted).toBe(0)
    const names = listing.entries.map((e) => [e.name, e.kind, e.mode]).sort()
    expect(names).toEqual([
      ['logs', 'directory', 0o755],
      ['notes.txt', 'file', 0o644],
    ])
    expect(listing.entries.find((e) => e.name === 'notes.txt')?.size).toBe(5)

    await h.call('sftp:mkdir', { sessionId, path: '/home/tester/new' })
    expect((await stat(path.join(home, 'new'))).isDirectory()).toBe(true)
    expect(await h.invoke('sftp:mkdir', { sessionId, path: '/home/tester/new' })).toEqual({
      ok: false,
      error: { code: 'SFTP_EXISTS' },
    })

    expect(
      await h.invoke('sftp:rename', {
        sessionId,
        from: '/home/tester/notes.txt',
        to: '/home/tester/new',
      }),
    ).toEqual({ ok: false, error: { code: 'SFTP_EXISTS' } })
    await h.call('sftp:rename', {
      sessionId,
      from: '/home/tester/notes.txt',
      to: '/home/tester/readme.txt',
    })
    expect(await readFile(path.join(home, 'readme.txt'), 'utf8')).toBe('hello')

    await h.call('sftp:chmod', { sessionId, path: '/home/tester/readme.txt', mode: 0o600 })
    expect(srv.sftp.modes.get('/home/tester/readme.txt')).toBe(0o600)
    const described = await h.call<{ mode: number; kind: string }>('sftp:stat', {
      sessionId,
      path: '/home/tester/readme.txt',
    })
    expect(described).toMatchObject({ kind: 'file', mode: 0o600, path: '/home/tester/readme.txt' })

    await h.call('sftp:delete', { sessionId, path: '/home/tester/logs' })
    await h.call('sftp:delete', { sessionId, path: '/home/tester/readme.txt' })
    expect((await readdir(home)).sort()).toEqual(['new'])
  })

  it('reports missing paths, files listed as folders and the root as undeletable', async () => {
    const { h, home, sessionId } = await connect()
    await writeFile(path.join(home, 'file.txt'), 'x')
    expect(await h.invoke('sftp:list', { sessionId, path: '/home/tester/nope' })).toEqual({
      ok: false,
      error: { code: 'SFTP_NOT_FOUND' },
    })
    expect(await h.invoke('sftp:list', { sessionId, path: '/home/tester/file.txt' })).toEqual({
      ok: false,
      error: { code: 'SFTP_NOT_A_DIRECTORY' },
    })
    expect(await h.invoke('sftp:delete', { sessionId, path: '/' })).toEqual({
      ok: false,
      error: { code: 'SFTP_PERMISSION_DENIED' },
    })
    // Relative paths and NUL bytes never reach the server.
    expect(await h.invoke('sftp:list', { sessionId, path: 'home' })).toEqual({
      ok: false,
      error: { code: 'IPC_INVALID_PAYLOAD' },
    })
    expect(await h.invoke('sftp:delete', { sessionId, path: '/a\0b' })).toEqual({
      ok: false,
      error: { code: 'IPC_INVALID_PAYLOAD' },
    })
  })

  it('says so when the server has no SFTP', async () => {
    const { h, sessionId } = await connect({ sftp: false })
    expect(await h.invoke('sftp:list', { sessionId })).toEqual({
      ok: false,
      error: { code: 'SFTP_UNAVAILABLE' },
    })
  })

  it('only serves the window that owns the tab', async () => {
    const { h, sessionId } = await connect()
    const other = new FakeSink(2)
    expect(await h.invoke('sftp:list', { sessionId }, other)).toEqual({
      ok: false,
      error: { code: 'SESSION_NOT_FOUND' },
    })
  })
})

describe('transfers', () => {
  it('uploads and downloads with matching checksums, two at a time', async () => {
    const { h, home, pc, sessionId } = await connect()
    const sources: string[] = []
    for (const [index, size] of [3 * 1024 * 1024 + 17, 1024 * 1024, 0, 700_001].entries()) {
      const file = path.join(pc, `file-${String(index)}.bin`)
      await writeFile(file, randomBytes(size))
      sources.push(file)
    }
    const files = await pick(h, sources)
    expect(files.map((f) => f.name)).toEqual(sources.map((s) => path.basename(s)))

    const queued = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: files.map((f) => f.token),
      overwrite: false,
    })
    expect(queued).toHaveLength(4)
    for (const view of queued) expect(await finished(h, view.id)).toMatchObject({ state: 'done' })

    // Never more than two running at once.
    let running = 0
    let most = 0
    const states = new Map<string, string>()
    for (const event of h.sink.events) {
      if (event.event !== 'transfer:update') continue
      const before = states.get(event.payload.id)
      states.set(event.payload.id, event.payload.state)
      if (before !== 'running' && event.payload.state === 'running') running++
      if (before === 'running' && event.payload.state !== 'running') running--
      most = Math.max(most, running)
    }
    expect(most).toBe(2)

    for (const source of sources) {
      expect(await sha256(path.join(home, path.basename(source)))).toBe(await sha256(source))
    }
    // No partial files are left behind.
    expect((await readdir(home)).filter((name) => name.includes('kelidar-part'))).toEqual([])

    // And back: several files go into a folder, keeping their names.
    const back = path.join(pc, 'back')
    await mkdir(back)
    h.fileDialogs.downloadTarget = { kind: 'folder', path: back }
    const downloads = await h.call<TransferView[]>('transfer:download', {
      sessionId,
      paths: sources.map((s) => `/home/tester/${path.basename(s)}`),
    })
    expect(h.fileDialogs.suggestedName).toBeUndefined()
    for (const view of downloads) {
      expect(await finished(h, view.id)).toMatchObject({ state: 'done' })
    }
    for (const source of sources) {
      expect(await sha256(path.join(back, path.basename(source)))).toBe(await sha256(source))
    }
    expect((await readdir(back)).filter((name) => name.includes('kelidar-part'))).toEqual([])

    const list = await h.call<TransferView[]>('transfer:list')
    expect(list).toHaveLength(8)
    expect(list.every((view) => view.state === 'done')).toBe(true)
    await h.call('transfer:clear')
    expect(await h.call<TransferView[]>('transfer:list')).toEqual([])
  })

  it('reports progress while it runs', async () => {
    // Progress goes out every 200 ms: about 32 round trips of 25 ms keep the
    // upload running long enough for several updates, however fast the machine.
    const { h, pc, sessionId } = await connect({ latencyMs: 25 })
    const file = path.join(pc, 'big.bin')
    await writeFile(file, randomBytes(8 * 1024 * 1024))
    const [token] = await pick(h, [file])
    const [view] = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: [token?.token],
      overwrite: false,
    })
    if (view === undefined) throw new Error('nothing queued')
    expect(await finished(h, view.id)).toMatchObject({ state: 'done', bytes: 8 * 1024 * 1024 })
    const updates = transfers(h).get(view.id) ?? []
    const progress = updates.filter((u) => u.state === 'running' && u.bytes > 0)
    expect(progress.length).toBeGreaterThan(1)
    expect(progress.every((u) => u.size === 8 * 1024 * 1024)).toBe(true)
  })

  it('downloads one file to the name chosen in the save dialog', async () => {
    const { h, home, pc, sessionId } = await connect()
    await writeFile(path.join(home, 'report:2026?.txt'), 'quarterly')
    const target = path.join(pc, 'saved.txt')
    await writeFile(target, 'old content')
    h.fileDialogs.downloadTarget = { kind: 'file', path: target }
    const [view] = await h.call<TransferView[]>('transfer:download', {
      sessionId,
      paths: ['/home/tester/report:2026?.txt'],
    })
    // The suggested name is safe for Windows.
    expect(h.fileDialogs.suggestedName).toBe('report_2026_.txt')
    expect(await finished(h, view?.id ?? '')).toMatchObject({ state: 'done', localPath: target })
    expect(await readFile(target, 'utf8')).toBe('quarterly')
  })

  it('gives a new name instead of replacing a file in the download folder', async () => {
    const { h, home, pc, sessionId } = await connect()
    await writeFile(path.join(home, 'a.txt'), 'remote a')
    await writeFile(path.join(home, 'b.txt'), 'remote b')
    await writeFile(path.join(pc, 'a.txt'), 'local a')
    h.fileDialogs.downloadTarget = { kind: 'folder', path: pc }
    const views = await h.call<TransferView[]>('transfer:download', {
      sessionId,
      paths: ['/home/tester/a.txt', '/home/tester/b.txt'],
    })
    for (const view of views) await finished(h, view.id)
    expect(await readFile(path.join(pc, 'a.txt'), 'utf8')).toBe('local a')
    expect(await readFile(path.join(pc, 'a (2).txt'), 'utf8')).toBe('remote a')
    expect(await readFile(path.join(pc, 'b.txt'), 'utf8')).toBe('remote b')
  })

  it('queues nothing when the dialog is cancelled, and refuses folders', async () => {
    const { h, home, sessionId } = await connect()
    await writeFile(path.join(home, 'a.txt'), 'a')
    await mkdir(path.join(home, 'dir'))
    h.fileDialogs.downloadTarget = null
    expect(await h.call('transfer:download', { sessionId, paths: ['/home/tester/a.txt'] })).toEqual(
      [],
    )
    h.fileDialogs.uploadFiles = null
    expect(await h.call('files:pickUpload')).toEqual([])
    expect(await h.invoke('transfer:download', { sessionId, paths: ['/home/tester/dir'] })).toEqual(
      { ok: false, error: { code: 'SFTP_IS_DIRECTORY' } },
    )
    expect(await h.call('transfer:list')).toEqual([])
  })

  it('refuses to replace a file unless asked, keeps its permissions when asked', async () => {
    const { h, home, pc, sessionId, srv } = await connect()
    await writeFile(path.join(home, 'deploy.sh'), 'old')
    srv.sftp.modes.set('/home/tester/deploy.sh', 0o750)
    const local = path.join(pc, 'deploy.sh')
    await writeFile(local, 'new version')
    const [file] = await pick(h, [local])
    const upload = (overwrite: boolean) =>
      h.call<TransferView[]>('transfer:upload', {
        sessionId,
        remoteDir: '/home/tester',
        files: [file?.token],
        overwrite,
      })

    const [refused] = await upload(false)
    expect(await finished(h, refused?.id ?? '')).toMatchObject({
      state: 'failed',
      error: 'SFTP_EXISTS',
    })
    expect(await readFile(path.join(home, 'deploy.sh'), 'utf8')).toBe('old')

    const [replaced] = await upload(true)
    expect(await finished(h, replaced?.id ?? '')).toMatchObject({ state: 'done' })
    expect(await readFile(path.join(home, 'deploy.sh'), 'utf8')).toBe('new version')
    expect(srv.sftp.modes.get('/home/tester/deploy.sh')).toBe(0o750)
  })

  it('cancels a running transfer without leaving a partial file, and retries it', async () => {
    const { h, home, pc, sessionId } = await connect({ latencyMs: 5 })
    const local = path.join(pc, 'large.bin')
    await writeFile(local, randomBytes(16 * 1024 * 1024))
    const [file] = await pick(h, [local])
    const [view] = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: [file?.token],
      overwrite: false,
    })
    const id = view?.id ?? ''
    await waitFor(
      () =>
        transfers(h)
          .get(id)
          ?.some((u) => u.state === 'running' && u.bytes > 0),
      {
        label: 'some progress',
      },
    )
    await h.call('transfer:cancel', { id })
    expect(await finished(h, id)).toMatchObject({ state: 'cancelled' })
    await eventually(async () => (await readdir(home)).length === 0, 'partial file removed')

    const before = transfers(h).get(id)?.length ?? 0
    await h.call('transfer:retry', { id })
    await waitFor(() => (transfers(h).get(id)?.length ?? 0) > before, { label: 'requeued' })
    expect(await finished(h, id)).toMatchObject({ state: 'done' })
    expect(await sha256(path.join(home, 'large.bin'))).toBe(await sha256(local))
    expect(await h.invoke('transfer:cancel', { id: crypto.randomUUID() })).toEqual({
      ok: false,
      error: { code: 'TRANSFER_NOT_FOUND' },
    })
  })

  it('uploads only files the user chose, in the window that chose them', async () => {
    const { h, pc, sessionId } = await connect()
    const local = path.join(pc, 'mine.txt')
    await writeFile(local, 'x')
    const [file] = await pick(h, [local])
    expect(
      await h.invoke('transfer:upload', {
        sessionId,
        remoteDir: '/home/tester',
        files: [crypto.randomUUID()],
        overwrite: false,
      }),
    ).toEqual({ ok: false, error: { code: 'LOCAL_FILE_EXPIRED' } })
    // Another window can't use this window's token (or its tab).
    const other = new FakeSink(2)
    expect(
      await h.invoke(
        'transfer:upload',
        { sessionId, remoteDir: '/home/tester', files: [file?.token], overwrite: false },
        other,
      ),
    ).toEqual({ ok: false, error: { code: 'SESSION_NOT_FOUND' } })
    // A folder can't be chosen.
    h.fileDialogs.uploadFiles = [pc]
    expect(await h.invoke('files:pickUpload')).toEqual({
      ok: false,
      error: { code: 'LOCAL_NOT_A_FILE' },
    })
  })

  it('keeps the terminal responsive while a large upload runs', async () => {
    const { h, pc, sessionId, srv } = await connect()
    const local = path.join(pc, 'big.bin')
    await writeFile(local, randomBytes(48 * 1024 * 1024))
    const [file] = await pick(h, [local])
    const [view] = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: [file?.token],
      overwrite: false,
    })
    const id = view?.id ?? ''
    await waitFor(
      () =>
        transfers(h)
          .get(id)
          ?.some((u) => u.bytes > 0),
      { label: 'started' },
    )
    const slowest: number[] = []
    for (let i = 0; i < 5; i++) {
      const marker = `ping${String(i)}`
      const sent = Date.now()
      await h.call('session:input', { sessionId, data: marker })
      await waitFor(() => h.sink.output(sessionId).includes(marker), { label: 'echo' })
      slowest.push(Date.now() - sent)
    }
    expect(srv.received.join('')).toContain('ping4')
    expect(Math.max(...slowest)).toBeLessThan(1000)
    expect(await finished(h, id)).toMatchObject({ state: 'done' })
  })

  it('waits through a dropped connection and finishes after the reconnect', async () => {
    const { h, home, pc, sessionId, relay } = await connect({
      viaDropProxy: true,
      latencyMs: 2,
      harness: {
        timing: {
          keepaliveIntervalMs: 100,
          keepaliveCountMax: 2,
          readyTimeoutMs: 1000,
          reconnectDelaysMs: [50, 100],
        },
      },
    })
    if (relay === undefined) throw new Error('no relay')
    const local = path.join(pc, 'drop.bin')
    await writeFile(local, randomBytes(12 * 1024 * 1024))
    const [file] = await pick(h, [local])
    const [view] = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: [file?.token],
      overwrite: false,
    })
    const id = view?.id ?? ''
    await waitFor(
      () =>
        transfers(h)
          .get(id)
          ?.some((u) => u.bytes > 0),
      { label: 'started' },
    )
    relay.drop()
    await waitFor(
      () =>
        transfers(h)
          .get(id)
          ?.some((u) => u.state === 'waiting'),
      {
        label: 'waiting',
      },
    )
    relay.restore()
    expect(await finished(h, id)).toMatchObject({ state: 'done' })
    expect(await sha256(path.join(home, 'drop.bin'))).toBe(await sha256(local))
  })

  it('fails with a clear code when the tab closes mid-transfer', async () => {
    const { h, pc, sessionId } = await connect({ latencyMs: 5 })
    const local = path.join(pc, 'closing.bin')
    await writeFile(local, randomBytes(16 * 1024 * 1024))
    const [file] = await pick(h, [local])
    const [view] = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: [file?.token],
      overwrite: false,
    })
    const id = view?.id ?? ''
    await waitFor(
      () =>
        transfers(h)
          .get(id)
          ?.some((u) => u.bytes > 0),
      { label: 'started' },
    )
    await h.call('session:close', { sessionId })
    expect(await finished(h, id)).toMatchObject({
      state: 'failed',
      error: 'TRANSFER_CONNECTION_CLOSED',
    })
    expect(h.finishedTransfers.map((v) => v.id)).toContain(id)
  })
})

describe('files panel support', () => {
  it('keeps bookmarks per host, in order, and refuses relative paths', async () => {
    const { h } = await connect()
    const [host] = await h.call<HostView[]>('hosts:list')
    const id = host?.id ?? ''
    const saved = await h.call<HostView>('hosts:setBookmarks', {
      id,
      bookmarks: ['/var/log', '/etc/nginx', '/var/log'],
    })
    expect(saved.bookmarks).toEqual(['/var/log', '/etc/nginx'])
    expect((await h.call<HostView[]>('hosts:list'))[0]?.bookmarks).toEqual([
      '/var/log',
      '/etc/nginx',
    ])
    expect(await h.invoke('hosts:setBookmarks', { id, bookmarks: ['var/log'] })).toEqual({
      ok: false,
      error: { code: 'IPC_INVALID_PAYLOAD' },
    })
    // Saving the host form keeps them.
    await h.call('hosts:save', {
      id,
      name: 'renamed',
      address: '127.0.0.1',
      port: host?.port,
      username: 'tester',
      auth: { type: 'password' },
    })
    expect((await h.call<HostView[]>('hosts:list'))[0]?.bookmarks).toEqual([
      '/var/log',
      '/etc/nginx',
    ])
    await h.call('hosts:setBookmarks', { id, bookmarks: [] })
    expect((await h.call<HostView[]>('hosts:list'))[0]?.bookmarks).toEqual([])
  })

  it('turns dropped files into tokens and uploads them', async () => {
    const { h, home, pc, sessionId } = await connect()
    const local = path.join(pc, 'dropped.txt')
    await writeFile(local, 'dropped')
    const [file] = await h.call<LocalFile[]>('files:grantDropped', { paths: [local] })
    expect(file).toMatchObject({ name: 'dropped.txt', size: 7 })
    const [view] = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: [file?.token],
      overwrite: false,
    })
    expect(await finished(h, view?.id ?? '')).toMatchObject({ state: 'done' })
    expect(await readFile(path.join(home, 'dropped.txt'), 'utf8')).toBe('dropped')
    expect(await h.invoke('files:grantDropped', { paths: [path.join(pc, 'missing')] })).toEqual({
      ok: false,
      error: { code: 'LOCAL_FILE_UNREADABLE' },
    })
  })

  it('fetches files into a private folder before dragging them out', async () => {
    const { h, home, sessionId } = await connect()
    await writeFile(path.join(home, 'a.txt'), 'alpha')
    await writeFile(path.join(home, 'b:c.txt'), 'beta')
    await mkdir(path.join(home, 'dir'))
    await h.call('files:dragOut', {
      sessionId,
      paths: ['/home/tester/a.txt', '/home/tester/b:c.txt'],
    })
    const [dragged] = h.drags
    expect(dragged?.map((file) => path.basename(file))).toEqual(['a.txt', 'b_c.txt'])
    expect(await readFile(dragged?.[0] ?? '', 'utf8')).toBe('alpha')
    expect(path.relative(path.join(h.dir, 'staging'), dragged?.[0] ?? '').startsWith('..')).toBe(
      false,
    )
    expect(await h.invoke('files:dragOut', { sessionId, paths: ['/home/tester/dir'] })).toEqual({
      ok: false,
      error: { code: 'SFTP_IS_DIRECTORY' },
    })
    const big = await open(path.join(home, 'big.bin'), 'w')
    await big.truncate(65 * 1024 * 1024)
    await big.close()
    expect(await h.invoke('files:dragOut', { sessionId, paths: ['/home/tester/big.bin'] })).toEqual(
      { ok: false, error: { code: 'FILES_DRAG_TOO_LARGE' } },
    )
    expect(h.drags).toHaveLength(1)
  })

  it('shows only finished downloads in File Explorer', async () => {
    const { h, home, pc, sessionId } = await connect()
    await writeFile(path.join(home, 'r.txt'), 'r')
    h.fileDialogs.downloadTarget = { kind: 'file', path: path.join(pc, 'r.txt') }
    const [view] = await h.call<TransferView[]>('transfer:download', {
      sessionId,
      paths: ['/home/tester/r.txt'],
    })
    await finished(h, view?.id ?? '')
    await h.call('transfer:reveal', { id: view?.id })
    expect(h.revealed).toEqual([path.join(pc, 'r.txt')])
  })
})

function edits(h: Harness, id: string): EditView[] {
  return h.sink.events.flatMap((e) =>
    e.event === 'edit:update' && e.payload.id === id ? [e.payload] : [],
  )
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  )

describe('edit with the default app', () => {
  it('opens a private copy and uploads every save, keeping permissions', async () => {
    const { h, home, sessionId, srv } = await connect()
    await writeFile(path.join(home, 'nginx.conf'), 'worker_processes 1;')
    srv.sftp.modes.set('/home/tester/nginx.conf', 0o640)
    const view = await h.call<EditView>('edit:open', {
      sessionId,
      path: '/home/tester/nginx.conf',
    })
    expect(view).toMatchObject({ name: 'nginx.conf', state: 'watching' })
    const local = h.editor.opened[0] ?? ''
    expect(path.basename(local)).toBe('nginx.conf')
    expect(path.relative(path.join(h.dir, 'edits'), local).startsWith('..')).toBe(false)
    expect(await readFile(local, 'utf8')).toBe('worker_processes 1;')

    await writeFile(local, 'worker_processes 4;')
    await waitFor(() => edits(h, view.id).find((e) => e.savedAt !== undefined), { label: 'saved' })
    expect(await readFile(path.join(home, 'nginx.conf'), 'utf8')).toBe('worker_processes 4;')
    expect(srv.sftp.modes.get('/home/tester/nginx.conf')).toBe(0o640)
    expect((await h.call<EditView[]>('edit:list')).map((e) => e.id)).toEqual([view.id])

    // Opening it again brings the editor back; it is still one edit.
    const again = await h.call<EditView>('edit:open', {
      sessionId,
      path: '/home/tester/nginx.conf',
    })
    expect(again.id).toBe(view.id)
    expect(h.editor.opened).toHaveLength(2)

    await h.call('edit:stop', { id: view.id })
    expect(edits(h, view.id).at(-1)?.state).toBe('closed')
    expect(await exists(path.dirname(local))).toBe(false)
    expect(await h.call('edit:list')).toEqual([])
  })

  it('asks before replacing a file that changed on the server', async () => {
    const { h, home, sessionId } = await connect()
    const remote = path.join(home, 'app.env')
    await writeFile(remote, 'A=1')
    const view = await h.call<EditView>('edit:open', { sessionId, path: '/home/tester/app.env' })
    const local = h.editor.opened[0] ?? ''
    // Someone else changes it on the server.
    await writeFile(remote, 'A=2 B=3')
    await utimes(remote, new Date(), new Date(Date.now() + 5000))
    await writeFile(local, 'A=9')
    await waitFor(() => edits(h, view.id).find((e) => e.state === 'conflict'), {
      label: 'conflict',
    })
    expect(await readFile(remote, 'utf8')).toBe('A=2 B=3')
    await h.call('edit:upload', { id: view.id })
    expect(await readFile(remote, 'utf8')).toBe('A=9')
    expect(edits(h, view.id).at(-1)).toMatchObject({ state: 'watching' })
  })

  it('cleans up when the connection closes', async () => {
    const { h, home, sessionId } = await connect()
    await writeFile(path.join(home, 'notes.md'), '# notes')
    const view = await h.call<EditView>('edit:open', { sessionId, path: '/home/tester/notes.md' })
    const local = h.editor.opened[0] ?? ''
    await h.call('session:close', { sessionId })
    await waitFor(() => edits(h, view.id).find((e) => e.state === 'closed'), { label: 'closed' })
    await eventually(async () => !(await exists(path.dirname(local))), 'local copy removed')
  })

  it('refuses folders, large files, and says when no editor opens', async () => {
    const { h, home, sessionId } = await connect()
    await mkdir(path.join(home, 'dir'))
    const big = await open(path.join(home, 'huge.log'), 'w')
    await big.truncate(51 * 1024 * 1024)
    await big.close()
    await writeFile(path.join(home, 'ok.txt'), 'ok')
    expect(await h.invoke('edit:open', { sessionId, path: '/home/tester/dir' })).toEqual({
      ok: false,
      error: { code: 'SFTP_IS_DIRECTORY' },
    })
    expect(await h.invoke('edit:open', { sessionId, path: '/home/tester/huge.log' })).toEqual({
      ok: false,
      error: { code: 'EDIT_TOO_LARGE' },
    })
    h.editor.works = false
    expect(await h.invoke('edit:open', { sessionId, path: '/home/tester/ok.txt' })).toEqual({
      ok: false,
      error: { code: 'EDIT_OPEN_FAILED' },
    })
    expect(await readdir(path.join(h.dir, 'edits'))).toEqual([])
    expect(await h.invoke('edit:stop', { id: crypto.randomUUID() })).toEqual({
      ok: false,
      error: { code: 'EDIT_NOT_FOUND' },
    })
  })
})

describe('folder tracking setup', () => {
  it('adds the lines to ~/.bashrc once, after what is there', async () => {
    const { h, home, sessionId } = await connect()
    await writeFile(path.join(home, '.bashrc'), 'alias ll="ls -l"')
    expect(await h.call('shell:integrate', { sessionId, shell: 'bash' })).toEqual({
      status: 'added',
      file: '/home/tester/.bashrc',
    })
    const after = await readFile(path.join(home, '.bashrc'), 'utf8')
    expect(after.startsWith('alias ll="ls -l"\n\n# >>> kelidar')).toBe(true)
    expect(after).toContain('PROMPT_COMMAND')
    expect(await h.call('shell:integrate', { sessionId, shell: 'bash' })).toMatchObject({
      status: 'present',
    })
    expect(await readFile(path.join(home, '.bashrc'), 'utf8')).toBe(after)
  })

  it('creates ~/.zshrc when there is none', async () => {
    const { h, home, sessionId } = await connect()
    expect(await h.call('shell:integrate', { sessionId, shell: 'zsh' })).toEqual({
      status: 'added',
      file: '/home/tester/.zshrc',
    })
    expect(await readFile(path.join(home, '.zshrc'), 'utf8')).toContain('add-zsh-hook precmd')
  })
})

/** Run with KELIDAR_LARGE_TRANSFER=1 (takes about a minute and 2 GB of disk). */
describe.skipIf(process.env['KELIDAR_LARGE_TRANSFER'] !== '1')('1 GB round trip', () => {
  const streamHash = (file: string) =>
    new Promise<string>((resolve, reject) => {
      const hash = createHash('sha256')
      createReadStream(file)
        .on('data', (chunk) => hash.update(chunk))
        .on('end', () => {
          resolve(hash.digest('hex'))
        })
        .on('error', reject)
    })

  it('uploads and downloads 1 GB with a matching checksum while the terminal answers', async () => {
    const { h, home, pc, sessionId } = await connect()
    const local = path.join(pc, 'gigabyte.bin')
    const handle = await open(local, 'w')
    const block = randomBytes(8 * 1024 * 1024)
    for (let i = 0; i < 128; i++) {
      block.writeUInt32BE(i, 0)
      await handle.write(block)
    }
    await handle.close()
    const [file] = await pick(h, [local])
    const [up] = await h.call<TransferView[]>('transfer:upload', {
      sessionId,
      remoteDir: '/home/tester',
      files: [file?.token],
      overwrite: false,
    })
    const echoes: number[] = []
    const typing = setInterval(() => {
      const marker = `k${String(echoes.length)}`
      const sent = Date.now()
      void h.call('session:input', { sessionId, data: marker }).then(() =>
        waitFor(() => h.sink.output(sessionId).includes(marker), { label: 'echo' }).then(() => {
          echoes.push(Date.now() - sent)
        }),
      )
    }, 500)
    expect(await finished(h, up?.id ?? '')).toMatchObject({ state: 'done' })
    const back = path.join(pc, 'back')
    await mkdir(back)
    h.fileDialogs.downloadTarget = { kind: 'folder', path: back }
    const [down] = await h.call<TransferView[]>('transfer:download', {
      sessionId,
      paths: ['/home/tester/gigabyte.bin'],
    })
    expect(await finished(h, down?.id ?? '')).toMatchObject({ state: 'done' })
    clearInterval(typing)
    const original = await streamHash(local)
    expect(await streamHash(path.join(home, 'gigabyte.bin'))).toBe(original)
    expect(await streamHash(path.join(back, 'gigabyte.bin'))).toBe(original)
    expect(echoes.length).toBeGreaterThan(5)
    expect(Math.max(...echoes)).toBeLessThan(1000)
  }, 600_000)
})
