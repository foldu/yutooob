/**
 * Shaka Player adapter for googlevideo's SABR streaming adapter.
 *
 * Derived from kira's `src/streaming/ShakaPlayerAdapter.ts`
 * (https://github.com/LuanRT/kira — MIT, Copyright (c) 2025 LuanRT) and
 * substantially reworked since: every segment a UMP response carries is drained
 * and cached, init/index requests are told apart from media, partial cache
 * entries are refused, and PO-token rejection and playback statistics are
 * reported. See docs/NOTICE.md.
 */
import shaka from "shaka-player/dist/shaka-player.compiled";

import {
  createSegmentCacheKey,
  createSegmentCacheKeyFromMetadata,
  getUniqueFormatId,
  type CacheManager,
  type RequestMetadataManager,
} from "googlevideo/utils";

import type { SabrFormat } from "googlevideo/shared-types";
import type { ReloadPlaybackContext } from "googlevideo/protos";

import {
  SabrUmpProcessor,
  type PlayerHttpRequest,
  type RequestFilter,
  type ResponseFilter,
  type SabrPlayerAdapter,
  type SabrRequestMetadata,
} from "googlevideo/sabr-streaming-adapter";

import { playbackDiagnostics } from "@/diagnostics/playbackDiagnostics";

import { selectSabrSegment, type SabrSegment, type SabrSegmentSelection } from "./sabrSegments";
import {
  ATTESTATION_PENDING,
  ATTESTATION_REJECTED,
  classifySabrEmptyResponse,
  type SabrEmptyResponseOutcome,
} from "./sabrProtection";

import {
  asMap,
  checkExtension,
  createRecoverableError,
  getInjectedProxyFunction,
  headersToGenericObject,
  makeResponse,
} from "@/utils/helpers";

/**
 * googlevideo 5 no longer exports `isGoogleVideoURL`, so keep a local copy of
 * the v4 implementation. It deliberately matches by path/query rather than
 * hostname so that `sabr://` URIs and already-proxied URLs
 * (`/api/proxy/videoplayback?...&sabr=1`) still count as googlevideo requests.
 */
function isGoogleVideoURL(url: string): boolean {
  if (url.startsWith("sabr://")) return true;

  const [urlPart, queryPart = ""] = url.split("?");

  if (urlPart.endsWith("/videoplayback")) {
    const params = new URLSearchParams(queryPart);
    return (
      params.get("source") === "youtube" ||
      params.has("sabr") ||
      params.has("lsig") ||
      params.has("expire")
    );
  }

  if (urlPart.includes("/videoplayback/")) {
    const pathParts = urlPart.split("/");
    return ["videoplayback", "sabr", "lsig", "expire"].some((part) => pathParts.includes(part));
  }

  return false;
}

/** Human-readable name for a Shaka request type, for the playback report. */
function requestTypeName(requestType: shaka.net.NetworkingEngine.RequestType): string {
  for (const [name, value] of Object.entries(shaka.net.NetworkingEngine.RequestType)) {
    if (value === requestType) return name.toLowerCase();
  }
  return String(requestType);
}

/**
 * Maximum number of times a SABR request is resent after the server asks for a
 * backoff. Protected streams answer the first requests with policy only, then
 * serve media once the playback session has been established.
 */
const MAX_BACKOFF_ATTEMPTS = 4;

/**
 * Below this much buffered media the player is about to stall (or has not
 * started), so a request goes out despite a server backoff. If the server
 * insists, it answers with policy only and the retry waits after all.
 */
const STARVING_BELOW_S = 2;

/**
 * A startup backoff this long before any media arrived is YouTube holding the
 * stream (usually a SABR context update/ad wait). Asking the owner to start a
 * fresh playback session is faster than waiting out the hold.
 */
const STARTUP_HOLD_MIN_MS = 1_000;

/**
 * How many times a request is rebuilt with a fresh PO token after the server
 * answered it with `STREAM_PROTECTION_STATUS` 2 (attestation pending) or 3
 * (rejected). One retry is normally enough: the first request carries whatever
 * token the session started with, the retry carries a newly minted one.
 */
const MAX_ATTESTATION_ATTEMPTS = 2;

/**
 * How many times a request is rebuilt after a `RELOAD_PLAYER_RESPONSE`. The
 * server asks for a new player response (streaming URL and ustreamer config)
 * and will not serve media until the request is built against it.
 */
const MAX_RELOAD_ATTEMPTS = 2;

/**
 * A response still being read after Shaka got its segment is aborted when no
 * bytes arrive for this long, so requests waiting on it go to the network.
 */
const DRAIN_STALL_TIMEOUT_MS = 15_000;

/**
 * A request that delivers no bytes for this long is dead: iOS drops the sockets
 * of a suspended tab without failing the fetch. Shaka's own 30 s timeout is
 * longer than the buffer usually lasts.
 */
const REQUEST_IDLE_TIMEOUT_MS = 10_000;

/** How many times a dead or interrupted request is rebuilt and sent again. */
const MAX_INTERRUPTED_ATTEMPTS = 2;

/**
 * A SABR request on the network for one format. Its response usually carries
 * the next segments of that format too, so later requests for the format wait
 * for it instead of downloading the same readahead in parallel.
 */
interface InflightRequest {
  formatKey: string;
  /** Called after every chunk the response delivers, and once it is done. */
  listeners: Set<() => void>;
  finished: boolean;
  /** The response outlives its request; the background read finishes it. */
  handedToDrain: boolean;
}

/** The SABR server asked us to retry this request after a pause. */
class SabrBackoff extends Error {
  constructor(readonly delayMs: number) {
    super("SABR server asked for a backoff");
  }
}

/** The server held the start of playback with a long backoff and no media. */
class SabrStartupHold extends Error {
  constructor(readonly delayMs: number) {
    super("SABR server held the start of playback");
  }
}

/**
 * The server wants the player response reloaded before it serves media.
 *
 * Unlike a redirect, this is not something the SABR adapter's response
 * interceptor can complete on its own: the player response has to be fetched
 * again and the adapter pointed at the new streaming URL and ustreamer config.
 * The empty response that used to be handed to Shaka here was parsed as an
 * MP4 index and surfaced as `MP4_SIDX_WRONG_BOX_TYPE` (3004).
 */
class SabrReload extends Error {
  constructor(readonly context?: ReloadPlaybackContext) {
    super("SABR server asked to reload the playback context");
  }
}

/**
 * The server wants a newly minted PO token before it will serve media.
 *
 * Status 2 means "attestation pending", 3 "rejected"; googlevideo's own
 * `SabrStream` mints a new token for both. Resending the current request would
 * only repeat the stale token, so the adapter rebuilds it instead; the backend
 * rebuilds its BotGuard minter for that refresh as well, because a minter whose
 * tokens are all refused cannot be fixed by minting another token from it.
 */
class SabrAttestation extends Error {
  constructor(
    readonly status: number,
    readonly delayMs?: number,
  ) {
    super(`SABR stream protection status ${status}`);
  }
}

/**
 * The response carried no segment for the request. That is not a transport
 * failure: it is how the SABR server says "nothing for you right now".
 */
