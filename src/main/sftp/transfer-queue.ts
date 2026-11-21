import { randomUUID } from 'node:crypto'
import type { ErrorCode } from '@shared/errors'
import { FINISHED_TRANSFER_STATES, type TransferState, type TransferView } from '@shared/sftp'
import { AppError } from '../ipc/app-error'
import type { EventSink } from '../ssh/event-sink'

export const TRANSFER_CONCURRENCY = 2
/** Progress reaches the window at most this often per transfer. */
export const PROGRESS_INTERVAL_MS = 200
/** Finished transfers kept per window; the oldest go first. */
export const MAX_FINISHED_KEPT = 200

/** Thrown by a job to wait (not counting as running) until `until` settles, then start again. */
export class WaitAndRetry extends Error {
  constructor(readonly until: Promise<unknown>) {
    super('wait')
  }
}

export interface TransferContext {
  /** The transfer's id (stable across retries). */
  id: string
  signal: AbortSignal
  progress: (bytes: number, size: number | null) => void
}

/** What a queued transfer does when its turn comes. It may run again after a retry. */
export type TransferJob = (context: TransferContext) => Promise<void>

interface Item {
  view: TransferView
  owner: EventSink
  job: TransferJob
  controller: AbortController | undefined
  lastSent: number
  /** For the speed: bytes and time of the last sample. */
  rateBytes: number
  rateAt: number
  /** Called when the transfer finishes (for notifications). */
  onFinished: ((view: TransferView) => void) | undefined
}

export interface TransferQueueOptions {
  concurrency?: number
  now?: () => number
}

export interface NewTransfer {
  sessionId: string
  direction: TransferView['direction']
  name: string
  remotePath: string
  localPath?: string
  size?: number | null
  job: TransferJob
  onFinished?: (view: TransferView) => void
}

/**
 * Every transfer of every window, run TRANSFER_CONCURRENCY at a time in the
 * order they were added. Each window sees only its own transfers.
 */
export class TransferQueue {
  private readonly items = new Map<string, Item>()
  private readonly order: string[] = []
  private running = 0
  private readonly concurrency: number
  private readonly now: () => number

  constructor(options: TransferQueueOptions = {}) {
    this.concurrency = options.concurrency ?? TRANSFER_CONCURRENCY
    this.now = options.now ?? Date.now
  }

  add(owner: EventSink, transfer: NewTransfer): TransferView {
    const view: TransferView = {
      id: randomUUID(),
      sessionId: transfer.sessionId,
      direction: transfer.direction,
      name: transfer.name,
      remotePath: transfer.remotePath,
      ...(transfer.localPath === undefined ? {} : { localPath: transfer.localPath }),
      state: 'queued',
      bytes: 0,
      size: transfer.size ?? null,
      rate: 0,
    }
    const item: Item = {
      view,
      owner,
      job: transfer.job,
      controller: undefined,
      lastSent: 0,
      rateBytes: 0,
      rateAt: 0,
      onFinished: transfer.onFinished,
    }
    this.items.set(view.id, item)
    this.order.push(view.id)
    this.send(item)
    this.prune(owner)
    this.schedule()
    return { ...view }
  }

  list(owner: EventSink): TransferView[] {
    return this.order.flatMap((id) => {
      const item = this.items.get(id)
      return item?.owner.id === owner.id ? [{ ...item.view }] : []
    })
  }

  get(owner: EventSink, id: string): TransferView {
    return { ...this.owned(owner, id).view }
  }

  cancel(owner: EventSink, id: string): void {
    const item = this.owned(owner, id)
    if (FINISHED_TRANSFER_STATES.has(item.view.state)) return
    this.stop(item, 'cancelled')
  }

  /** A failed or cancelled transfer goes back to the end of the queue. */
  retry(owner: EventSink, id: string): void {
    const item = this.owned(owner, id)
    if (item.view.state !== 'failed' && item.view.state !== 'cancelled') return
    const index = this.order.indexOf(id)
    if (index >= 0) this.order.splice(index, 1)
    this.order.push(id)
    this.reset(item, 'queued')
    this.send(item)
    this.schedule()
  }

  /** Removes the window's finished transfers from the list. */
  clearFinished(owner: EventSink): void {
    for (const id of [...this.order]) {
      const item = this.items.get(id)
      if (item?.owner.id === owner.id && FINISHED_TRANSFER_STATES.has(item.view.state)) {
        this.remove(id)
      }
    }
  }

  /** The window is gone: its transfers stop and are forgotten. */
  dropAllFor(owner: EventSink): void {
    for (const id of [...this.order]) {
      const item = this.items.get(id)
      if (item?.owner.id !== owner.id) continue
      if (!FINISHED_TRANSFER_STATES.has(item.view.state)) this.stop(item, 'cancelled', true)
      this.remove(id)
    }
  }

