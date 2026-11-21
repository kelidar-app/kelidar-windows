/**
 * How many SFTP requests a transfer keeps in flight. Too few and a distant
 * server is slow; too many and the connection's queue fills up, so every
 * keystroke typed in a terminal on the same connection waits behind file
 * data. The pacer watches each request's round trip: while it stays close to
 * the fastest one seen lately, the window grows by about one request per
 * round trip; when requests start to queue, it shrinks.
 */
export interface PacerOptions {
  min: number
  max: number
  start: number
  /** Queueing delay (round trip above the fastest) the pacer accepts. */
  targetDelayMs: number
  /** The fastest round trip is remembered for about two of these. */
  baseWindowMs: number
}

export const DEFAULT_PACER: PacerOptions = {
  min: 2,
  max: 64,
  start: 8,
  targetDelayMs: 25,
  baseWindowMs: 10_000,
}

export class Pacer {
  private window: number
  private bucketMin = Infinity
  private previousMin = Infinity
  private bucketStart: number
  private lastCut = -Infinity
  private readonly options: PacerOptions

  constructor(
    options: Partial<PacerOptions> = {},
    private readonly now: () => number = () => performance.now(),
  ) {
    this.options = { ...DEFAULT_PACER, ...options }
    this.window = this.options.start
    this.bucketStart = now()
  }

  /** Requests allowed in flight now. */
  get limit(): number {
    return Math.floor(this.window)
  }

  /** The fastest round trip of roughly the last two base windows. */
  get baseRtt(): number {
    return Math.min(this.bucketMin, this.previousMin)
  }

  /** One request's round trip, in milliseconds. */
  sample(rttMs: number): void {
    const now = this.now()
    if (now - this.bucketStart >= this.options.baseWindowMs) {
      this.previousMin = this.bucketMin
      this.bucketMin = Infinity
      this.bucketStart = now
    }
    this.bucketMin = Math.min(this.bucketMin, rttMs)
    const queued = rttMs - this.baseRtt
    const { min, max, targetDelayMs } = this.options
    if (queued <= targetDelayMs) {
      this.window = Math.min(max, this.window + 1 / this.window)
    } else if (queued > targetDelayMs * 2 && now - this.lastCut > rttMs) {
      // At most one cut per round trip: the requests already in flight saw the same queue.
      this.window = Math.max(min, this.window * 0.7)
      this.lastCut = now
    }
  }
}