class SabrEmptyResponse extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** The connection died before the response delivered the requested segment. */
class SabrInterrupted extends Error {
  constructor() {
    super("SABR response was interrupted");
  }
}

/** A SABR request whose request metadata could not be found or rebuilt. */
class SabrMissingMetadata extends Error {
  constructor() {
    super("SABR request metadata is missing");
  }
}

/** Counters for the playback report; they explain SABR oddities after the fact. */
export interface ShakaPlayerAdapterStats {
  /** Segments answered from the cache instead of the network. */
  segmentsFromCache: number;
  /** Extra segments from a multi-segment response, kept for later requests. */
  segmentsStored: number;
  /** Responses that carried no segment for the request. */
  emptyResponses: number;
  /** Times a server-requested backoff delayed a retry. */
  backoffRetries: number;
  /** Requests that waited out a backoff before going to the network. */
  backoffWaits: number;
  /** Requests sent during a backoff because the player had nothing to play. */
  backoffsSkipped: number;
  /** Times a request was rebuilt with a fresh PO token after an attestation ask. */
  attestationRetries: number;
  /** Times the playback context was reloaded after the server asked for it. */
  playbackReloads: number;
  /** Bytes currently held in the segment cache. */
  cacheBytes: number;
}

interface ShakaResponseArgs {
  uri: string;
  request: shaka.extern.Request;
  requestType: shaka.net.NetworkingEngine.RequestType;
  response: Response;
  arrayBuffer?: Uint8Array | ArrayBuffer;
}

export class ShakaPlayerAdapter implements SabrPlayerAdapter {
  protected player: shaka.Player | null = null;
  private requestMetadataManager?: RequestMetadataManager;
  private cacheManager?: CacheManager;
  private abortController?: AbortController;

  /**
   * Called when the server rejects the playback attestation. The owner renews
   * the PO token so the next request carries one the server accepts.
   */
  public onPoTokenRejected?: () => void;

  /**
   * Fetches the player response again and points the SABR adapter at the new
   * streaming URL and ustreamer config. Registered by the owner, which knows
   * how to talk to YouTube.js.
   */
  public onPlaybackReload?: (context?: ReloadPlaybackContext) => Promise<void>;

  /**
   * Called when the server holds a fresh playback session at startup with a
   * long backoff and no media. Returning true makes the load fail so the owner
   * can retry with a fresh playback session; false lets the server delay be
   * waited out normally.
   */
  public onStartupHold?: (hold: {
    backoffMs: number;
    reason: "context-update" | "backoff";
  }) => boolean;

  /**
   * Rebuilds a Shaka request into its SABR form. This is the SABR adapter's own
   * interceptor, kept so an attestation retry can build the request again with
   * a freshly minted PO token instead of resending the stale one.
   */
  private requestInterceptor?: RequestFilter;

  /** The SABR adapter's response interceptor; see `finishEarlyResponse`. */
  private responseInterceptor?: ResponseFilter;

  private readonly inflight = new Set<InflightRequest>();

  /** Responses still being read after their request was answered. */
  private readonly drainControllers = new Set<AbortController>();

  /**
   * Requests answered before their response was read to the end. The SABR
   * interceptor must see the whole response (playback cookie, last segment),
   * so it runs when the read finishes instead of in Shaka's response filter.
   */
  private readonly earlyResponses = new WeakSet<shaka.extern.Request>();

  /** Where each Shaka request started, before the SABR interceptor rewrote it. */
  private readonly requestSnapshots = new WeakMap<shaka.extern.Request, PlayerHttpRequest>();

  /**
   * Until when the server asked us not to send SABR requests. googlevideo
   * applies that backoff in its request interceptor, before the cache is
   * checked, so segments the server had already delivered were held back too:
   * a 4 s backoff at startup became a 4 s spinner. Only the network waits now.
   */
  private backoffUntil = 0;

  /** Init and index ranges alone cannot start playback. */
  private mediaDelivered = false;

  /** Rewrites a googlevideo URL for the same-origin proxy, if one is in use. */
  private urlRewriter?: (url: string) => string;

  public setUrlRewriter(rewriter: (url: string) => string): void {
    this.urlRewriter = rewriter;
  }

  private readonly stats = {
    segmentsFromCache: 0,
    segmentsStored: 0,
    emptyResponses: 0,
    backoffRetries: 0,
    backoffWaits: 0,
    backoffsSkipped: 0,
    attestationRetries: 0,
    playbackReloads: 0,
  };

  private requestFilter?: (
    type: shaka.net.NetworkingEngine.RequestType,
    request: shaka.extern.Request,
    context?: shaka.extern.RequestContext,
  ) => Promise<void>;
  private responseFilter?: (
    type: shaka.net.NetworkingEngine.RequestType,
    response: shaka.extern.Response,
    context?: shaka.extern.RequestContext,
  ) => Promise<void>;

  public initialize(
    player: shaka.Player,
    requestMetadataManager: RequestMetadataManager,
    cacheManager: CacheManager,
  ): void {
    this.player = player;
    this.requestMetadataManager = requestMetadataManager;
    this.cacheManager = cacheManager;

    const networkingEngine = shaka.net.NetworkingEngine;
    const schemes = ["http", "https"];

    if (!shaka.net.HttpFetchPlugin.isSupported())
      throw new Error("The Fetch API is not supported in this browser.");

    schemes.forEach((scheme) => {
      networkingEngine.registerScheme(
        scheme,
        this.parseRequest.bind(this),
        networkingEngine.PluginPriority.PREFERRED,
      );
    });
  }

  private parseRequest(
    uri: string,
    request: shaka.extern.Request,
    requestType: shaka.net.NetworkingEngine.RequestType,
    progressUpdated: shaka.extern.ProgressUpdated,
    headersReceived: shaka.extern.HeadersReceived,
    config: shaka.extern.SchemePluginConfig,
  ): shaka.extern.IAbortableOperation<shaka.extern.Response> {
    const headers = new Headers();
    asMap(request.headers).forEach((value, key) => {
      headers.append(key as string, value);
    });

    const controller = new AbortController();
    this.abortController = controller;

    const init: RequestInit = {
      body: (request.body as any) || undefined,
      headers,
      method: request.method,
      signal: this.abortController.signal,
      credentials: request.allowCrossSiteCredentials ? "include" : undefined,
      ...(request.body ? { duplex: "half" } : {}),
    } as RequestInit;

    const abortStatus = { canceled: false, timedOut: false };

    const minBytes = config.minBytesForProgressEvents || 0;

    const pendingRequest = this.request(
      uri,
      request,
      requestType,
      init,
      controller,
      abortStatus,
      progressUpdated,
      headersReceived,
      minBytes,
    );

    const operation = new shaka.util.AbortableOperation(pendingRequest, () => {
      abortStatus.canceled = true;
      controller.abort();
      return Promise.resolve();
    });

    const timeoutMs = request.retryParameters.timeout;
    if (timeoutMs) {
      const timer = new shaka.util.Timer(() => {
        abortStatus.timedOut = true;
        controller.abort();
        console.warn("[ShakaPlayerAdapter]", "Request aborted due to timeout:", uri, requestType);
      });
      timer.tickAfter(timeoutMs / 1000);
      operation.finally(() => timer.stop());
    }

    return operation;
  }

