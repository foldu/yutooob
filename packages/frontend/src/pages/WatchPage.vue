<script setup lang="ts">
import {
  ref,
  shallowRef,
  computed,
  watch,
  useTemplateRef,
  nextTick,
  onMounted,
  onBeforeUnmount,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { ListVideo } from "@lucide/vue";
import { useMediaQuery } from "@vueuse/core";
import { useYouTube, type CommentSort } from "@/composables/useYouTube";
import { useYoutubePlayer } from "@/composables/useYoutubePlayer";
import { useSponsorBlock } from "@/composables/useSponsorBlock";
import { useWatchProgress, RESUME_END_MARGIN_SECONDS } from "@/composables/useWatchProgress";
import { usePlayerShortcuts } from "@/composables/usePlayerShortcuts";
import { useSettingsStore } from "@/stores/settings";
import { useToast } from "@/composables/useToast";
import { useDocumentTitle } from "@/composables/useDocumentTitle";
import { segmentLabel } from "@/lib/sponsorBlock";
import { useStoredTheaterMode } from "@/composables/usePlayerStorage";
import { isExpiredCursor } from "@/lib/api";
import { resolveVideoChapters } from "@/lib/chapters";
import type {
  NormalizedComment,
  NormalizedPlaylistDetails,
  NormalizedVideo,
  NormalizedVideoDetails,
  NormalizedVideoChapter,
} from "@/types";
import { formatDuration, formatViewCount, formatRelativeDate } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import Skeleton from "@/components/ui/skeleton/Skeleton.vue";
import SubscribeButton from "@/components/channel/SubscribeButton.vue";
import VideoDescription from "@/components/video/VideoDescription.vue";
import RelatedVideos from "@/components/video/RelatedVideos.vue";
import CommentSection from "@/components/video/CommentSection.vue";
import DanmakuOverlay from "@/components/video/DanmakuOverlay.vue";
import PlaybackErrorOverlay from "@/components/video/PlaybackErrorOverlay.vue";
import PlayerControls from "@/components/video/PlayerControls.vue";
import PlaylistPanel from "@/components/video/PlaylistPanel.vue";

const route = useRoute();
const router = useRouter();
const { getVideo, getPlaylist } = useYouTube();

const video = ref<NormalizedVideoDetails | null>(null);
const error = ref<string | null>(null);
const loadedComments = ref<NormalizedComment[]>([]);
const topComments = ref<NormalizedComment[]>([]);

useDocumentTitle(() => video.value?.title);

const settings = useSettingsStore();
const playerContainer = useTemplateRef<HTMLElement>("playerContainer");
const playerShell = useTemplateRef<HTMLElement>("playerShell");
const {
  error: playerError,
  errorReport: playerErrorReport,
  blockedByYouTube: playerBlockedByYouTube,
  state: playerState,
  loadedVideoId: playerVideoId,
  paused: playerPaused,
  currentTime: playerCurrentTime,
  duration: playerDuration,
  buffered: playerBuffered,
  volume: playerVolume,
  muted: playerMuted,
  mediaElement,
  qualityLevels,
  autoQuality,
  activeQualityId,
  subtitleTracks,
  activeSubtitleId,
  audioTracks,
  activeAudioId,
  playbackRate,
  loadVideo: loadPlayer,
  selectQuality,
  selectSubtitle,
  selectAudio,
  setPlaybackRate,
  togglePlay,
  stop,
  retryPlayback,
  seekTo,
  seekBy,
  setVolume,
  setMuted,
  setPlaybackOptions,
} = useYoutubePlayer(playerContainer, {
  // Read per video load, so a settings change applies to the next video.
  defaults: () => ({ ...settings.player }),
});

/** Mirror and loop apply live; the rest of the defaults are per-video. */
watch(
  () => ({ mirror: settings.player.mirror, loop: settings.player.loop }),
  (options) => setPlaybackOptions(options),
  { immediate: true },
);

/** Save a player toggle to the viewer's preferences (account or this browser). */
async function savePlaybackToggle(change: () => Promise<void>): Promise<void> {
  try {
    await change();
  } catch (error: any) {
    toast.show(error?.message ?? "Could not save the playback setting", "error");
  }
}

function setMirror(enabled: boolean): void {
  void savePlaybackToggle(() => settings.setPlayerDefault("mirror", enabled));
}

function setLoop(enabled: boolean): void {
  void savePlaybackToggle(() => settings.setPlayerDefault("loop", enabled));
}

function setAutoplay(enabled: boolean): void {
  void savePlaybackToggle(() => settings.setPlayerDefault("autoplay", enabled));
}

function setLoadedComments({
  items,
  sort,
}: {
  items: NormalizedComment[];
  sort: CommentSort;
}): void {
  loadedComments.value = items;
  if (sort === "top" && items.length > 0) topComments.value = items;
}

/**
 * Native chapters win. Without them, fall back to a timestamp list in the
 * description, then to the first top-sorted comment that has one.
 */
const chapters = computed<NormalizedVideoChapter[]>(() => {
  const details = video.value;
  if (!details) return [];
  return resolveVideoChapters({
    native: details.chapters ?? [],
    description: details.description,
    comments: topComments.value,
    duration: details.duration,
  });
});

type WebKitVideoElement = HTMLVideoElement & {
  webkitDisplayingFullscreen?: boolean;
  webkitSupportsFullscreen?: boolean;
  webkitEnterFullscreen?: () => void;
  webkitEnterFullScreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitExitFullScreen?: () => void;
};

/** Element fullscreen is present but unavailable on iPhone, where it is undefined. */
const elementFullscreen = ref(false);
const nativeVideoFullscreen = ref(false);
/** Last-resort fixed-position fullscreen for browsers with neither API. */
const pseudoFullscreen = ref(false);
const fullscreenActive = computed(
  () => elementFullscreen.value || nativeVideoFullscreen.value || pseudoFullscreen.value,
);

function syncElementFullscreen(): void {
  // On iPhone Safari document.fullscreenElement is undefined, not null.
  elementFullscreen.value = Boolean(document.fullscreenElement);
}

function tryEnterNativeVideoFullscreen(video: WebKitVideoElement | null): boolean {
  const enter = video?.webkitEnterFullscreen ?? video?.webkitEnterFullScreen;
  if (!video || typeof enter !== "function") return false;
  // webkitEnterFullscreen throws when webkitSupportsFullscreen is false.
  if (video.webkitSupportsFullscreen === false) return false;
  try {
    enter.call(video);
    return true;
  } catch {
    return false;
  }
}

function exitNativeVideoFullscreen(video: WebKitVideoElement): void {
  const exit = video.webkitExitFullscreen ?? video.webkitExitFullScreen;
  exit?.call(video);
}

function handleNativeFullscreenBegin(): void {
  nativeVideoFullscreen.value = true;
  scheduleDocking();
}

function handleNativeFullscreenEnd(): void {
  nativeVideoFullscreen.value = false;
  scheduleDocking();
}

/** Fullscreen the player shell; the control bar and video double-click both use it. */
function toggleFullscreen(): void {
  const shell = playerShell.value;
  if (!shell) return;

  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
    return;
  }

  const video = mediaElement.value as WebKitVideoElement | null;
  if (video && (nativeVideoFullscreen.value || video.webkitDisplayingFullscreen)) {
    exitNativeVideoFullscreen(video);
    return;
  }

  if (pseudoFullscreen.value) {
    pseudoFullscreen.value = false;
    return;
  }

  // Require an explicit true: iPhone exposes neither fullscreenEnabled nor
  // requestFullscreen on non-video elements, and inventing a rejected promise
  // fallback would lose the tap's user activation before native fullscreen.
  const canFullscreenShell =
    document.fullscreenEnabled === true && typeof shell.requestFullscreen === "function";
  if (!canFullscreenShell) {
    if (!tryEnterNativeVideoFullscreen(video)) pseudoFullscreen.value = true;
    return;
  }

  void shell.requestFullscreen().catch(() => {
    // Asynchronous by now, so native video fullscreen may be rejected on iOS;
    // keep the button usable with the CSS fallback if it is.
    if (!tryEnterNativeVideoFullscreen(video)) pseudoFullscreen.value = true;
  });
}

function handleFullscreenKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && pseudoFullscreen.value) pseudoFullscreen.value = false;
}

const videoId = computed(() => (route.query.v as string | undefined) ?? null);

/**
 * When a video was opened from a playlist, the videos around it. Cards inside a
 * playlist carry `?list=`; the bar's previous/next walk this queue. A video
 * opened on its own has no queue and both buttons stay disabled.
 */
const playlistId = computed(() => (route.query.list as string | undefined) ?? null);
const playlistDetails = shallowRef<NormalizedPlaylistDetails | null>(null);
const playlistQueue = ref<NormalizedVideo[]>([]);
const playlistContinuation = ref<string | null>(null);
const playlistLoadingMore = ref(false);
/** The panel is a view, not a setting: closed here stays closed while browsing. */
const playlistPanelOpen = ref(true);

async function loadPlaylistPage(cursor?: string): Promise<void> {
  const id = playlistId.value;
  if (!id) return;

  if (cursor) playlistLoadingMore.value = true;
  try {
    const page = await getPlaylist(id, cursor);
    if (!cursor) playlistDetails.value = page.playlist;
    playlistQueue.value = cursor ? [...playlistQueue.value, ...page.items] : page.items;
    playlistContinuation.value = page.continuation ?? null;
  } catch (error) {
    console.warn("[Playlist] Could not load the playlist queue", error);
    // The backend keeps cursors in memory, so a restart (a deploy) strands the
    // queue that is already on screen: the panel would never page again. Start
    // it over from its first page instead.
    if (cursor && isExpiredCursor(error)) {
      await loadPlaylistPage();
      return;
    }
    if (!cursor) {
      playlistDetails.value = null;
      playlistQueue.value = [];
    }
  } finally {
    if (cursor) playlistLoadingMore.value = false;
  }
}

