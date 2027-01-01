/** Delays before asking Shaka to resume a stream that failed; the last repeats. */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

/** Playing, but neither the playhead nor the buffer moved for this long. */
const STALL_TIMEOUT_MS = 20_000;

/** Waits before reloading again after a reload failed; then it is the viewer's turn. */
const RELOAD_DELAYS_MS = [10_000, 20_000, 40_000];

/** Play this far past a reload before another one is allowed. */
const RELOAD_PROVEN_AFTER_S = 10;

const CHECK_INTERVAL_MS = 1_000;

export interface PlaybackRecoveryHooks {
  element: () => HTMLVideoElement | null;
  /** Resume the current stream where it failed. */
  retry: () => void;
  /** Start a new session at the current position; false when that failed. */
  reload: () => Promise<boolean>;
  /** Recovery gave up; tell the viewer. */
  fail: (error: unknown) => void;
  /** Media arrived again after a failure. */
  recovered: () => void;
}

/**
 * Brings playback back after a failure a page refresh would fix: lost
 * connections, a tab iOS suspended, an expired streaming session.
 *
 * Retries the stream while the buffer keeps playing. Once playback is stuck it
 * reloads, which drops that buffer. When that does not help either it shows the
 * error and only tries again a few times, when the tab becomes visible, or when
 * the network returns.
 */
export class PlaybackRecovery {
  private attempts = 0;
  private reloading = false;
  private gaveUp = false;
  /** A reload failed, so there is no stream left to resume. */
  private streamLost = false;
  private failedReloads = 0;
  /** Position of the last reload, until playback got well past it. */
  private reloadedAt: number | null = null;
  private failure: unknown = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private checkTimer: ReturnType<typeof setInterval> | undefined;
  private lastTime = 0;
  private lastBufferedEnd = 0;
  private movedAt = 0;
  /** Tells a reload that finishes late that another video took over. */
  private generation = 0;

  constructor(private readonly hooks: PlaybackRecoveryHooks) {}

  /** Watch a stream that loaded. */
  start(): void {
    if (this.checkTimer) return;
    this.resetMovement();
    this.checkTimer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
    document.addEventListener("visibilitychange", this.wake);
    window.addEventListener("pageshow", this.wake);
    window.addEventListener("online", this.wake);
  }

  /** Stop watching and forget earlier attempts, e.g. for a new video. */
  reset(): void {
    this.generation += 1;
    clearInterval(this.checkTimer);
    this.checkTimer = undefined;
    this.reloading = false;
    this.streamLost = false;
    this.failedReloads = 0;
    this.clearFailure();
    this.attempts = 0;
    this.reloadedAt = null;
    document.removeEventListener("visibilitychange", this.wake);
    window.removeEventListener("pageshow", this.wake);
    window.removeEventListener("online", this.wake);
  }

  /** The stream stopped loading. `resumable` is false when only a reload helps. */
  handleFailure(error: unknown, resumable: boolean): void {
    if (this.reloading || this.gaveUp) return;
    this.failure = error;
    // `wake` picks this up once the network is back.
    if (!navigator.onLine || this.retryTimer) return;

    if (!resumable) {
      this.reloadOrFail();
      return;
    }
    const delay = RETRY_DELAYS_MS[Math.min(this.attempts, RETRY_DELAYS_MS.length - 1)];
    this.attempts += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.hooks.retry();
    }, delay);
  }

  /** Reload now, regardless of earlier attempts. */
  async reload(): Promise<void> {
    if (this.reloading) return;
    const generation = this.generation;
    this.reloading = true;
    this.clearFailure();
    this.reloadedAt = this.hooks.element()?.currentTime ?? 0;
    const loaded = await this.hooks.reload();
    if (generation !== this.generation) return;
    this.reloading = false;
    this.streamLost = !loaded;
    this.failedReloads = loaded ? 0 : this.failedReloads + 1;
    this.gaveUp = !loaded;
    this.attempts = 0;
    this.resetMovement();
  }

  private reloadOrFail(): void {
    if (this.reloadedAt === null) {
      void this.reload();
      return;
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.gaveUp = true;
    this.hooks.fail(this.failure);
  }

  private clearFailure(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.failure = null;
    this.gaveUp = false;
  }

  private readonly wake = (): void => {
    if (document.visibilityState === "hidden" || !navigator.onLine || this.reloading) return;
    // Timers were frozen with the tab; that time does not count as a stall.
    this.resetMovement();
    if (this.streamLost) {
      this.failedReloads = 0;
      void this.reload();
      return;
    }
    if (this.failure === null) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.gaveUp = false;
    this.attempts = 0;
    this.reloadedAt = null;
    this.hooks.retry();
  };

  private bufferedEnd(element: HTMLVideoElement): number {
    const { buffered } = element;
    return buffered.length > 0 ? buffered.end(buffered.length - 1) : 0;
  }

  private resetMovement(): void {
    const element = this.hooks.element();
    this.lastTime = element?.currentTime ?? 0;
    this.lastBufferedEnd = element ? this.bufferedEnd(element) : 0;
    this.movedAt = Date.now();
  }

  private check(): void {
    const element = this.hooks.element();
    if (this.reloading) return;
    if (this.streamLost) {
      const delay = RELOAD_DELAYS_MS[this.failedReloads - 1];
      const active = document.visibilityState === "visible" && navigator.onLine;
      if (active && delay !== undefined && Date.now() - this.movedAt >= delay) void this.reload();
      return;
    }
    if (!element) return;

    const bufferGrew = this.bufferedEnd(element) > this.lastBufferedEnd;
    const moved = bufferGrew || element.currentTime !== this.lastTime;
    if (bufferGrew && this.failure !== null) {
      this.clearFailure();
      this.attempts = 0;
      this.hooks.recovered();
    }
    if (
      this.reloadedAt !== null &&
      this.failure === null &&
      element.currentTime > this.reloadedAt + RELOAD_PROVEN_AFTER_S
    ) {
      this.reloadedAt = null;
      this.attempts = 0;
    }

    const waiting = !element.paused && !element.ended && document.visibilityState === "visible";
    if (moved || !waiting || !navigator.onLine) {
      this.resetMovement();
      return;
    }
    if (this.gaveUp || Date.now() - this.movedAt < STALL_TIMEOUT_MS) return;
    this.resetMovement();
    this.failure ??= new Error("Playback stalled");
    this.reloadOrFail();
  }
}