  /** Stops every unfinished transfer (the app quits). */
  cancelAll(): void {
    for (const item of this.items.values()) {
      if (!FINISHED_TRANSFER_STATES.has(item.view.state)) this.stop(item, 'cancelled', true)
    }
  }

  /** Unfinished transfers of all windows. */
  activeCount(): number {
    return [...this.items.values()].filter((item) => !FINISHED_TRANSFER_STATES.has(item.view.state))
      .length
  }

  private owned(owner: EventSink, id: string): Item {
    const item = this.items.get(id)
    if (item?.owner.id !== owner.id) throw new AppError('TRANSFER_NOT_FOUND')
    return item
  }

  private remove(id: string): void {
    this.items.delete(id)
    const index = this.order.indexOf(id)
    if (index >= 0) this.order.splice(index, 1)
  }

  /** Keeps at most MAX_FINISHED_KEPT finished transfers per window. */
  private prune(owner: EventSink): void {
    const finished = this.order.filter((id) => {
      const item = this.items.get(id)
      return item?.owner.id === owner.id && FINISHED_TRANSFER_STATES.has(item.view.state)
    })
    for (const id of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_KEPT))) {
      this.remove(id)
    }
  }

  private reset(item: Item, state: TransferState): void {
    const view = item.view
    view.state = state
    view.bytes = 0
    view.rate = 0
    delete view.error
    delete view.startedAt
    delete view.finishedAt
  }

  private stop(item: Item, state: 'cancelled', silent = false): void {
    const wasRunning = item.view.state === 'running'
    item.controller?.abort()
    item.controller = undefined
    this.finish(item, state, undefined, silent)
    if (wasRunning) {
      this.running--
      this.schedule()
    }
  }

  private finish(item: Item, state: TransferState, error?: ErrorCode, silent = false): void {
    const view = item.view
    view.state = state
    view.rate = 0
    view.finishedAt = this.now()
    if (error === undefined) delete view.error
    else view.error = error
    if (!silent) {
      this.send(item)
      item.onFinished?.({ ...view })
    }
  }

  private schedule(): void {
    while (this.running < this.concurrency) {
      const next = this.order
        .map((id) => this.items.get(id))
        .find((item) => item?.view.state === 'queued')
      if (next === undefined) return
      this.start(next)
    }
  }

  private start(item: Item): void {
    const controller = new AbortController()
    item.controller = controller
    this.running++
    const view = item.view
    view.state = 'running'
    view.bytes = 0
    view.startedAt = this.now()
    item.rateBytes = 0
    item.rateAt = view.startedAt
    this.send(item)
    const context: TransferContext = {
      id: view.id,
      signal: controller.signal,
      progress: (bytes, size) => {
        if (controller.signal.aborted) return
        view.bytes = bytes
        view.size = size
        this.updateRate(item)
        if (this.now() - item.lastSent >= PROGRESS_INTERVAL_MS) this.send(item)
      },
    }
    void item.job(context).then(
      () => {
        if (item.controller !== controller) return
        item.controller = undefined
        this.running--
        if (view.size !== null) view.bytes = Math.max(view.bytes, view.size)
        this.finish(item, 'done')
        this.schedule()
      },
      (error: unknown) => {
        if (item.controller !== controller) return
        item.controller = undefined
        this.running--
        if (error instanceof WaitAndRetry) this.wait(item, error.until)
        else {
          const code = error instanceof AppError ? error.code : 'SFTP_FAILED'
          if (code === 'OPERATION_CANCELLED') this.finish(item, 'cancelled')
          else this.finish(item, 'failed', code)
        }
        this.schedule()
      },
    )
  }

  /** Off the running slots until the connection is back, then first in line again. */
  private wait(item: Item, until: Promise<unknown>): void {
    this.reset(item, 'waiting')
    this.send(item)
    until.then(
      () => {
        if (item.view.state !== 'waiting' || !this.items.has(item.view.id)) return
        item.view.state = 'queued'
        const index = this.order.indexOf(item.view.id)
        if (index > 0) {
          this.order.splice(index, 1)
          this.order.unshift(item.view.id)
        }
        this.send(item)
        this.schedule()
      },
      (error: unknown) => {
        if (item.view.state !== 'waiting') return
        this.finish(item, 'failed', error instanceof AppError ? error.code : 'SFTP_FAILED')
      },
    )
  }

  private updateRate(item: Item): void {
    const now = this.now()
    const elapsed = now - item.rateAt
    if (elapsed < 250) return
    const instant = ((item.view.bytes - item.rateBytes) * 1000) / elapsed
    item.view.rate = item.view.rate === 0 ? instant : item.view.rate * 0.7 + instant * 0.3
    item.rateBytes = item.view.bytes
    item.rateAt = now
  }

  private send(item: Item): void {
    item.lastSent = this.now()
    if (item.owner.isDestroyed()) return
    item.owner.send('transfer:update', { ...item.view })
  }
}