const playlistIndex = computed(() =>
  videoId.value ? playlistQueue.value.findIndex((entry) => entry.id === videoId.value) : -1,
);

const previousVideo = computed(() =>
  playlistIndex.value > 0 ? playlistQueue.value[playlistIndex.value - 1] : null,
);

const nextVideo = computed(() =>
  playlistIndex.value >= 0 && playlistIndex.value < playlistQueue.value.length - 1
    ? playlistQueue.value[playlistIndex.value + 1]
    : null,
);

/**
 * A deep link can point further down a playlist than the first page carries;
 * walk the continuations until the video is found, bounded so a stale link
 * cannot keep fetching.
 */
async function ensurePlaylistHas(id: string | null): Promise<void> {
  if (!playlistId.value || !id) return;

  for (let page = 0; page < 5; page += 1) {
    if (playlistQueue.value.some((entry) => entry.id === id)) return;
    if (!playlistContinuation.value) return;
    await loadPlaylistPage(playlistContinuation.value);
  }
}

const showPlaylistPanel = computed(() => playlistPanelOpen.value && playlistQueue.value.length > 0);

/**
 * Layout: a centred column by default, with the playlist beside the player;
 * theater mode lets the player fill the page and moves the playlist under it.
 */
const theaterMode = useStoredTheaterMode();
const wideLayout = useMediaQuery("(min-width: 1024px)");
const sidePanel = computed(() => showPlaylistPanel.value && !theaterMode.value && wideLayout.value);
const stripPanel = computed(
  () => showPlaylistPanel.value && (theaterMode.value || !wideLayout.value),
);

/**
 * Docking: when the player scrolls out of view, this same element is pinned to
 * the bottom-right corner and keeps playing; scrolling back swaps it home. One
 * video element, so it cannot also stay behind — which is why it only moves
 * once it is out of sight, and returns the moment its edge reappears. The slot
 * it sits in stays in the layout, so docking never shifts the page underfoot.
 */
const playerSlot = useTemplateRef<HTMLElement>("playerSlot");
const docked = ref(false);
let dockFrame: number | null = null;

/** The player has scrolled past the fixed navbar: nothing of it is on screen. */
function hasLeftViewport(): boolean {
  const slot = playerSlot.value;
  if (!slot) return false;

  const rect = slot.getBoundingClientRect();
  const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  return rect.bottom <= headerBottom;
}

function updateDocking(): void {
  // Fullscreen has no scrolling to speak of, and the picture is already the page.
  docked.value = !fullscreenActive.value && hasLeftViewport();
}