  /**
   * The cached bytes that answer this request, if the cache has all of them.
   * Reading a media segment removes it from the cache.
   */
  private lookupCachedSegment(requestMetadata: SabrRequestMetadata): ArrayBuffer | null {
    if (!requestMetadata.byteRange || !this.cacheManager) {
      return null;
    }

    const segmentKey = createSegmentCacheKeyFromMetadata(requestMetadata);

    let arrayBuffer = (
      requestMetadata.isInit
        ? this.cacheManager.getInitSegment(segmentKey)
        : this.cacheManager.getSegment(segmentKey)
    )?.buffer as ArrayBuffer;

    if (!arrayBuffer?.byteLength) {
      return null;
    }

    if (requestMetadata.isInit) {
      // The cached entry is the whole stream prefix, which both `init_range`
      // and `index_range` requests slice. A prefix that does not reach the
      // requested range cannot answer this request; asking the network beats
      // handing Shaka a truncated buffer (its MP4 index parser throws 3004).
      if (
        !requestMetadata.byteRange ||
        arrayBuffer.byteLength < requestMetadata.byteRange.end + 1
      ) {
        return null;
      }
      arrayBuffer = arrayBuffer.slice(
        requestMetadata.byteRange.start,
        requestMetadata.byteRange.end + 1,
      );
    }

    if (!arrayBuffer.byteLength) {
      return null;
    }

    // A media entry has to be big enough for the range it is keyed by. A short
    // entry means the wrong bytes were stored (or the range belongs to another
    // rendition); asking the network beats appending garbage.
    if (!requestMetadata.isInit && requestMetadata.byteRange) {
      const expected = requestMetadata.byteRange.end - requestMetadata.byteRange.start + 1;
      // Tolerate a little rounding between the segment index and the server's
      // own byte count, but not a slice of some other segment.
      if (arrayBuffer.byteLength < expected * 0.9) {
        return null;
      }
    }

    return arrayBuffer;
  }

  private async handleCachedRequest(
    requestMetadata: SabrRequestMetadata,
    uri: string,
    request: shaka.extern.Request,
    progressUpdated: shaka.extern.ProgressUpdated,
    headersReceived: shaka.extern.HeadersReceived,
    requestType: shaka.net.NetworkingEngine.RequestType,
  ): Promise<shaka.extern.Response | null> {
    const arrayBuffer = this.lookupCachedSegment(requestMetadata);
    if (!arrayBuffer) {
      return null;
    }
    return this.respondFromCache(
      arrayBuffer,
      requestMetadata,
      uri,
      request,
      progressUpdated,
      headersReceived,
      requestType,
    );
  }

  private respondFromCache(
    arrayBuffer: ArrayBuffer,
    requestMetadata: SabrRequestMetadata,
    uri: string,
    request: shaka.extern.Request,
    progressUpdated: shaka.extern.ProgressUpdated,
    headersReceived: shaka.extern.HeadersReceived,
    requestType: shaka.net.NetworkingEngine.RequestType,
  ): shaka.extern.Response {
    const headers = {
      "content-type": requestMetadata.format?.mimeType?.split(";")[0] || "",
      "content-length": arrayBuffer.byteLength.toString(),
      "x-shaka-from-cache": "true",
    };

    headersReceived(headers);
    progressUpdated(0, arrayBuffer.byteLength, 0);

    if (!requestMetadata.isInit) this.mediaDelivered = true;
    this.stats.segmentsFromCache += 1;
    playbackDiagnostics.noteSabrStatus("segment-cached", {
      url: uri,
      isInit: !!requestMetadata.isInit,
      bytes: arrayBuffer.byteLength,
      segment: requestMetadata.byteRange
        ? { start: requestMetadata.byteRange.start, end: requestMetadata.byteRange.end }
        : null,
    });

    return makeResponse(headers, arrayBuffer, 200, uri, uri, request, requestType);
  }

  private notifyInflight(entry: InflightRequest): void {
    for (const wake of entry.listeners) wake();
  }

  private finishInflight(entry: InflightRequest): void {
    if (entry.finished) return;
    entry.finished = true;
    this.inflight.delete(entry);
    this.notifyInflight(entry);
  }

  /**
   * Wait while another request for this format is on the network, then claim
   * the format for this request. Returns early, without a claim but with the
   * bytes, once a response in flight has delivered the segment this request
   * wants.
   *
   * The check and the claim happen in the same turn, so two requests that
   * start together cannot both decide the format is free.
   */
  private async claimFormat(
    formatKey: string,
    takeCached: () => ArrayBuffer | null,
    signal: AbortSignal,
  ): Promise<{ entry: InflightRequest | null; waited: boolean; cached: ArrayBuffer | null }> {
    let waited = false;
    for (;;) {
      if (signal.aborted) return { entry: null, waited, cached: null };
      const cached = waited ? takeCached() : null;
      if (cached) return { entry: null, waited, cached };

      const pending = [...this.inflight].filter((entry) => entry.formatKey === formatKey);
      if (pending.length === 0) {
        const entry: InflightRequest = {
          formatKey,
          listeners: new Set(),
          finished: false,
          handedToDrain: false,
        };
        this.inflight.add(entry);
        return { entry, waited, cached: null };
      }

      waited = true;
      await new Promise<void>((resolve) => {
        const wake = () => {
          for (const entry of pending) entry.listeners.delete(wake);
          signal.removeEventListener("abort", wake);
          resolve();
        };
        for (const entry of pending) entry.listeners.add(wake);
        signal.addEventListener("abort", wake);
      });
    }
  }

