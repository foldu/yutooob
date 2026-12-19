import { onBeforeUnmount, ref, shallowRef, watch, type Ref } from "vue";
import shaka from "shaka-player/dist/shaka-player.compiled";
import { buildSabrFormat } from "googlevideo/utils";
import { SabrStreamingAdapter } from "googlevideo/sabr-streaming-adapter";
import { ShakaPlayerAdapter } from "@/streaming/ShakaPlayerAdapter";
import { getInnertube } from "@/composables/useInnertube";
import { getContentPoToken, rejectContentPoToken } from "@/streaming/poToken";
import { playbackDiagnostics } from "@/diagnostics/playbackDiagnostics";
import type { ReloadPlaybackContext } from "googlevideo/protos";
import type {
  PlaybackBufferedRange,
  PlaybackFormat,
  PlaybackSabrState,
  PlaybackSnapshot,
} from "@/diagnostics/playbackReport";
import { proxySegmentUrl } from "@/streaming/proxyUrl";
import {
  canPlayNativeType,
  chooseProgressiveFormats,
  hasMediaSource,
  progressiveFormatMimeType,
} from "@/streaming/mediaSupport";
import { Constants } from "youtubei.js/web";
import { useStoredVolume } from "@/composables/usePlayerStorage";
import { playbackUnavailableMessage } from "@/lib/playbackAvailability";

export type PlayerState = "idle" | "loading" | "playing" | "paused" | "error";

/** One resolution the manifest can play, as the quality menu shows it. */
export interface QualityLevel {
  /** Shaka variant id; selecting it pins that exact rendition. */
  id: number;
  height: number;
  bandwidth: number;
  label: string;
}

/** One subtitle track the manifest offers. */
export interface SubtitleTrack {
  id: number;
  language: string;
  label: string;
}

/**
 * One audio track the manifest offers (YouTube serves dubbed tracks as extra).
 * `id` is the index in Shaka's own list: its audio tracks carry no id, and
 * object identity would not survive a manifest reload.
 */
export interface AudioTrack {
  id: number;
  language: string;
  label: string;
}

/** Defaults applied when a video starts, from the viewer's settings. */
export interface PlaybackDefaults {
  /** "auto", or a height ceiling such as "720p". */
  quality: string;
  /** "off", "auto" (first track) or a language code. */
  subtitles: string;
  /** "original" (the manifest default) or a language code. */
  audio: string;
  playbackRate: number;
  /** Flip the picture horizontally. */
  mirror: boolean;
  /** Loop the current video. */
  loop: boolean;
  /** Start playing as soon as the video is ready. */
  autoplay: boolean;
}

export interface UseYoutubePlayerOptions {
  /**
   * Read once per video load. Returning fresh values each time is what makes
   * a changed settings page take effect on the next video.
   */
  defaults?: () => PlaybackDefaults;
}

export interface LoadVideoOptions {
  /** Where to start, in seconds; null or undefined starts at the beginning. */
  startTime?: Promise<number | null>;
}

/** How long the manifest load waits for the start position. */
const START_TIME_WAIT_MS = 500;