/** Scroll and resize arrive in bursts; one measurement per frame is enough. */
function scheduleDocking(): void {
  if (dockFrame !== null) return;
  dockFrame = window.requestAnimationFrame(() => {
    dockFrame = null;
    updateDocking();
  });
}
const playlistTotal = computed(
  () => playlistDetails.value?.videoCount ?? playlistQueue.value.length,
);

watch(
  playlistId,
  (id) => {
    playlistDetails.value = null;
    playlistQueue.value = [];
    playlistContinuation.value = null;
    if (id) void loadPlaylistPage();
  },
  { immediate: true },
);

watch(videoId, (id) => void ensurePlaylistHas(id), { immediate: true });

function playPlaylistVideo(video: NormalizedVideo | null): void {
  if (!video) return;

  void router.push({
    path: "/watch",
    query: playlistId.value ? { v: video.id, list: playlistId.value } : { v: video.id },
  });
}

// Space, arrows, `]` and `[` — on `window`, so focus does not matter except a
// text field (the search box), which `usePlayerShortcuts` ignores.
usePlayerShortcuts({
  togglePlay,
  seekBy,
  next: () => playPlaylistVideo(nextVideo.value),
  previous: () => playPlaylistVideo(previousVideo.value),
});

// The viewer's own switches decide what is skipped; the server sends every
// category it caches, so these only filter.
const { findSkip, watchThrough } = useSponsorBlock(videoId, {
  enabled: computed(() => settings.sponsorBlock.enabled),
  categories: computed(() => settings.sponsorBlock.categories),
});
const toast = useToast();

// ── Watch progress ──────────────────────────────────────
// The viewer's position is kept with their account, so a video opened again —
// after a reload, on another device, on another day — continues where it
// stopped instead of starting over.
const watchProgress = useWatchProgress();

/** One saved-position read per video, shared by the player start and the resume toast. */
let savedPositionRead: { id: string; position: Promise<number | null> } | null = null;

function savedPosition(id: string): Promise<number | null> {
  if (savedPositionRead?.id !== id) {
    savedPositionRead = {
      id,
      position: watchProgress.load(id).then((saved) => saved?.positionSeconds ?? null),
    };
  }
  return savedPositionRead.position;
}

const resumeAt = ref<number | null>(null);
/** The video whose saved position has been read, so the seek can wait for it. */
const progressReadyFor = ref<string | null>(null);
/** The video whose resume has been applied; saving waits for it too. */
const resumedFor = ref<string | null>(null);
let lastSavedAt = 0;
const SAVE_INTERVAL_MS = 10_000;

watch(
  videoId,
  (id, previous) => {
    // Leaving a video: keep where it was before the next load resets the time.
    if (previous) watchProgress.save(previous, playerCurrentTime.value, playerDuration.value);

    resumeAt.value = null;
    progressReadyFor.value = null;
    resumedFor.value = null;
    lastSavedAt = 0;
    if (!id) return;

    void savedPosition(id).then((position) => {
      // A slow read must not apply to the video opened after it.
      if (videoId.value !== id) return;
      resumeAt.value = position;
      progressReadyFor.value = id;
    });
  },
  { immediate: true },
);

/**
 * Seek once the player knows the video's duration and the saved position has
 * arrived; a seek before the manifest is ready would be thrown away.
 */
watch([playerState, playerDuration, progressReadyFor, playerVideoId], () => {
  const id = videoId.value;
  if (!id || resumedFor.value === id || progressReadyFor.value !== id) return;
  // Until the new manifest is loaded, state and duration still describe the
  // previous video; seeking now would move that one instead.
  if (playerVideoId.value !== id) return;
  if (playerState.value !== "playing" && playerState.value !== "paused") return;
  if (playerDuration.value <= 0) return;

  resumedFor.value = id;
  const target = resumeAt.value;
  if (target === null || target >= playerDuration.value - RESUME_END_MARGIN_SECONDS) return;

  // The player normally starts at the saved position already; seek only when
  // the progress read was too slow for that.
  const position = mediaElement.value?.currentTime ?? 0;
  if (Math.abs(position - target) > 2) seekTo(target);
  toast.show(`Resumed at ${formatDuration(target)}`, "info", {
    action: { label: "Start over", run: () => seekTo(0) },
  });
});