  /**
   * Let the SABR adapter see a response that was answered early, once it has
   * been read to the end. It takes the playback cookie, backoff and the last
   * segment's position (which later requests report as buffered) from it.
   */
  private async finishEarlyResponse(
    uri: string,
    request: shaka.extern.Request,
    response: Response,
    requestType: shaka.net.NetworkingEngine.RequestType,
    data: Uint8Array,
  ): Promise<void> {
    const interceptor = this.responseInterceptor;
    if (!interceptor || !this.player) return;
    this.takeServerBackoff(uri);
    try {
      await interceptor({
        url: uri,
        method: request.method,
        headers: headersToGenericObject(response.headers),
        data,
        makeRequest: this.followupRequester(requestType),
      });
    } catch (error) {
      playbackDiagnostics.noteSabrStatus("response-interceptor-failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Take the response's backoff before googlevideo sees it, so the wait
   * happens in `request` only when a request actually goes to the network.
   */
  private takeServerBackoff(url: string): void {
    const policy =
      this.requestMetadataManager?.getRequestMetadata(url)?.streamInfo?.nextRequestPolicy;
    const delayMs = policy?.backoffTimeMs ?? 0;
    if (!policy || delayMs <= 0) return;
    this.backoffUntil = Math.max(this.backoffUntil, Date.now() + delayMs);
    policy.backoffTimeMs = 0;
    playbackDiagnostics.noteBackoff(delayMs, 0);
  }

  /** Media buffered ahead of the playhead, for both tracks. */
  private bufferedAheadSeconds(): number {
    const element = this.player?.getMediaElement();
    if (!element) return 0;
    const time = element.currentTime;
    const ranges = element.buffered;
    for (let index = 0; index < ranges.length; index += 1) {
      if (ranges.start(index) <= time + 0.1 && ranges.end(index) > time) {
        return ranges.end(index) - time;
      }
    }
    return 0;
  }

  private waitForBackoff(signal: AbortSignal): Promise<void> {
    const delayMs = this.backoffUntil - Date.now();
    if (delayMs <= 0 || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, delayMs);
      signal.addEventListener("abort", done);
    });
  }

  /** How the SABR adapter's response interceptor issues a follow-up request. */
  private followupRequester(
    type: shaka.net.NetworkingEngine.RequestType,
    context?: shaka.extern.RequestContext,
  ) {
    return async (url: string, headers: Record<string, string>) => {
      this.checkPlayerStatus();
      const networkingEngine = this.player.getNetworkingEngine();
      if (!networkingEngine) throw new Error("Networking engine is gone");
      const retryParameters = this.player.getConfiguration().streaming.retryParameters;
      const redirectRequest = shaka.net.NetworkingEngine.makeRequest([url], retryParameters);
      Object.assign(redirectRequest.headers, headers);

      const requestOperation = networkingEngine.request(type, redirectRequest, context);
      const redirectResponse = await requestOperation.promise;

      return {
        url: redirectResponse.uri,
        method: redirectResponse.originalRequest.method,
        headers: redirectResponse.headers,
        data: redirectResponse.data,
      };
    };
  }

  /**
   * Read a SABR/UMP response and return the segment the player asked for.
   *
   * A response can carry several complete segments (the server fills its
   * readahead budget, often several megabytes), and only one of them can be
   * returned to Shaka. Every segment is cached as soon as it is complete, so
   * the following segment requests are answered locally: the streaming server
   * considers them delivered and would otherwise reply with a policy-only
   * response that carries no media at all.
   *
   * Shaka gets its segment as soon as that segment is complete; the rest of the
   * response is read in the background. Waiting for the whole response held
   * the first frame back by the download time of the entire readahead.
   */
  private async handleUmpResponse(
    response: Response,
    requestMetadata: SabrRequestMetadata,
    uri: string,
    request: shaka.extern.Request,
    requestType: shaka.net.NetworkingEngine.RequestType,
    progressUpdated: shaka.extern.ProgressUpdated,
    abortController: AbortController,
    minBytes: number,
    inflight: InflightRequest | null,
  ): Promise<shaka.extern.Response> {
    const sabrUmpReader = new SabrUmpProcessor(requestMetadata, this.cacheManager);
    const segments: SabrSegment[] = [];
    // Assigned from the read callbacks; the casts keep TypeScript from
    // narrowing them to their initial values.
    let selection = null as SabrSegmentSelection | null;
    let readDone = false as boolean;
    let interrupted = false as boolean;

    /** Drain the terminal parts the processor produced for the last chunk. */
    const collectSegments = () => {
      let collected = false;
      for (const terminal of sabrUmpReader.takeResults()) {
        const { result, mediaHeader } = terminal;
        if (!result.data?.byteLength || !mediaHeader) continue;
        const segment = { data: result.data, mediaHeader };
        segments.push(segment);
        // The delivered segment is worth keeping too: an ABR switch or a seek
        // back can ask for the same range again, and the server will not
        // resend it.
        this.cacheSegment(requestMetadata, segment);
        collected = true;
      }
      if (collected && !selection) {
        const candidate = selectSabrSegment(requestMetadata, segments);
        if (candidate.data?.byteLength) selection = candidate;
      }
    };

    let loaded = 0;
    let reportedBytes = 0;
    let reportedAt = Date.now();
    const reportProgress = (force: boolean) => {
      const now = Date.now();
      const chunkSize = loaded - reportedBytes;
      if (!force && chunkSize < minBytes && now - reportedAt < 100) return;
      try {
        progressUpdated(now - reportedAt, chunkSize, 0);
      } catch {
        /* progress reporting is best effort */
      }
      reportedBytes = loaded;
      reportedAt = now;
    };

    let resolveAnswered!: () => void;
    const answered = new Promise<void>((resolve) => {
      resolveAnswered = resolve;
    });

    // After Shaka has its segment, its own request timeout no longer covers
    // this read; a stalled stream would leave waiting requests hanging.
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const armStallTimer = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(
        () => abortController.abort(),
        selection ? DRAIN_STALL_TIMEOUT_MS : REQUEST_IDLE_TIMEOUT_MS,
      );
    };

    let answering = false;
    const afterChunk = () => {
      collectSegments();
      if (!selection) {
        reportProgress(false);
      } else {
        if (!answering) {
          answering = true;
          // Last report before Shaka has the response; the bandwidth estimate
          // should see every byte that went into this segment.
          reportProgress(true);
          resolveAnswered();
        }
      }
      armStallTimer();
      if (inflight) this.notifyInflight(inflight);
    };

    const read = async () => {
      armStallTimer();
      try {
        if (!response.body) {
          const buffer = new Uint8Array(await response.arrayBuffer());
          loaded += buffer.byteLength;
          await sabrUmpReader.processChunk(buffer);
          afterChunk();
        } else {
          const reader = response.body.getReader();
          while (!abortController.signal.aborted) {
            let readObj: ReadableStreamReadResult<Uint8Array>;
            try {
              readObj = await reader.read();
            } catch {
              // Aborting the request while reading surfaces as a read error.
              interrupted = true;
              break;
            }

            const { value, done } = readObj;
            if (done) break;
            if (!value?.byteLength) continue;

            loaded += value.byteLength;
            await sabrUmpReader.processChunk(value);
            afterChunk();
          }
          if (!selection) reportProgress(true);
          try {
            reader.releaseLock();
          } catch {
            /* the stream may already be closed or errored */
          }
        }
      } finally {
        clearTimeout(stallTimer);
        sabrUmpReader.dispose();
        readDone = true;
      }
    };

    const reading = read();
    await Promise.race([answered, reading]);

    if (selection && !readDone) {
      this.earlyResponses.add(request);
      this.drainControllers.add(abortController);
      if (inflight) inflight.handedToDrain = true;
      const delivered: SabrSegmentSelection = selection;
      void reading
        .catch((error) => {
          playbackDiagnostics.noteSabrStatus("background-read-failed", {
            url: uri,
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .then(() => this.finishEarlyResponse(uri, request, response, requestType, delivered.data!))
        .finally(() => {
          this.drainControllers.delete(abortController);
          if (inflight) this.finishInflight(inflight);
        });
    } else {
      // Nothing answered the request before the response ended; any read error
      // belongs to this request.
      await reading;
      if (!selection) selection = selectSabrSegment(requestMetadata, segments);
      if (!selection.data?.byteLength && (interrupted || abortController.signal.aborted)) {
        throw new SabrInterrupted();
      }
    }

    if (selection.data?.byteLength) {
      if (!requestMetadata.isInit) this.mediaDelivered = true;
      playbackDiagnostics.noteSabrStatus("segment", {
        ...this.describeSabrStatus(uri, requestMetadata),
        bytes: selection.data.byteLength,
        segment: selection.mediaHeader
          ? {
              number: selection.mediaHeader.segmentNum ?? null,
              start: selection.mediaHeader.segmentByteRangeStart ?? null,
              length: selection.mediaHeader.segmentLengthBytes ?? null,
              init: !!selection.mediaHeader.isInitializationSegment,
            }
          : null,
      });
      return this.createShakaResponse({
        uri,
        request,
        requestType,
        response,
        arrayBuffer: selection.data,
      });
    }

    // Nothing in the response answers the request. Which policy part came with
    // it decides how to react; see `sabrProtection.ts` for the rules.
    const streamInfo = requestMetadata.streamInfo;
    const outcome = classifySabrEmptyResponse({
      serverError: !!requestMetadata.error,
      isSabr: !!requestMetadata.isSABR,
      protectionStatus: streamInfo?.streamProtectionStatus?.status ?? null,
      redirect: !!streamInfo?.redirect,
      contextUpdate: !!streamInfo?.sabrContextUpdate,
      reloadPlaybackContext: !!streamInfo?.reloadPlaybackContext,
      backoffMs: streamInfo?.nextRequestPolicy?.backoffTimeMs ?? null,
    });

    const holdReason = this.startupHoldReason(outcome, requestMetadata);
    if (holdReason) {
      const backoffMs = streamInfo?.nextRequestPolicy?.backoffTimeMs ?? 0;
      if (this.onStartupHold?.({ backoffMs, reason: holdReason })) {
        playbackDiagnostics.noteSabrStatus("startup-hold-retry", {
          ...this.describeSabrStatus(uri, requestMetadata),
          reason: holdReason,
          backoffMs,
        });
        throw new SabrStartupHold(backoffMs);
      }
    }

    switch (outcome.kind) {
      case "server-error":
        playbackDiagnostics.noteSabrStatus(
          "server-error",
          this.describeSabrStatus(uri, requestMetadata),
        );
        if (
          streamInfo?.streamProtectionStatus?.status === ATTESTATION_PENDING ||
          streamInfo?.streamProtectionStatus?.status === ATTESTATION_REJECTED
        ) {
          this.onPoTokenRejected?.();
        }
        throw createRecoverableError("Server streaming error", requestMetadata);

      case "redirect":
      case "context-update":
        // The SABR adapter's own response interceptor follows the redirect or
        // stores the context and re-requests, so this empty response is the
        // hand-off it expects. It reads the policy part off the request
        // metadata the UMP processor just filled in.
        playbackDiagnostics.noteSabrStatus(
          outcome.kind,
          this.describeSabrStatus(uri, requestMetadata),
        );
        return this.createShakaResponse({
          uri,
          request,
          requestType,
          response,
          arrayBuffer: undefined,
        });

      case "reload":
        // Only the owner can fetch a new player response. Rethrown to the
        // request loop, which reloads and rebuilds instead of returning the
        // empty response to Shaka (an empty MP4 index response is Shaka 3004).
        playbackDiagnostics.noteSabrStatus(
          "reload-requested",
          this.describeSabrStatus(uri, requestMetadata),
        );
        throw new SabrReload(streamInfo?.reloadPlaybackContext ?? undefined);

      case "attestation":
        playbackDiagnostics.noteSabrStatus("attestation-required", {
          ...this.describeSabrStatus(uri, requestMetadata),
          status: outcome.status,
          delayMs: outcome.delayMs ?? null,
        });
        throw new SabrAttestation(outcome.status, outcome.delayMs);

      case "backoff":
        throw new SabrBackoff(outcome.delayMs);

      default: {
        this.stats.emptyResponses += 1;
        playbackDiagnostics.noteSabrStatus(
          "empty-response",
          this.describeSabrStatus(uri, requestMetadata),
        );

        const range = requestMetadata.byteRange;
        const requested = range ? ` for byte range ${range.start}-${range.end}` : "";
        throw new SabrEmptyResponse(`SABR server sent no segment${requested}`);
      }
    }
  }

  /**
   * Whether a policy-only answer is a long hold on the very start of playback.
   * A fresh session can often be served immediately instead of waiting it out;
   * attestation, redirects and reloads have their own recovery paths.
   */
  private startupHoldReason(
    outcome: SabrEmptyResponseOutcome,
    requestMetadata: SabrRequestMetadata,
  ): "context-update" | "backoff" | null {
    if (this.mediaDelivered) return null;
    if (outcome.kind !== "context-update" && outcome.kind !== "backoff") return null;
    const streamInfo = requestMetadata.streamInfo;
    const backoffMs = streamInfo?.nextRequestPolicy?.backoffTimeMs ?? 0;
    if (backoffMs < STARTUP_HOLD_MIN_MS) return null;
    if (requestMetadata.error) return null;
    if (streamInfo?.redirect || streamInfo?.reloadPlaybackContext) return null;
    if ((streamInfo?.streamProtectionStatus?.status ?? 1) > 1) return null;
    return outcome.kind;
  }

  /**
   * Keep a segment the player did not ask for. Init segments are stored whole
   * (later init and index requests slice them); media segments are keyed by
   * their byte range so the matching request finds them without the network.
   */
  private cacheSegment(requestMetadata: SabrRequestMetadata, segment: SabrSegment): void {
    const { mediaHeader, data } = segment;
    const format = requestMetadata.format;
    if (!this.cacheManager || !mediaHeader || !data?.byteLength || !format) return;

    // Never store a partial segment: an init/index request hands back a slice
    // of the stream prefix, and caching that slice as the whole prefix would
    // serve truncated bytes to the next request.
    const declared = Number(mediaHeader.segmentLengthBytes ?? 0);
    if (Number.isFinite(declared) && declared > 0 && data.byteLength < declared) return;

    if (mediaHeader.isInitializationSegment) {
      this.cacheManager.setInitSegment(createSegmentCacheKey(mediaHeader, format), data);
    } else {
      this.cacheManager.setSegment(createSegmentCacheKey(mediaHeader, format), data);
    }
    this.stats.segmentsStored += 1;
  }

  /** Counters for the playback report. */
  public getStats(): ShakaPlayerAdapterStats {
    let cacheBytes = 0;
    const entries = this.cacheManager?.getCacheEntries();
    if (entries) {
      for (const cache of [entries.initSegmentCache, entries.segmentCache]) {
        for (const entry of cache.values()) cacheBytes += entry.size;
      }
    }
    return { ...this.stats, cacheBytes };
  }

  /** Compact SABR/UMP status for the playback report's event ring. */
  private describeSabrStatus(
    uri: string,
    requestMetadata: SabrRequestMetadata,
  ): Record<string, unknown> {
    const streamInfo = requestMetadata.streamInfo;
    return {
      url: uri,
      isInit: !!requestMetadata.isInit,
      range: requestMetadata.byteRange ?? null,
      streamProtectionStatus: streamInfo?.streamProtectionStatus?.status ?? null,
      sabrContextUpdate: !!streamInfo?.sabrContextUpdate,
      reloadPlaybackContext: !!streamInfo?.reloadPlaybackContext,
      redirect: !!streamInfo?.redirect,
      backoffMs: streamInfo?.nextRequestPolicy?.backoffTimeMs ?? null,
      serverError: !!requestMetadata.error,
    };
  }

  /**
   * Rebuild a request through the SABR adapter's interceptor.
   *
   * A SABR request body embeds the PO token, the playback cookie and the SABR
   * contexts. Once the server asks for attestation, resending that body only
   * repeats the stale token, so the request is built again from the snapshot
   * taken before the first rewrite — which mints a new token (the owner marks
   * the old one rejected first) and sends current playback state.
   */
  private async rebuildRequest(
    request: shaka.extern.Request,
    abortController: AbortController,
  ): Promise<{ uri: string; init: RequestInit } | null> {
    const snapshot = this.requestSnapshots.get(request);
    const interceptor = this.requestInterceptor;
    if (!snapshot || !interceptor) return null;

    try {
      const rebuilt = await interceptor({
        ...snapshot,
        headers: { ...snapshot.headers },
        segment: { ...snapshot.segment },
      });
      if (!rebuilt?.url) return null;

      const uri = this.urlRewriter ? this.urlRewriter(rebuilt.url) : rebuilt.url;
      const headers = new Headers();
      for (const [name, value] of Object.entries(rebuilt.headers ?? snapshot.headers)) {
        headers.append(name, String(value));
      }
      if (!headers.has("content-type")) headers.set("content-type", "application/x-protobuf");
      if (!headers.has("accept")) headers.set("accept", "application/vnd.yt-ump");
      const body = (rebuilt.body as BodyInit | undefined) ?? undefined;

      return {
        uri,
        init: {
          body,
          headers,
          method: rebuilt.method ?? snapshot.method,
          signal: abortController.signal,
          ...(body ? { duplex: "half" } : {}),
        } as RequestInit,
      };
    } catch (error) {
      playbackDiagnostics.noteSabrStatus("request-rebuild-failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async request(
    uri: string,
    request: shaka.extern.Request,
    requestType: shaka.net.NetworkingEngine.RequestType,
    init: RequestInit,
    abortController: AbortController,
    abortStatus: { canceled: boolean; timedOut: boolean },
    progressUpdated: shaka.extern.ProgressUpdated,
    headersReceived: shaka.extern.HeadersReceived,
    minBytes: number,
  ): Promise<shaka.extern.Response> {
    let currentUri = uri;
    let currentInit = init;
    let requestMetadata: SabrRequestMetadata | undefined;
    let attestationAttempts = 0;
    let reloadAttempts = 0;
    let interruptedAttempts = 0;
    let inflight: InflightRequest | null = null;

    try {
      requestMetadata = this.requestMetadataManager?.getRequestMetadata(currentUri);

      // Every request the SABR interceptor rewrote has metadata under its `rn`.
      // If it is gone, the UMP body would reach Shaka raw and fail as an MP4
      // index (3004), so build the request again under a new request number.
      if (!requestMetadata && this.requestSnapshots.has(request)) {
        playbackDiagnostics.noteSabrStatus("missing-request-metadata", { url: currentUri });
        const rebuilt = await this.rebuildRequest(request, abortController);
        if (rebuilt) {
          currentUri = rebuilt.uri;
          currentInit = rebuilt.init;
          requestMetadata = this.requestMetadataManager?.getRequestMetadata(currentUri);
        }
        if (!requestMetadata) {
          throw new SabrMissingMetadata();
        }
      }

      // Check the cache first.
      if (requestMetadata) {
        const cachedResponse = await this.handleCachedRequest(
          requestMetadata,
          currentUri,
          request,
          progressUpdated,
          headersReceived,
          requestType,
        );
        if (cachedResponse) {
          return cachedResponse;
        }
      }

      // At startup Shaka asks for a format's init and index ranges in
      // parallel, and each request used to download the same readahead.
      if (requestMetadata?.isSABR && requestMetadata.format) {
        const metadata = requestMetadata;
        const claim = await this.claimFormat(
          getUniqueFormatId(requestMetadata.format),
          () => this.lookupCachedSegment(metadata),
          abortController.signal,
        );
        inflight = claim.entry;

        if (claim.cached) {
          return this.respondFromCache(
            claim.cached,
            metadata,
            currentUri,
            request,
            progressUpdated,
            headersReceived,
            requestType,
          );
        }

        let stale = claim.waited;
        if (this.backoffUntil > Date.now() && this.bufferedAheadSeconds() < STARVING_BELOW_S) {
          this.stats.backoffsSkipped += 1;
        } else if (this.backoffUntil > Date.now()) {
          this.stats.backoffWaits += 1;
          await this.waitForBackoff(abortController.signal);
          // Another format's response may have carried this segment meanwhile.
          const cached = this.lookupCachedSegment(metadata);
          if (cached) {
            return this.respondFromCache(
              cached,
              metadata,
              currentUri,
              request,
              progressUpdated,
              headersReceived,
              requestType,
            );
          }
          stale = true;
        }

        // A response this request waited for, or the backoff, moved the
        // playback state on (buffered ranges, playback cookie); a body built
        // before it would ask for segments the server considers delivered.
        if (stale && this.requestSnapshots.has(request)) {
          const rebuilt = await this.rebuildRequest(request, abortController);
          const rebuiltMetadata =
            rebuilt && this.requestMetadataManager?.getRequestMetadata(rebuilt.uri);
          if (rebuilt && rebuiltMetadata) {
            currentUri = rebuilt.uri;
            currentInit = rebuilt.init;
            requestMetadata = rebuiltMetadata;
          }
        }
      }

      // We only make one InnerTube request through the player, and it needs to be proxied properly.
      const fetchFn =
        currentUri.includes("get_drm_license") && checkExtension()
          ? getInjectedProxyFunction()
          : fetch;

      // A SABR server that is not ready to serve media yet answers with policy
      // only and a backoff delay. Resend the same request after that delay
      // instead of failing the segment. An attestation ask is different: the
      // request itself has to be rebuilt, so a retry there replaces the body.
      for (let attempt = 0; ; attempt += 1) {
        // Each attempt gets its own controller: giving up on a dead connection
        // must not cancel the request Shaka is waiting for.
        const attemptController = new AbortController();
        const abortAttempt = () => attemptController.abort();
        if (abortController.signal.aborted) abortAttempt();
        else abortController.signal.addEventListener("abort", abortAttempt, { once: true });
        const headersTimer = requestMetadata
          ? setTimeout(abortAttempt, REQUEST_IDLE_TIMEOUT_MS)
          : undefined;
        try {
          playbackDiagnostics.noteSegmentRequest(currentUri, requestTypeName(requestType), attempt);
          const response = await fetchFn(currentUri, {
            ...currentInit,
            signal: attemptController.signal,
          });
          clearTimeout(headersTimer);
          playbackDiagnostics.noteSegmentResponse(currentUri, response.status);
          headersReceived(headersToGenericObject(response.headers));

          if (requestMetadata && currentInit.method !== "HEAD") {
            if (response.headers.get("content-type") === "application/vnd.yt-ump") {
              return await this.handleUmpResponse(
                response,
                requestMetadata,
                currentUri,
                request,
                requestType,
                progressUpdated,
                attemptController,
                minBytes,
                inflight,
              );
            }

            // A segment request answered with anything but UMP carries no
            // usable media. Handing the bytes to Shaka would surface as a
            // parser error far away from the cause (an empty index response is
            // reported as MP4_SIDX_WRONG_BOX_TYPE), so fail this attempt with
            // the content type in the report and let the request retry.
            const contentType = response.headers.get("content-type") ?? "none";
            playbackDiagnostics.noteSabrStatus("unexpected-content-type", {
              ...this.describeSabrStatus(currentUri, requestMetadata),
              contentType,
              status: response.status,
            });
            throw createRecoverableError(
              `SABR segment answered with ${contentType} instead of UMP`,
              requestMetadata,
            );
          }

          // A UMP body is never media Shaka can parse on its own.
          if (response.headers.get("content-type") === "application/vnd.yt-ump") {
            playbackDiagnostics.noteSabrStatus("ump-without-metadata", { url: currentUri });
            throw new SabrMissingMetadata();
          }

          // Handle other requests normally.
          const lastTime = Date.now();

          const arrayBuffer = await response.arrayBuffer();
          const currentTime = Date.now();

          progressUpdated(currentTime - lastTime, arrayBuffer.byteLength, 0);

          return this.createShakaResponse({
            uri: currentUri,
            request,
            requestType,
            response,
            arrayBuffer,
          });
        } catch (error) {
          clearTimeout(headersTimer);
          const connectionDied =
            error instanceof SabrInterrupted || attemptController.signal.aborted;
          if (
            connectionDied &&
            !abortController.signal.aborted &&
            interruptedAttempts < MAX_INTERRUPTED_ATTEMPTS &&
            this.requestSnapshots.has(request)
          ) {
            interruptedAttempts += 1;
            playbackDiagnostics.noteSabrStatus("interrupted-retry", {
              url: currentUri,
              attempt: interruptedAttempts,
            });
            const rebuilt = await this.rebuildRequest(request, abortController);
            if (rebuilt) {
              currentUri = rebuilt.uri;
              currentInit = rebuilt.init;
              requestMetadata = this.requestMetadataManager?.getRequestMetadata(currentUri);
              continue;
            }
          }
          if (error instanceof SabrBackoff && attempt < MAX_BACKOFF_ATTEMPTS - 1) {
            this.stats.backoffRetries += 1;
            playbackDiagnostics.noteBackoff(error.delayMs, attempt + 1);
            console.log(
              "[ShakaPlayerAdapter] Server asked for a",
              error.delayMs,
              "ms backoff; retrying",
              currentUri.slice(0, 100),
            );
            await new Promise((resolve) => setTimeout(resolve, error.delayMs));
            continue;
          }
          if (error instanceof SabrBackoff) {
            playbackDiagnostics.noteBackoffFailure(
              `SABR server asked for a ${error.delayMs}ms backoff after ${MAX_BACKOFF_ATTEMPTS} attempts`,
              MAX_BACKOFF_ATTEMPTS,
            );
          }
          if (
            error instanceof SabrAttestation &&
            attestationAttempts < MAX_ATTESTATION_ATTEMPTS &&
            this.onPoTokenRejected &&
            this.requestSnapshots.has(request)
          ) {
            // The token has to be renewed by the owner, and the body embedded
            // the old one: rebuild the request instead of resending it.
            attestationAttempts += 1;
            this.stats.attestationRetries += 1;
            playbackDiagnostics.noteSabrStatus("attestation-retry", {
              status: error.status,
              attempt: attestationAttempts,
              delayMs: error.delayMs ?? null,
            });
            this.onPoTokenRejected();
            if (error.delayMs) await new Promise((resolve) => setTimeout(resolve, error.delayMs));

            const rebuilt = await this.rebuildRequest(request, abortController);
            if (rebuilt) {
              currentUri = rebuilt.uri;
              currentInit = rebuilt.init;
              requestMetadata = this.requestMetadataManager?.getRequestMetadata(currentUri);
              continue;
            }
          }
          if (
            error instanceof SabrReload &&
            reloadAttempts < MAX_RELOAD_ATTEMPTS &&
            this.onPlaybackReload &&
            this.requestSnapshots.has(request)
          ) {
            // The server will not serve media until the request is built
            // against a new player response, and Shaka's own retry resends the
            // old body: reload here, then rebuild the request from the
            // snapshot so the new streaming URL and ustreamer config are used.
            reloadAttempts += 1;
            this.stats.playbackReloads += 1;
            playbackDiagnostics.noteSabrStatus("reload-retry", {
              attempt: reloadAttempts,
            });
            try {
              await this.onPlaybackReload(error.context);
            } catch (reloadError) {
              playbackDiagnostics.noteSabrStatus("reload-failed", {
                error: reloadError instanceof Error ? reloadError.message : String(reloadError),
              });
              throw error;
            }

            const rebuilt = await this.rebuildRequest(request, abortController);
            if (rebuilt) {
              currentUri = rebuilt.uri;
              currentInit = rebuilt.init;
              requestMetadata = this.requestMetadataManager?.getRequestMetadata(currentUri);
              continue;
            }
          }
          throw error;
        }
      }
    } catch (error) {
      playbackDiagnostics.noteRecoverable(error);
      if (error instanceof SabrStartupHold) {
        throw new shaka.util.Error(
          shaka.util.Error.Severity.CRITICAL,
          shaka.util.Error.Category.NETWORK,
          shaka.util.Error.Code.HTTP_ERROR,
          currentUri,
          error,
          requestType,
        );
      }
      if (abortStatus.canceled) {
        throw new shaka.util.Error(
          shaka.util.Error.Severity.RECOVERABLE,
          shaka.util.Error.Category.NETWORK,
          shaka.util.Error.Code.OPERATION_ABORTED,
          currentUri,
          requestType,
        );
      } else if (abortStatus.timedOut) {
        throw new shaka.util.Error(
          shaka.util.Error.Severity.RECOVERABLE,
          shaka.util.Error.Category.NETWORK,
          shaka.util.Error.Code.TIMEOUT,
          currentUri,
          requestType,
        );
      } else if (error instanceof SabrAttestation) {
        // The server keeps asking for attestation even after a fresh token was
        // minted; say so instead of reporting a bare HTTP error.
        throw createRecoverableError(
          `SABR stream protection status ${error.status} after ${attestationAttempts} token refresh${attestationAttempts === 1 ? "" : "es"}`,
          requestMetadata,
        );
      } else if (error instanceof SabrReload) {
        // Say what the server wanted: this used to be handed to Shaka as an
        // empty index response and surfaced as MP4_SIDX_WRONG_BOX_TYPE.
        throw createRecoverableError(
          reloadAttempts > 0
            ? `SABR server asked to reload the playback context after ${reloadAttempts} reload${reloadAttempts === 1 ? "" : "s"}`
            : "SABR server asked to reload the playback context, but the player cannot",
          requestMetadata,
        );
      } else if (error instanceof SabrMissingMetadata) {
        throw createRecoverableError(error.message, requestMetadata);
      } else if (error instanceof SabrEmptyResponse) {
        // Keep the reason visible in the playback report: a transport level
        // "HTTP error" hides that the SABR server simply sent no media.
        throw createRecoverableError(error.reason, requestMetadata);
      }
      throw new shaka.util.Error(
        shaka.util.Error.Severity.RECOVERABLE,
        shaka.util.Error.Category.NETWORK,
        shaka.util.Error.Code.HTTP_ERROR,
        currentUri,
        error,
        requestType,
      );
    } finally {
      if (inflight && !inflight.handedToDrain) this.finishInflight(inflight);
    }
  }

  public checkPlayerStatus(): asserts this is { player: shaka.Player } & this {
    if (!this.player) {
      throw new Error("Player not initialized");
    }
  }

  public getPlayerTime() {
    this.checkPlayerStatus();
    return this.player.getMediaElement()?.currentTime || 0;
  }

  public getPlaybackRate() {
    this.checkPlayerStatus();
    return this.player.getPlaybackRate();
  }

  public getBandwidthEstimate() {
    this.checkPlayerStatus();
    return this.player.getStats().estimatedBandwidth;
  }

  public getActiveTrackFormats(
    activeFormat: SabrFormat,
    sabrFormats: SabrFormat[],
  ): {
    videoFormat?: SabrFormat;
    audioFormat?: SabrFormat;
  } {
    this.checkPlayerStatus();

    const activeVariant = this.player
      .getVariantTracks()
      .find(
        (track) =>
          getUniqueFormatId(activeFormat) ===
          (activeFormat.width ? track.originalVideoId : track.originalAudioId),
      );

    if (!activeVariant) {
      return { videoFormat: undefined, audioFormat: undefined };
    }

    const formatMap = new Map(sabrFormats.map((format) => [getUniqueFormatId(format), format]));
    const videoFormat = activeVariant.originalVideoId
      ? formatMap.get(activeVariant.originalVideoId)
      : undefined;
    const audioFormat = activeVariant.originalAudioId
      ? formatMap.get(activeVariant.originalAudioId)
      : undefined;

    return {
      // The requested format is by definition the active track of its own type.
      // Resolving it through the manifest can pick a lookalike (same itag,
      // different xtags), which the SABR adapter then treats as a *different*
      // track and announces as fully buffered — so the server sends no media
      // for the track we actually asked for.
      videoFormat: activeFormat.width ? activeFormat : videoFormat,
      audioFormat: activeFormat.width ? audioFormat : activeFormat,
    };
  }

  public registerRequestInterceptor(interceptor: RequestFilter): void {
    this.checkPlayerStatus();

    const networkingEngine = this.player.getNetworkingEngine();
    if (!networkingEngine) return;

    this.requestInterceptor = interceptor;
    this.requestFilter = async (type, request, context) => {
      if (
        type !== shaka.net.NetworkingEngine.RequestType.SEGMENT ||
        !isGoogleVideoURL(request.uris[0])
      )
        return;

      // Remember where this request started: an attestation retry has to build
      // it again from the same point, not from the rewritten URL or body.
      this.requestSnapshots.set(request, {
        url: request.uris[0],
        method: request.method,
        headers: { ...request.headers },
        segment: {
          getStartTime: () => context?.segment?.getStartTime() ?? null,
          isInit: () => !context?.segment,
        },
        body: request.body,
      });

      const modifiedRequest = await interceptor({
        headers: request.headers,
        url: request.uris[0],
        method: request.method,
        segment: {
          getStartTime: () => context?.segment?.getStartTime() ?? null,
          isInit: () => !context?.segment,
        },
        body: request.body,
      });

      if (modifiedRequest) {
        request.uris = modifiedRequest.url ? [modifiedRequest.url] : request.uris;
        request.method = modifiedRequest.method || request.method;
        request.headers = modifiedRequest.headers || request.headers;
        request.body = modifiedRequest.body || request.body;
      }

      // Match the headers other SABR clients send; Shaka's sabr:// requests
      // arrive without a content type or UMP accept header.
      if (request.method === "POST") {
        if (!request.headers["content-type"]) {
          request.headers["content-type"] = "application/x-protobuf";
        }
        if (!request.headers["accept"]) {
          request.headers["accept"] = "application/vnd.yt-ump";
        }
      }
    };

    networkingEngine.registerRequestFilter(this.requestFilter);
  }

  public registerResponseInterceptor(interceptor: ResponseFilter): void {
    this.checkPlayerStatus();
    const networkingEngine = this.player.getNetworkingEngine();
    if (!networkingEngine) return;

    this.responseInterceptor = interceptor;
    this.responseFilter = async (type, response, context) => {
      if (
        type !== shaka.net.NetworkingEngine.RequestType.SEGMENT ||
        !isGoogleVideoURL(response.uri)
      )
        return;

      // Still being read; `finishEarlyResponse` hands it over once complete.
      if (this.earlyResponses.has(response.originalRequest)) {
        this.earlyResponses.delete(response.originalRequest);
        return;
      }

      // Rebuilding a queued request assigns a new rn. The original Shaka
      // request still points at the old metadata, without the context update.
      const uri = response.originalUri;
      const metadata = this.requestMetadataManager?.getRequestMetadata(uri);
      this.takeServerBackoff(uri);
      const modifiedResponse = await interceptor({
        url: uri,
        method: response.originalRequest.method,
        headers: response.headers,
        data: response.data,
        makeRequest: this.followupRequester(type, context),
      });

      if (modifiedResponse) {
        response.data = modifiedResponse.data ?? response.data;
        Object.assign(response.headers, modifiedResponse.headers);
      }

      if (metadata?.isSABR && response.originalRequest.method !== "HEAD") {
        const range = metadata.isInit && metadata.byteRange;
        const expected = range ? range.end - range.start + 1 : 1;
        if (response.data.byteLength < expected) {
          throw createRecoverableError("Incomplete SABR segment after follow-up", metadata);
        }
      }
    };

    networkingEngine.registerResponseFilter(this.responseFilter);
  }

  public createShakaResponse(args: ShakaResponseArgs): shaka.extern.Response {
    return makeResponse(
      headersToGenericObject(args.response.headers),
      (args.arrayBuffer as any) || new ArrayBuffer(0),
      args.response.status,
      args.uri,
      args.response.url,
      args.request,
      args.requestType,
    );
  }

  public dispose(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = undefined;
    }
    for (const controller of this.drainControllers) controller.abort();
    this.drainControllers.clear();
    for (const entry of this.inflight) this.finishInflight(entry);

    if (this.player) {
      const networkingEngine = this.player.getNetworkingEngine();

      if (networkingEngine && this.requestFilter && this.responseFilter) {
        networkingEngine.unregisterRequestFilter(this.requestFilter);
        networkingEngine.unregisterResponseFilter(this.responseFilter);
      }

      shaka.net.NetworkingEngine.unregisterScheme("http");
      shaka.net.NetworkingEngine.unregisterScheme("https");

      this.player = null;
    }
  }
}