/** The promise's value if it settles in time, otherwise null. */
function settleWithin<T>(promise: Promise<T> | undefined, ms: number): Promise<T | null> {
  if (!promise) return Promise.resolve(null);
  return Promise.race([
    promise.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

/** Extract a human-readable message from a Shaka error. */
function shakaErrorMessage(e: any): string {
  if (e instanceof (shaka as any).util.Error) {
    const severity = e.severity === 2 ? "CRITICAL" : "RECOVERABLE";
    const message = typeof e.message === "string" ? e.message : "";
    // Shaka's own message already names the code ("Shaka Error 3004"); do not
    // repeat it, which read as "Shaka Error 3004 (CRITICAL): Shaka Error 3004".
    return message.toLowerCase().startsWith("shaka error")
      ? `${message} (${severity})`
      : `Shaka Error ${e.code} (${severity}): ${message}`;
  }
  return e?.message || String(e);
}

function summarizeVideoTrack(track: shaka.extern.Track): PlaybackFormat {
  return {
    itag: track.originalVideoId ?? track.videoId ?? undefined,
    codec: track.videoCodec ?? track.codecs ?? undefined,
    mimeType: track.videoMimeType ?? undefined,
    width: track.width ?? undefined,
    height: track.height ?? undefined,
    frameRate: track.frameRate ?? undefined,
    bandwidth: track.videoBandwidth ?? track.bandwidth,
  };
}

function summarizeAudioTrack(track: shaka.extern.Track): PlaybackFormat {
  return {
    itag: track.originalAudioId ?? track.audioId ?? undefined,
    codec: track.audioCodec ?? undefined,
    mimeType: track.audioMimeType ?? undefined,
    channels: track.channelsCount ?? undefined,
    bandwidth: track.audioBandwidth ?? track.bandwidth,
  };
}

export function useYoutubePlayer(
  containerRef: Ref<HTMLElement | null>,
  options: UseYoutubePlayerOptions = {},
) {
  const player = shallowRef<shaka.Player | null>(null);
  /**
   * The media element Shaka drives. Exposed so callers can add playback
   * listeners (SponsorBlock skips, progress reporting) without reaching
   * through the player object.
   */
  const mediaElement = shallowRef<HTMLVideoElement | null>(null);
  const error = ref<string | null>(null);
  const state = ref<PlayerState>("idle");
  /**
   * The video whose manifest is loaded. Null while the next one loads, so
   * callers cannot mistake the previous video's state for the new one's.
   */
  const loadedVideoId = ref<string | null>(null);
  /**
   * The copy-pasteable playback report for the current error. Set on every error
   * the player reports; shown by the watch page's overlay.
   */
  const errorReport = ref<string | null>(null);

  /** One selectable video rendition, as listed by the player's quality menu. */
  const qualityLevels = ref<QualityLevel[]>([]);
  /** True while Shaka's ABR picks the rendition (the default). */
  const autoQuality = ref(true);
  /** The variant Shaka is playing, or null before the first manifest load. */
  const activeQualityId = ref<number | null>(null);
  /** Subtitle tracks the manifest offers. */
  const subtitleTracks = ref<SubtitleTrack[]>([]);
  /** The shown subtitle track; null means subtitles are off. */
  const activeSubtitleId = ref<number | null>(null);
  /** Audio tracks the manifest offers; the first is normally the original. */
  const audioTracks = ref<AudioTrack[]>([]);
  const activeAudioId = ref<number | null>(null);
  const playbackRate = ref(1);

  /** Transport state the custom control bar renders. */
  const paused = ref(true);
  const currentTime = ref(0);
  const duration = ref(0);
  /** End of the furthest buffered range, in seconds. */
  const buffered = ref(0);
  const volume = useStoredVolume();
  const muted = ref(false);

  // A storage event in another tab updates the ref; apply it to the video.
  watch(volume, (value) => {
    const element = mediaElement.value;
    if (element && element.volume !== value) element.volume = value;
  });

  let sabrAdapter: SabrStreamingAdapter | null = null;
  let playerAdapter: ShakaPlayerAdapter | null = null;
  let errorListenerAdded = false;
  /** Kept so it can be re-registered after the SABR adapter re-attaches. */
  let proxyFilter: Parameters<shaka.net.NetworkingEngine["registerRequestFilter"]>[0] | null = null;
  let manifestUrl: string | null = null;
  /** Error listener for the native `<video src>` progressive fallback. */
  let nativeErrorHandler: (() => void) | null = null;

  /** Coalesces the video and audio side's reload asks into one player request. */
  let reloadInFlight: Promise<void> | null = null;

  let currentVideoId: string | null = null;
  let sabrSetup: PlaybackSabrState = {
    streamingUrl: "unknown",
    poToken: "unknown",
    ustreamerConfig: "unknown",
    adapterAttached: false,
  };

  /** Everything the report says about the current playback, best effort. */
  function capturePlaybackSnapshot(): PlaybackSnapshot {
    const adapterStats = playerAdapter?.getStats();
    const snapshot: PlaybackSnapshot = {
      state: state.value,
      videoId: currentVideoId ?? undefined,
      sabr: {
        ...sabrSetup,
        ...(adapterStats
          ? {
              cachedSegments: adapterStats.segmentsFromCache,
              storedSegments: adapterStats.segmentsStored,
              emptyResponses: adapterStats.emptyResponses,
              backoffRetries: adapterStats.backoffRetries,
              attestationRetries: adapterStats.attestationRetries,
              playbackReloads: adapterStats.playbackReloads,
              cachedBytes: adapterStats.cacheBytes,
            }
          : {}),
      },
      backoff: playbackDiagnostics.backoff,
    };

    try {
      const element = player.value?.getMediaElement() as HTMLVideoElement | null | undefined;
      if (element) {
        snapshot.duration = element.duration;
        snapshot.currentTime = element.currentTime;
        snapshot.paused = element.paused;
        snapshot.readyState = element.readyState;
        snapshot.networkState = element.networkState;
        const ranges: PlaybackBufferedRange[] = [];
        for (let index = 0; index < element.buffered.length && index < 6; index += 1) {
          ranges.push({
            start: element.buffered.start(index),
            end: element.buffered.end(index),
          });
        }
        snapshot.buffered = ranges;
      }
    } catch {
      // The media element or its buffered ranges may be unavailable mid-teardown.
    }

    try {
      const shakaPlayer = player.value;
      if (shakaPlayer) {
        const tracks = shakaPlayer.getVariantTracks();
        snapshot.variantCount = tracks.length;
        const active = tracks.find((track) => track.active) ?? tracks[0];
        if (active) {
          snapshot.video = summarizeVideoTrack(active);
          snapshot.audio = summarizeAudioTrack(active);
        }
        snapshot.bandwidthEstimate = shakaPlayer.getStats().estimatedBandwidth;
      }
    } catch {
      // No manifest loaded yet: the report simply has no track information.
    }

    return snapshot;
  }

  /**
   * Single error path: log the report, expose it on the window and show the
   * overlay. Both Shaka surfaces and the load promise funnel through here.
   */
  function handlePlaybackError(thrown: unknown, source: string): void {
    // Set the error state first so the report's snapshot describes the state
    // the user saw (state: error), not the one before the failure.
    error.value = shakaErrorMessage(thrown);
    state.value = "error";
    playbackDiagnostics.pushEvent("error", source);
    const capture = playbackDiagnostics.capture(thrown, capturePlaybackSnapshot(), source);
    errorReport.value = capture.text;
  }

  /** Variants the manifest offers, one entry per resolution, tallest first. */
  function collectQualityLevels(): QualityLevel[] {
    const byHeight = new Map<number, QualityLevel>();

    for (const track of player.value?.getVariantTracks() ?? []) {
      const height = track.height ?? 0;
      if (height <= 0) continue;

      const level: QualityLevel = {
        id: track.id,
        height,
        bandwidth: track.bandwidth ?? 0,
        label: `${height}p`,
      };
      const existing = byHeight.get(height);
      // Shaka lists one variant per video+audio pair; a resolution appears
      // once, with the highest bitrate the manifest has for it.
      if (!existing || level.bandwidth > existing.bandwidth) byHeight.set(height, level);
    }

    return [...byHeight.values()].sort((a, b) => b.height - a.height);
  }

  /** Mirror the player's current tracks into the reactive menu state. */
  function syncTrackState(): void {
    const shakaPlayer = player.value;
    if (!shakaPlayer) return;

    try {
      qualityLevels.value = collectQualityLevels();
      autoQuality.value = shakaPlayer.getConfiguration().abr.enabled;
      activeQualityId.value =
        shakaPlayer.getVariantTracks().find((track) => track.active)?.id ?? null;

      const tracks = shakaPlayer.getTextTracks();
      subtitleTracks.value = tracks.map((track) => ({
        id: track.id,
        language: track.language ?? "",
        label: track.label || track.language || "Subtitles",
      }));
      activeSubtitleId.value = tracks.find((track) => track.active)?.id ?? null;

      const audio = shakaPlayer.getAudioTracks();
      // Shaka lists one entry per codec for the same language; the menu should
      // offer each language/feature once, keeping the first track's index.
      const seenAudio = new Set<string>();
      const audioEntries: AudioTrack[] = [];
      audio.forEach((track, index) => {
        const language = track.language ?? "";
        const label = track.label || language || "Audio";
        const key = `${language}:${label}`;
        if (seenAudio.has(key)) return;
        seenAudio.add(key);
        audioEntries.push({ id: index, language, label });
      });
      audioTracks.value = audioEntries;

      const activeAudio = audio.find((track) => track.active);
      const activeAudioKey = activeAudio
        ? `${activeAudio.language ?? ""}:${activeAudio.label || activeAudio.language || "Audio"}`
        : null;
      activeAudioId.value =
        audioEntries.find((track) => `${track.language}:${track.label}` === activeAudioKey)?.id ??
        null;

      playbackRate.value = shakaPlayer.getMediaElement()?.playbackRate ?? playbackRate.value;
    } catch {
      // Tracks are unavailable mid-teardown; keep the last known values.
    }
  }

  /** Pin a rendition, or hand the choice back to Shaka's ABR. */
  function selectQuality(auto: boolean, id?: number): void {
    const shakaPlayer = player.value;
    if (!shakaPlayer) return;

    if (auto) {
      shakaPlayer.configure({ abr: { enabled: true } });
      autoQuality.value = true;
      return;
    }

    const track = shakaPlayer.getVariantTracks().find((candidate) => candidate.id === id);
    if (!track) return;

    // Shaka will not honour a manual selection while ABR is enabled: it would
    // switch back at the next adaptation.
    shakaPlayer.configure({ abr: { enabled: false } });
    // Keep the buffered ranges: a full clear makes Shaka re-initialise the
    // stream, which SABR does not take kindly to. The new renditions are
    // fetched at the next segment boundary instead, like an ABR switch.
    shakaPlayer.selectVariantTrack(track, false);
    autoQuality.value = false;
    activeQualityId.value = track.id;
  }

  /** Turn subtitles off, or show one of the manifest's tracks. */
  function selectSubtitle(id: number | null): void {
    const shakaPlayer = player.value;
    if (!shakaPlayer) return;

    if (id === null) {
      shakaPlayer.setTextTrackVisibility(false);
      activeSubtitleId.value = null;
      return;
    }

    const track = shakaPlayer.getTextTracks().find((candidate) => candidate.id === id);
    if (!track) return;

    shakaPlayer.selectTextTrack(track);
    shakaPlayer.setTextTrackVisibility(true);
    activeSubtitleId.value = id;
  }

  /** Switch audio track, e.g. to a dub the video offers. */
  function selectAudio(id: number): void {
    const shakaPlayer = player.value;
    if (!shakaPlayer) return;

    const track = shakaPlayer.getAudioTracks()[id];
    if (!track) return;

    shakaPlayer.selectAudioTrack(track);
    activeAudioId.value = id;
  }

  /** Height ceiling for a quality preference; infinite for "auto". */
  function heightCeiling(quality: string): number {
    const match = /^(\d+)p$/.exec(quality);
    return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
  }

  /** Does a manifest language tag satisfy a preference tag (`en` ≈ `en-US`)? */
  function languageMatches(trackLanguage: string | null | undefined, wanted: string): boolean {
    if (!trackLanguage) return false;
    const track = trackLanguage.toLowerCase();
    const preference = wanted.toLowerCase();
    return (
      track === preference ||
      track.startsWith(`${preference}-`) ||
      preference.startsWith(`${track}-`)
    );
  }

  /** Apply the element-level playback defaults (shared by Shaka and native). */
  function applyElementDefaults(element: HTMLMediaElement, defaults: PlaybackDefaults): void {
    element.playbackRate = defaults.playbackRate;
    element.loop = defaults.loop;
    element.style.transform = defaults.mirror ? "scaleX(-1)" : "";
    // A viewer who turned autoplay off gets the first frame, not sound.
    if (defaults.autoplay) {
      void element.play().catch(() => {
        // Autoplay policy may still refuse; the bar is how they start it.
      });
    } else {
      element.pause();
    }
  }

  /**
   * Apply the viewer's defaults to a freshly loaded video.
   *
   * Quality is a ceiling rather than a pin: ABR keeps adapting below it, which
   * survives track switches far better than pinning a rendition. The in-player
   * menu can still pin one for the current video.
   */
  function applyDefaults(): void {
    const shakaPlayer = player.value;
    if (!shakaPlayer) return;

    const defaults = options.defaults?.();
    if (!defaults) {
      syncTrackState();
      return;
    }

    try {
      shakaPlayer.configure({
        abr: { enabled: true, restrictions: { maxHeight: heightCeiling(defaults.quality) } },
      });
      autoQuality.value = true;

      const subtitleTracksAvailable = shakaPlayer.getTextTracks();
      const wantedSubtitle =
        defaults.subtitles === "auto"
          ? subtitleTracksAvailable[0]
          : subtitleTracksAvailable.find((track) =>
              languageMatches(track.language, defaults.subtitles),
            );

      if (defaults.subtitles !== "off" && wantedSubtitle) {
        shakaPlayer.selectTextTrack(wantedSubtitle);
        shakaPlayer.setTextTrackVisibility(true);
      } else {
        shakaPlayer.setTextTrackVisibility(false);
      }

      // "original" is what Shaka already selected from the manifest, so only a
      // language preference needs an explicit switch, and only when offered.
      if (defaults.audio !== "original") {
        const wantedAudio = shakaPlayer
          .getAudioTracks()
          .find((track) => languageMatches(track.language, defaults.audio));
        if (wantedAudio) shakaPlayer.selectAudioTrack(wantedAudio);
      }

      const element = shakaPlayer.getMediaElement();
      if (element) applyElementDefaults(element, defaults);
    } catch (error) {
      // A default that does not fit this video must not stop it from playing.
      console.warn("[Player] Could not apply playback defaults:", error);
    }

    syncTrackState();
  }

  function togglePlay(): void {
    const element = mediaElement.value;
    if (!element) return;
    if (element.paused) {
      void element.play().catch(() => {
        // A rejected play (policy, teardown) leaves the bar showing pause; the
        // user can try again, which is better than a fatal error overlay.
      });
    } else {
      element.pause();
    }
  }

  /** Stop the current video without touching its saved position. */
  function stop(): void {
    mediaElement.value?.pause();
  }

  /** Seek to an absolute time, clamped to the video. */
  function seekTo(seconds: number): void {
    const element = mediaElement.value;
    if (!element) return;
    const limit = Number.isFinite(element.duration) ? element.duration : seconds;
    element.currentTime = Math.min(Math.max(0, seconds), limit);
    currentTime.value = element.currentTime;
  }

  function seekBy(delta: number): void {
    const element = mediaElement.value;
    if (element) seekTo(element.currentTime + delta);
  }

  function setVolume(value: number): void {
    const element = mediaElement.value;
    if (!element) return;
    element.volume = Math.min(1, Math.max(0, value));
    volume.value = element.volume;
    if (element.volume > 0) element.muted = false;
  }

  function setMuted(value: boolean): void {
    const element = mediaElement.value;
    if (!element) return;
    element.muted = value;
    muted.value = value;
  }

  /** Apply settings that take effect immediately (not only on the next video). */
  function setPlaybackOptions(options: { mirror: boolean; loop: boolean }): void {
    const element = mediaElement.value;
    if (!element) return;
    element.loop = options.loop;
    element.style.transform = options.mirror ? "scaleX(-1)" : "";
  }

  /**
   * Fetch a new player response and point the SABR adapter at it.
   *
   * The streaming server answers a request with `RELOAD_PLAYER_RESPONSE` when
   * it wants the client to start over with a new streaming URL and ustreamer
   * config (typically together with a fresh PO token). Only this side knows how
   * to talk to YouTube.js, so the adapter hands the reload here and then
   * rebuilds the segment request against whatever this updated.
   */
  async function reloadPlaybackContext(
    videoId: string,
    context?: ReloadPlaybackContext,
  ): Promise<void> {
    const adapter = sabrAdapter;
    if (!adapter) throw new Error("SABR adapter is not attached");

    const innertube = await getInnertube();
    const session = innertube.session;
    // A reload often means the stream wants re-attestation; a token minted
    // during playback is reused, and minting here is what makes the reloaded
    // session attested when the initial mint had failed.
    const poToken = await getContentPoToken(videoId).catch(() => null);

    // Mirror YouTube.js's own player request (`Innertube.getInfo`) and add the
    // server's `reloadPlaybackContext` to it.
    const reloaded = await innertube.actions.execute("/player", {
      videoId,
      racyCheckOk: true,
      contentCheckOk: true,
      playbackContext: {
        contentPlaybackContext: {
          vis: 0,
          splay: false,
          lactMilliseconds: "-1",
          signatureTimestamp: session.player?.signature_timestamp,
        },
        ...(context ? { reloadPlaybackContext: context } : {}),
      },
      ...(poToken ? { serviceIntegrityDimensions: { poToken } } : {}),
    });

    const data = reloaded.data;
    const rawStreamingUrl = data.streamingData?.serverAbrStreamingUrl;
    if (!rawStreamingUrl) {
      const status = data.playabilityStatus?.status ?? `HTTP ${reloaded.status_code}`;
      const reason = data.playabilityStatus?.reason;
      throw new Error(
        `Player reload returned no SABR streaming URL (${status}${reason ? `: ${reason}` : ""})`,
      );
    }

    // The SABR URL carries the obfuscated `n` parameter, exactly like the one
    // from the first player response.
    const streamingUrl =
      typeof session.player?.decipher === "function"
        ? await session.player.decipher(rawStreamingUrl)
        : rawStreamingUrl;
    adapter.setStreamingURL(streamingUrl);

    const ustreamerConfig =
      data.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig
        ?.videoPlaybackUstreamerConfig;
    if (ustreamerConfig) adapter.setUstreamerConfig(ustreamerConfig);

    sabrSetup.streamingUrl = "set";
    sabrSetup.poToken = poToken ? "present" : sabrSetup.poToken;
    playbackDiagnostics.pushEvent("sabr", "playback context reloaded");
  }

  /**
   * Reload once even when both tracks notice the ask: the video and audio
   * segment requests routinely fail together, and one player request answers
   * both.
   */
  function reloadStreamingData(videoId: string, context?: ReloadPlaybackContext): Promise<void> {
    if (!reloadInFlight) {
      reloadInFlight = reloadPlaybackContext(videoId, context).finally(() => {
        reloadInFlight = null;
      });
    }
    return reloadInFlight;
  }

  /** Change the playback speed for this video. */
  function setPlaybackRate(rate: number): void {
    const element = mediaElement.value;
    if (!element) return;
    element.playbackRate = rate;
    playbackRate.value = rate;
  }

  function clearNativeErrorHandler(): void {
    if (nativeErrorHandler && mediaElement.value) {
      mediaElement.value.removeEventListener("error", nativeErrorHandler);
    }
    nativeErrorHandler = null;
  }

  /** Create the `<video>` once and keep the listeners that drive the UI state. */
  function ensureMediaElement(): HTMLVideoElement {
    if (mediaElement.value?.isConnected) return mediaElement.value;
    clearNativeErrorHandler();
    mediaElement.value = null;

    const container = containerRef.value;
    if (!container) throw new Error("Player container not found");

    // Shaka v4 attach() requires an HTMLMediaElement, not a bare div.
    const videoEl = document.createElement("video");
    videoEl.autoplay = true;
    // Browsers block unmuted autoplay without a user gesture, so give the
    // user controls rather than silently sitting on a paused frame.
    videoEl.controls = true;
    videoEl.playsInline = true;
    videoEl.style.width = "100%";
    videoEl.style.height = "100%";
    container.appendChild(videoEl);
    mediaElement.value = videoEl;

    // The player draws its own control bar (see PlayerControls.vue), so the
    // native one would only duplicate it.
    videoEl.controls = false;
    videoEl.volume = volume.value;

    const syncProgress = () => {
      currentTime.value = videoEl.currentTime;
      if (Number.isFinite(videoEl.duration)) duration.value = videoEl.duration;

      let bufferedEnd = 0;
      for (let index = 0; index < videoEl.buffered.length; index += 1) {
        bufferedEnd = Math.max(bufferedEnd, videoEl.buffered.end(index));
      }
      buffered.value = bufferedEnd;
    };

    videoEl.addEventListener("timeupdate", syncProgress);
    videoEl.addEventListener("progress", syncProgress);
    videoEl.addEventListener("loadedmetadata", syncProgress);
    videoEl.addEventListener("durationchange", syncProgress);
    videoEl.addEventListener("play", () => {
      paused.value = false;
      state.value = "playing";
    });
    videoEl.addEventListener("pause", () => {
      paused.value = true;
      if (state.value !== "error") state.value = "paused";
    });
    videoEl.addEventListener("ratechange", () => {
      playbackRate.value = videoEl.playbackRate;
    });
    videoEl.addEventListener("volumechange", () => {
      volume.value = videoEl.volume;
      muted.value = videoEl.muted;
    });

    return videoEl;
  }

  function resetNativeTrackState(): void {
    qualityLevels.value = [];
    autoQuality.value = true;
    activeQualityId.value = null;
    subtitleTracks.value = [];
    activeSubtitleId.value = null;
    audioTracks.value = [];
    activeAudioId.value = null;
    playbackRate.value = mediaElement.value?.playbackRate ?? playbackRate.value;
  }

  async function releaseShakaPlayer(): Promise<void> {
    if (sabrAdapter) {
      try {
        sabrAdapter.dispose();
      } catch {
        // Already torn down; native playback must still proceed.
      }
      sabrAdapter = null;
    } else if (playerAdapter) {
      try {
        playerAdapter.dispose();
      } catch {
        // Already torn down.
      }
    }
    playerAdapter = null;
    proxyFilter = null;
    errorListenerAdded = false;
    if (player.value) {
      const oldPlayer = player.value;
      player.value = null;
      try {
        await oldPlayer.destroy();
      } catch {
        // The player may already be destroyed by a container swap.
      }
    }
  }

  function progressiveUnavailableMessage(playability: any, hasPoToken: boolean): string {
    const refusal = playbackUnavailableMessage(playability);
    if (refusal) return refusal;
    if (!hasPoToken) {
      return "This browser has no Media Source Extensions and needs a progressive stream, but no PO token was available to load one.";
    }
    return "This browser has no Media Source Extensions and this video offers no progressive stream.";
  }

  /**
   * Find muxed progressive formats for a video.
   *
   * The desktop WEB player response stopped including progressive `formats`
   * for some videos while still offering only adaptive streams. The mobile
   * web client still lists a muxed stream, so ask it before giving up.
   */
  async function resolveProgressiveFormats(
    videoId: string,
    innertube: any,
    info: any,
    poToken: string | null,
  ): Promise<any[]> {
    const formats = chooseProgressiveFormats<any>(info.streaming_data?.formats);
    if (formats.length > 0) return formats;

    try {
      const mobileInfo = await innertube.getBasicInfo(videoId, {
        client: "MWEB",
        ...(poToken ? { po_token: poToken } : {}),
      });
      const mobileFormats = chooseProgressiveFormats<any>(mobileInfo.streaming_data?.formats);
      if (mobileFormats.length > 0) {
        playbackDiagnostics.pushEvent("manifest", "using mobile progressive formats", {
          formats: mobileFormats.length,
        });
        return mobileFormats;
      }
    } catch (error: any) {
      console.warn("[Player] Could not fetch mobile progressive formats:", error?.message || error);
      playbackDiagnostics.pushEvent("manifest", "mobile progressive formats failed", {
        error: error?.message,
      });
    }
    return [];
  }

  /**
   * Play a muxed progressive format directly in the `<video>` element.
   *
   * Used when the browser has no Media Source Extensions (Firefox with MSE
   * disabled, older iOS WebKit): Shaka would otherwise hand the DASH manifest
   * itself to the element, which fails with "No decoders for requested formats:
   * application/dash+xml". Progressive streams lose adaptive quality and
   * separate audio tracks, but they still play.
   */
  async function loadProgressiveVideo(
    videoId: string,
    innertube: any,
    info: any,
    loadOptions: LoadVideoOptions,
    poToken: string | null,
  ): Promise<void> {
    const playability = info.playability_status;
    const formats = await resolveProgressiveFormats(videoId, innertube, info, poToken);
    if (currentVideoId !== videoId) return;
    if (formats.length === 0) {
      throw new Error(progressiveUnavailableMessage(playability, Boolean(poToken)));
    }

    const candidates = formats.filter((format) => {
      const mimeType = progressiveFormatMimeType(format);
      return !mimeType || canPlayNativeType(mimeType);
    });
    if (candidates.length === 0) {
      const mimeTypes = [...new Set(formats.map(progressiveFormatMimeType).filter(Boolean))];
      throw new Error(
        `This browser cannot decode any progressive stream offered by this video${
          mimeTypes.length > 0 ? ` (${mimeTypes.join(", ")})` : ""
        }.`,
      );
    }

    if (player.value || sabrAdapter) await releaseShakaPlayer();
    const element = ensureMediaElement();
    clearNativeErrorHandler();
    element.removeAttribute("src");
    element.load();

    const playerClient = innertube.session?.player;
    const startTime = await settleWithin(loadOptions.startTime, START_TIME_WAIT_MS);
    const failures: string[] = [];

    for (const format of candidates) {
      if (currentVideoId !== videoId) return;
      const mimeType = progressiveFormatMimeType(format);
      let rawUrl = "";
      try {
        rawUrl =
          typeof format.decipher === "function"
            ? await format.decipher(playerClient)
            : format.url || "";
      } catch (error: any) {
        failures.push(error?.message || String(error));
        continue;
      }
      if (!rawUrl) {
        failures.push(`could not resolve URL for itag ${format.itag ?? "unknown"}`);
        continue;
      }
      if (currentVideoId !== videoId) return;

      playbackDiagnostics.pushEvent("manifest", "loading progressive format", {
        itag: format.itag ?? null,
        mimeType: mimeType || null,
        height: format.height ?? null,
      });
      console.log("[Player] Loading progressive video format...");

      element.src = proxySegmentUrl(rawUrl);
      element.load();

      try {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            element.removeEventListener("loadedmetadata", onLoaded);
            element.removeEventListener("error", onError);
          };
          const onLoaded = () => {
            cleanup();
            resolve();
          };
          const onError = () => {
            cleanup();
            const mediaError = element.error;
            reject(
              new Error(
                mediaError?.message ||
                  `video element error (code ${mediaError?.code ?? "unknown"})`,
              ),
            );
          };
          if (element.error) {
            onError();
            return;
          }
          if (element.readyState >= HTMLMediaElement.HAVE_METADATA) {
            cleanup();
            resolve();
            return;
          }
          element.addEventListener("loadedmetadata", onLoaded);
          element.addEventListener("error", onError);
        });
      } catch (error: any) {
        failures.push(error?.message || String(error));
        element.removeAttribute("src");
        element.load();
        continue;
      }
      break;
    }

    if (currentVideoId !== videoId) return;
    if (element.readyState < HTMLMediaElement.HAVE_METADATA) {
      throw new Error(
        `Could not play a progressive stream: ${failures.at(-1) ?? "no candidate loaded"}`,
      );
    }

    if (startTime !== null && Number.isFinite(startTime) && startTime > 0) {
      const limit = Number.isFinite(element.duration) ? element.duration : startTime;
      element.currentTime = Math.min(Math.max(0, startTime), limit);
    }

    const onRuntimeError = () => {
      if (currentVideoId !== videoId) return;
      const mediaError = element.error;
      const reason = mediaError?.message || "the browser could not decode the stream";
      handlePlaybackError(new Error(`Progressive playback failed: ${reason}`), "video.error");
    };
    nativeErrorHandler = onRuntimeError;
    element.addEventListener("error", onRuntimeError);

    resetNativeTrackState();
    loadedVideoId.value = videoId;
    const defaults = options.defaults?.();
    if (defaults) {
      applyElementDefaults(element, defaults);
      state.value = defaults.autoplay ? "playing" : "paused";
    } else {
      state.value = element.paused ? "paused" : "playing";
    }
    playbackDiagnostics.pushEvent("state", state.value);
  }

  async function loadVideo(videoId: string, loadOptions: LoadVideoOptions = {}) {
    // The old video must not keep playing while the next one is fetched and
    // prepared; its media element is reused for the new manifest.
    stop();
    state.value = "loading";
    loadedVideoId.value = null;
    error.value = null;
    errorReport.value = null;
    currentVideoId = videoId;
    reloadInFlight = null;
    clearNativeErrorHandler();
    const mseAvailable = hasMediaSource();
    sabrSetup = {
      streamingUrl: "unknown",
      poToken: "unknown",
      ustreamerConfig: "unknown",
      adapterAttached: false,
    };
    playbackDiagnostics.startVideo(videoId);

    try {
      if (mseAvailable) shaka.polyfill.installAll();

      // 1. Get video info directly from YouTube.js (client-side). The session
      // and the PO token are independent, so start both at once; on a cold
      // session each takes long enough to be worth hiding behind the other.
      console.log("[Player] Initializing Innertube...");
      const innertubePromise = getInnertube();

      // SABR refuses to stream protected videos without a PO token. It has to
      // be present on the player request too: that is what marks the resulting
      // stream as attested, not just the ABR body.
      console.log("[Player] Fetching PO token for", videoId);
      const poTokenPromise = getContentPoToken(videoId)
        .then((token) => {
          sabrSetup.poToken = token ? "present" : "missing";
          playbackDiagnostics.pushEvent("po-token", token ? "acquired" : "missing");
          return token;
        })
        .catch((tokenError) => {
          console.warn("[Player] PO token unavailable:", tokenError);
          sabrSetup.poToken = "missing";
          playbackDiagnostics.pushEvent("po-token", "unavailable", {
            error: tokenError?.message,
          });
          return null;
        });

      const innertube = await innertubePromise;
      const poToken = await poTokenPromise;

      console.log("[Player] Innertube ready, fetching video info for", videoId);
      // Player-only response: `getInfo` also fetches the watch-next page and
      // waits for it, but playback only needs the player response (the watch
      // page metadata and related videos have their own endpoints).
      const info = await innertube.getBasicInfo(
        videoId,
        poToken ? { po_token: poToken } : undefined,
      );
      console.log(
        "[Player] Video info fetched, has SABR:",
        !!info.streaming_data?.server_abr_streaming_url,
      );
      const sd = info.streaming_data;
      const playability = info.playability_status;
      playbackDiagnostics.pushEvent("info", "video info fetched", {
        hasSabrStreamingUrl: !!sd?.server_abr_streaming_url,
        formats: sd?.adaptive_formats?.length ?? 0,
        playabilityStatus: playability?.status,
        playabilityReason: playability?.reason,
      });

      if (!mseAvailable) {
        await loadProgressiveVideo(videoId, innertube, info, loadOptions, poToken);
        return;
      }

      if (!sd?.server_abr_streaming_url) {
        throw new Error(
          playbackUnavailableMessage(playability) ??
            "No SABR streaming data available for this video",
        );
      }

      // The container is Vue's, the <video> is not: if the page swapped the
      // player subtree out (an error state, a route change) while this player
      // was alive, the element it is attached to is detached from the document
      // and would play sound with no picture. Rebuild against the container
      // that is on screen now.
      if (player.value && !mediaElement.value?.isConnected) {
        await player.value.destroy();
        player.value = null;
        mediaElement.value = null;
      } else if (!player.value && mediaElement.value && !mediaElement.value.isConnected) {
        mediaElement.value = null;
      }

      // 2. Create Shaka player (once, reused across videos)
      if (!player.value) {
        const videoEl = ensureMediaElement();

        console.log("[Player] Video element created, creating Shaka player...");
        player.value = new shaka.Player();
        await player.value.attach(videoEl);
        console.log("[Player] Shaka attached to video element");
        player.value.configure({
          streaming: {
            // Start (and resume after a seek) as soon as the element can play,
            // instead of waiting for 15 seconds of buffer first.
            rebufferingGoal: 0,
            bufferingGoal: 15,
            bufferBehind: 30,
            failureCallback: (err: any) => {
              handlePlaybackError(err, "streaming.failureCallback");
            },
          },
        });
      }

      // 3. Build SABR client info from the Innertube session
      const sessionCtx = (innertube.session as any).context?.client ?? {};
      const clientInfo = {
        osName: sessionCtx.osName ?? "Windows",
        osVersion: sessionCtx.osVersion ?? "10.0",
        clientName:
          parseInt(
            Constants.CLIENT_NAME_IDS[
              sessionCtx.clientName as keyof typeof Constants.CLIENT_NAME_IDS
            ] as any,
          ) || 1,
        clientVersion: sessionCtx.clientVersion ?? "2.0",
      };

      // 4. Create/refresh SABR adapter
      if (sabrAdapter) sabrAdapter.dispose();

      playerAdapter = new ShakaPlayerAdapter();
      // An attestation retry rebuilds the request outside Shaka's filter chain,
      // so the adapter has to apply the same proxy rewrite itself.
      playerAdapter.setUrlRewriter(proxySegmentUrl);
      // A SABR response can carry several segments, so the cache has to hold
      // more than the default 3 MB; the extras are served to the following
      // segment requests instead of asking the server for data it considers
      // already delivered.
      sabrAdapter = new SabrStreamingAdapter({
        playerAdapter: playerAdapter as any,
        clientInfo: clientInfo as any,
        enableCaching: true,
        maxCacheSizeMB: 128,
        // Keep entries for the whole session: the SABR server stops resending
        // segments it already delivered, so an expired entry would turn into a
        // policy-only answer and a dead player. The size cap does the real
        // bounding; oldest (already played) segments are evicted first.
        maxCacheAgeSeconds: 1800,
      } as any);

      // A rejected attestation needs a freshly minted token on the next request.
      // The backend rebuilds its BotGuard minter for a refresh, so this also
      // recovers when the old minter was the problem rather than the token.
      playerAdapter.onPoTokenRejected = () => {
        rejectContentPoToken(videoId);
        playbackDiagnostics.pushEvent("po-token", "renewing after attestation ask");
      };

      // The server asks for a new player response when it wants the session
      // rebuilt (new streaming URL, ustreamer config and usually a new token).
      // Reloading is the owner's job; the adapter then rebuilds the segment
      // request instead of handing Shaka an empty body.
      playerAdapter.onPlaybackReload = (context) => reloadStreamingData(videoId, context);

      // Every ABR request carries a content-bound token, so ask for it each
      // time: a long playback picks up a renewed token, and a video whose first
      // mint failed can still start playing once the backend recovers. The
      // minter must never throw — a rejected promise would abort request
      // building instead of merely sending an unattested one.
      sabrAdapter.onMintPoToken(async () => {
        try {
          const token = await getContentPoToken(videoId);
          if (token && sabrSetup.poToken !== "present") {
            sabrSetup.poToken = "present";
            playbackDiagnostics.pushEvent("po-token", "acquired during playback");
          }
          return token ?? "";
        } catch (mintError: any) {
          playbackDiagnostics.pushEvent("po-token", "mint failed during playback", {
            error: mintError?.message,
          });
          return "";
        }
      });

      // 5. Decipher the streaming URL (YouTube obfuscates the `n` param).
      // decipher() is a Player method that reads `this.data`: it must be
      // invoked on the player instance, never detached.
      const rawUrl = sd.server_abr_streaming_url;
      const playerClient = (innertube.session as any).player;
      const streamingUrl =
        typeof playerClient?.decipher === "function" ? await playerClient.decipher(rawUrl) : rawUrl;
      sabrAdapter.setStreamingURL(streamingUrl);
      sabrSetup.streamingUrl = "set";
      playbackDiagnostics.pushEvent("sabr", "streaming URL set");

      // 6. Ustreamer config (needed for SABR request building)
      const ustreamerConfig =
        info.player_config?.media_common_config?.media_ustreamer_request_config
          ?.video_playback_ustreamer_config;
      if (ustreamerConfig) sabrAdapter.setUstreamerConfig(ustreamerConfig);
      sabrSetup.ustreamerConfig = ustreamerConfig ? "present" : "missing";
      playbackDiagnostics.pushEvent(
        "sabr",
        ustreamerConfig ? "ustreamer config set" : "ustreamer config missing",
      );

      // 7. Convert adaptive formats to SabrFormat[]
      const formats = sd.adaptive_formats.map((f) => buildSabrFormat(f as any));
      sabrAdapter.setServerAbrFormats(formats as any);
      playbackDiagnostics.pushEvent("sabr", "server ABR formats configured", {
        formats: formats.length,
      });

      // 8. Attach SABR adapter to Shaka (registers interceptors)
      await sabrAdapter.attach(player.value);
      sabrSetup.adapterAttached = true;
      playbackDiagnostics.pushEvent("sabr", "adapter attached");

      // Route googlevideo.com segment requests through the same-origin proxy.
      //
      // Order matters: the SABR adapter turns `sabr://` manifest URLs into real
      // googlevideo URLs in its own filter, and this one has to run *after* it.
      // Filters run in registration order and the adapter re-registers on every
      // attach, so this filter is re-registered last on every video load.
      {
        const netEngine = player.value.getNetworkingEngine();
        if (netEngine) {
          if (proxyFilter) netEngine.unregisterRequestFilter(proxyFilter);
          proxyFilter = async (_type, request) => {
            request.uris[0] = proxySegmentUrl(request.uris[0]);
          };
          netEngine.registerRequestFilter(proxyFilter);
        }
      }

      // 9. Generate a real DASH manifest via YouTube.js's toDash()
      const dash = await (info as any).toDash({
        manifest_options: {
          is_sabr: true,
          captions_format: "vtt",
          include_thumbnails: false,
        },
      });
      // Shaka has no `data:` scheme handler, so serve the manifest from a blob.
      if (manifestUrl) URL.revokeObjectURL(manifestUrl);
      manifestUrl = URL.createObjectURL(new Blob([dash], { type: "application/dash+xml" }));

      // Listen for Shaka errors that don't reject the load() promise, and keep a
      // compact record of format switches for the report.
      if (!errorListenerAdded) {
        player.value.addEventListener("error", (event: any) => {
          const detail = event?.detail;
          if (detail) handlePlaybackError(detail, "player.error");
        });
        player.value.addEventListener("adaptation", () => {
          const snapshot = capturePlaybackSnapshot();
          playbackDiagnostics.noteAdaptation({
            video: snapshot.video ?? null,
            audio: snapshot.audio ?? null,
            bandwidthEstimate: snapshot.bandwidthEstimate ?? null,
          });
          // While ABR is in charge the active rendition changes under us; the
          // menu has to follow it. A pinned rendition is reported by the
          // variantchanged listener instead.
          if (autoQuality.value) syncTrackState();
        });
        player.value.addEventListener("variantchanged", syncTrackState);
        player.value.addEventListener("texttrackvisibility", syncTrackState);
        player.value.addEventListener("audiotrackchanged", syncTrackState);
        errorListenerAdded = true;
      }

      console.log("[Player] Loading DASH manifest...");
      playbackDiagnostics.pushEvent("manifest", "loading DASH manifest");
      // Pass the MIME type explicitly: without it Shaka probes the blob URL
      // with HEAD first, which blob: URLs reject, and the retry delay alone
      // adds more than a second before the manifest is read.
      // Start at the saved position rather than loading the opening and then
      // seeking away from it, which costs a second SABR startup. A slow read
      // must not hold the video back; the page seeks later in that case.
      const startTime = await settleWithin(loadOptions.startTime, START_TIME_WAIT_MS);
      await player.value.load(manifestUrl, startTime, "application/dash+xml");
      console.log("[Player] Manifest loaded, playback started");

      // A new manifest resets quality, subtitles, audio and speed; the viewer's
      // defaults are what should win over whatever the previous video had.
      applyDefaults();

      // A newer load may have started while this one awaited the manifest.
      if (currentVideoId === videoId) loadedVideoId.value = videoId;
      state.value = "playing";
      playbackDiagnostics.pushEvent("state", "playing");
    } catch (e: any) {
      handlePlaybackError(e, "loadVideo");
    }
  }

  // Test hook: lets the Playwright suite force a fatal error deterministically
  // instead of depending on YouTube flakiness. Development builds only.
  if (import.meta.env.DEV) {
    const hook: YutooobPlaybackDebugHook = {
      fail: () => {
        const synthetic = new shaka.util.Error(
          shaka.util.Error.Severity.CRITICAL,
          shaka.util.Error.Category.MEDIA,
          shaka.util.Error.Code.MP4_SIDX_WRONG_BOX_TYPE,
          "synthetic playback failure from the debug hook",
          "https://rr1---sn-debug.googlevideo.com/videoplayback?expire=1&sig=SECRET_SIGNATURE&n=SECRET_N",
          { synthetic: true },
        );
        handlePlaybackError(synthetic, "debug-hook");
      },
      context: () => ({ videoId: currentVideoId, hasPlayer: player.value !== null }),
      tracks: () => ({
        qualityLevels: qualityLevels.value.map((level) => ({
          height: level.height,
          bandwidth: level.bandwidth,
        })),
        autoQuality: autoQuality.value,
        subtitleTracks: subtitleTracks.value.map((track) => ({
          language: track.language,
          label: track.label,
        })),
        activeSubtitleId: activeSubtitleId.value,
        audioTracks: audioTracks.value.map((track) => ({
          language: track.language,
          label: track.label,
        })),
        activeAudioId: activeAudioId.value,
        playbackRate: playbackRate.value,
        qualityCap: (() => {
          try {
            const max = player.value?.getConfiguration().abr.restrictions.maxHeight;
            return typeof max === "number" && Number.isFinite(max) ? max : null;
          } catch {
            return null;
          }
        })(),
      }),
      report: () => playbackDiagnostics.lastReportText,
      stats: () => playerAdapter?.getStats() ?? null,
    };
    window.__yutooobPlaybackDebug = hook;
    onBeforeUnmount(() => {
      if (window.__yutooobPlaybackDebug === hook) delete window.__yutooobPlaybackDebug;
    });
  }

  onBeforeUnmount(() => {
    clearNativeErrorHandler();
    mediaElement.value = null;
  });

  return {
    player,
    mediaElement,
    error,
    errorReport,
    state,
    loadedVideoId,
    qualityLevels,
    autoQuality,
    activeQualityId,
    subtitleTracks,
    activeSubtitleId,
    audioTracks,
    activeAudioId,
    playbackRate,
    paused,
    currentTime,
    duration,
    buffered,
    volume,
    muted,
    loadVideo,
    selectQuality,
    selectSubtitle,
    selectAudio,
    setPlaybackRate,
    togglePlay,
    stop,
    seekTo,
    seekBy,
    setVolume,
    setMuted,
    setPlaybackOptions,
  };
}