/** At most one save every ten seconds while playing; pauses and leaving save now. */
function saveProgress(force = false): void {
  const id = videoId.value;
  const element = mediaElement.value;
  if (!id || !element || resumedFor.value !== id) return;

  const position = element.currentTime;
  if (!Number.isFinite(position) || position < 1) return;

  const now = Date.now();
  if (!force && now - lastSavedAt < SAVE_INTERVAL_MS) return;
  lastSavedAt = now;
  void watchProgress.save(id, position, Number.isFinite(element.duration) ? element.duration : 0);
}

watch(playerCurrentTime, () => saveProgress());
watch(playerPaused, (paused) => {
  if (paused) saveProgress(true);
});

/**
 * A finished video starts from the beginning next time; the backend drops the
 * row when the reported position is within its end margin.
 */
function handleEnded(): void {
  saveProgress(true);
}

watch(
  mediaElement,
  (element, previous) => {
    previous?.removeEventListener("ended", handleEnded);
    previous?.removeEventListener("webkitbeginfullscreen", handleNativeFullscreenBegin);
    previous?.removeEventListener("webkitendfullscreen", handleNativeFullscreenEnd);
    element?.addEventListener("ended", handleEnded);
    element?.addEventListener("webkitbeginfullscreen", handleNativeFullscreenBegin);
    element?.addEventListener("webkitendfullscreen", handleNativeFullscreenEnd);
    nativeVideoFullscreen.value = Boolean(
      (element as WebKitVideoElement | null)?.webkitDisplayingFullscreen,
    );
  },
  { immediate: true },
);

watch(pseudoFullscreen, (active) => {
  document.body.style.overflow = active ? "hidden" : "";
});

/** A reload or tab close can skip both the route change and unmount hooks. */
function saveOnPageHide(): void {
  if (videoId.value) {
    watchProgress.saveOnLeave(videoId.value, playerCurrentTime.value, playerDuration.value);
  }
}

function handleVisibilityChange(): void {
  if (document.visibilityState === "hidden") saveOnPageHide();
}

let undoToastId: number | null = null;

/**
 * SponsorBlock skip loop. Driven by the media element's own progress events:
 * when playback enters a segment the player jumps past it and offers an undo,
 * which also opts the viewer out of that segment for the rest of the video.
 */
function handleTimeUpdate(): void {
  const element = mediaElement.value;
  // Skipping while paused would move the picture under someone who is not
  // watching it move; wait until playback is actually running.
  if (!element || element.paused || element.ended) return;

  const segment = findSkip(element.currentTime);
  if (!segment) return;

  const from = element.currentTime;
  element.currentTime = segment.end;

  // One undo affordance at a time: back-to-back segments must not stack toasts.
  if (undoToastId !== null) toast.dismiss(undoToastId);
  undoToastId = toast.show(`Skipped ${segmentLabel(segment)}`, "info", {
    durationMs: 10_000,
    action: {
      label: "Undo",
      run: () => {
        watchThrough(segment);
        element.currentTime = from;
      },
    },
  });
}

watch(
  mediaElement,
  (element, previous) => {
    previous?.removeEventListener("timeupdate", handleTimeUpdate);
    element?.addEventListener("timeupdate", handleTimeUpdate);
  },
  { immediate: true },
);

onMounted(() => {
  // The page can be restored already scrolled past the player.
  syncElementFullscreen();
  scheduleDocking();
  window.addEventListener("pagehide", saveOnPageHide);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("scroll", scheduleDocking, { passive: true });
  window.addEventListener("resize", scheduleDocking);
  document.addEventListener("fullscreenchange", handleElementFullscreenChange);
  document.addEventListener("keydown", handleFullscreenKeydown);
});

function handleElementFullscreenChange(): void {
  syncElementFullscreen();
  scheduleDocking();
}

onBeforeUnmount(() => {
  saveOnPageHide();
  window.removeEventListener("pagehide", saveOnPageHide);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  mediaElement.value?.removeEventListener("timeupdate", handleTimeUpdate);
  window.removeEventListener("scroll", scheduleDocking);
  window.removeEventListener("resize", scheduleDocking);
  document.removeEventListener("fullscreenchange", handleElementFullscreenChange);
  document.removeEventListener("keydown", handleFullscreenKeydown);
  document.body.style.overflow = "";
  if (dockFrame !== null) window.cancelAnimationFrame(dockFrame);
});

async function loadVideo() {
  const id = route.query.v as string;
  loadedComments.value = [];
  topComments.value = [];
  if (!id) {
    stop();
    video.value = null;
    error.value = null;
    return;
  }
  // Stop the previous video immediately when the route changes, before the
  // new video's metadata request finishes.
  stop();
  error.value = null;

  // The player does not need the watch-page metadata: render its container
  // first, then start it while getVideo is still in flight. Waiting for the
  // metadata response used to serialize two independent network paths.
  await nextTick();
  if (route.query.v !== id) return;
  void loadPlayer(id, {
    startTime: savedPosition(id),
    navigationStart:
      typeof route.meta.watchStartedAt === "number" ? route.meta.watchStartedAt : undefined,
  });

  try {
    const data = await getVideo(id);
    if (route.query.v !== id) return;
    video.value = data;
  } catch (e: any) {
    if (route.query.v !== id) return;
    error.value = e.message;
    stop();
  }
}

watch(() => route.query.v, loadVideo, { immediate: true });
</script>

<template>
  <div v-if="!videoId" class="p-4 text-muted-foreground">No video selected.</div>

  <div v-else-if="error" class="p-4 text-destructive">{{ error }}</div>

  <div v-else :class="theaterMode ? 'px-4 py-4' : 'mx-auto max-w-8xl px-4 py-4'">
    <!-- Standard layout is a centred column with an active playlist beside the
         player; theater mode gives the player the page and drops the playlist
         into a strip underneath, where a column would have no room. -->
    <div
      :class="sidePanel ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_420px] lg:items-start lg:gap-4' : ''"
    >
      <div class="min-w-0">
        <!-- Theater keeps the whole player on screen: its width is capped by the
             height the navbar and page padding leave, and it centres itself. -->
        <div
          class="relative"
          :class="theaterMode ? 'mx-auto max-w-[calc((100dvh_-_6rem)*16/9)]' : ''"
        >
          <div ref="playerSlot" class="aspect-video w-full">
            <div
              ref="playerShell"
              data-testid="player-shell"
              class="rounded-lg overflow-hidden bg-black"
              :class="
                pseudoFullscreen
                  ? 'fixed inset-0 z-50 h-[100dvh] w-screen rounded-none'
                  : docked
                    ? 'fixed right-4 bottom-4 z-40 aspect-video w-[min(360px,calc(100vw-2rem))] shadow-2xl ring-1 ring-white/20'
                    : 'relative h-full w-full'
              "
            >
              <div id="player-container" ref="playerContainer" class="w-full h-full" />
              <DanmakuOverlay
                v-if="settings.comments.danmaku && !playerError"
                :comments="loadedComments"
                :current-time="playerCurrentTime"
                :duration="playerDuration"
                :paused="playerPaused || playerState !== 'playing'"
              />
              <div
                v-if="playerState === 'loading'"
                class="absolute inset-0 z-30 flex items-center justify-center bg-black/60"
              >
                <div
                  class="animate-spin w-8 h-8 border-2 border-white border-t-transparent rounded-full"
                />
              </div>
              <PlayerControls
                v-if="playerState === 'playing' || playerState === 'paused'"
                :paused="playerPaused"
                :current-time="playerCurrentTime"
                :duration="playerDuration"
                :buffered="playerBuffered"
                :volume="playerVolume"
                :muted="playerMuted"
                :quality-levels="qualityLevels"
                :auto-quality="autoQuality"
                :active-quality-id="activeQualityId"
                :subtitle-tracks="subtitleTracks"
                :active-subtitle-id="activeSubtitleId"
                :audio-tracks="audioTracks"
                :active-audio-id="activeAudioId"
                :playback-rate="playbackRate"
                :chapters="chapters"
                :mirror="settings.player.mirror"
                :loop="settings.player.loop"
                :autoplay="settings.player.autoplay"
                :has-previous="previousVideo !== null"
                :has-next="nextVideo !== null"
                :compact="docked"
                :theater="theaterMode"
                :variant="settings.player.style"
                :hide-delay-ms="settings.player.controlsHideDelayMs"
                :fullscreen="fullscreenActive"
                @toggle-play="togglePlay"
                @previous="playPlaylistVideo(previousVideo)"
                @next="playPlaylistVideo(nextVideo)"
                @seek="seekTo"
                @seek-by="seekBy"
                @volume="setVolume"
                @mute="setMuted"
                @quality="selectQuality"
                @subtitle="selectSubtitle"
                @audio="selectAudio"
                @speed="setPlaybackRate"
                @mirror="setMirror"
                @loop="setLoop"
                @autoplay="setAutoplay"
                @fullscreen="toggleFullscreen"
                @theater="theaterMode = !theaterMode"
              />
              <PlaybackErrorOverlay
                v-if="playerError"
                :message="playerError"
                :report="playerErrorReport"
                :blocked-by-you-tube="playerBlockedByYouTube"
                @retry="retryPlayback"
              />
            </div>
          </div>

          <PlaylistPanel
            v-if="stripPanel"
            class="mt-3"
            :class="theaterMode ? '' : 'max-h-96'"
            :orientation="theaterMode ? 'horizontal' : 'vertical'"
            :playlist="playlistDetails"
            :list-id="playlistId"
            :videos="playlistQueue"
            :active-video-id="videoId"
            :continuation="playlistContinuation"
            :loading-more="playlistLoadingMore"
            @close="playlistPanelOpen = false"
            @load-more="loadPlaylistPage(playlistContinuation ?? undefined)"
          />
        </div>

        <!-- Metadata -->
        <template v-if="video">
          <h1 class="text-xl font-bold mt-4">{{ video.title }}</h1>
          <div class="flex flex-wrap items-center gap-3 mt-3">
            <RouterLink
              :to="`/channel/${video.channel.id}`"
              class="flex items-center gap-2 text-sm font-medium hover:text-primary min-w-0"
            >
              <img
                v-if="video.channel.thumbnails.length"
                :src="video.channel.thumbnails[0]?.url"
                alt=""
                class="size-8 rounded-full object-cover bg-muted"
              />
              <span class="truncate">{{ video.channel.name }}</span>
            </RouterLink>
            <Badge variant="secondary" v-if="video.isLive">LIVE</Badge>
            <SubscribeButton v-if="video.channel.id" :channel="video.channel" size="sm" />
            <button
              v-if="playlistId"
              type="button"
              class="inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-sm hover:bg-accent"
              data-testid="playlist-toggle"
              :class="playlistPanelOpen ? 'bg-accent text-accent-foreground' : ''"
              :aria-pressed="playlistPanelOpen"
              @click="playlistPanelOpen = !playlistPanelOpen"
            >
              <ListVideo :size="14" class="shrink-0" />
              <span class="max-w-48 truncate">{{ playlistDetails?.title || "Playlist" }}</span>
              <span v-if="playlistQueue.length" class="shrink-0 text-muted-foreground tabular-nums">
                {{ playlistIndex >= 0 ? playlistIndex + 1 : "–" }}/{{ playlistTotal }}
              </span>
            </button>
          </div>
          <p class="text-sm text-muted-foreground mt-1">
            {{ formatViewCount(video.viewCount) }}
            <span v-if="video.publishedAt"> · {{ formatRelativeDate(video.publishedAt) }}</span>
          </p>

          <VideoDescription :description="video.description" @seek="seekTo" />

          <RelatedVideos v-if="settings.player.relatedVideos" :video-id="video.id" />

          <CommentSection :video-id="video.id" @seek="seekTo" @comments="setLoadedComments" />
        </template>
        <div v-else class="mt-4 space-y-3">
          <Skeleton class="h-6 w-3/4" />
          <Skeleton class="h-4 w-1/4" />
          <Skeleton class="h-4 w-full" />
        </div>
      </div>

      <PlaylistPanel
        v-if="sidePanel"
        class="lg:col-start-2 lg:row-start-1 lg:max-h-[calc(100vh-7rem)]"
        :playlist="playlistDetails"
        :list-id="playlistId"
        :videos="playlistQueue"
        :active-video-id="videoId"
        :continuation="playlistContinuation"
        :loading-more="playlistLoadingMore"
        @close="playlistPanelOpen = false"
        @load-more="loadPlaylistPage(playlistContinuation ?? undefined)"
      />
    </div>
  </div>
</template>
