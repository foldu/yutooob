<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  Captions,
  Check,
  ChevronDown,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  Maximize,
  Minimize,
  Pause,
  Play,
  RectangleHorizontal,
  Settings,
  StepBack,
  StepForward,
  Volume2,
  VolumeX,
  X,
} from "@lucide/vue";
import type { AudioTrack, QualityLevel, SubtitleTrack } from "@/composables/useYoutubePlayer";
import { SETTINGS_LANGUAGES, type PlayerStyle } from "@/lib/settings";
import type { NormalizedVideoChapter } from "@/types";

/**
 * The player's own control bar and menus.
 *
 * Native controls are disabled: they cannot show a quality menu, and their
 * speed and caption entries are inconsistent across browsers. This bar keeps
 * the transport, the time and the volume, and adds the shortcuts and the gear.
 *
 * Menus have no back button: each one opens centred above the button it belongs
 * to (Auto → quality, Speed → speed, Subtitles → subtitles, speaker → volume,
 * gear → settings), so where it came from is visible, and a click anywhere else
 * dismisses it. The default "dominik" style puts speed in the gear menu, shows
 * subtitles as an icon and lets the scroll wheel change the volume. The
 * "text-heavy" style keeps separate Speed and Subtitles labels on the bar. On a
 * phone-sized dominik player it switches to a touch layout after YouTube's
 * phone player: round chips, the menus top right with quality in the gear, a
 * tap toggles the controls and a double tap skips 10 seconds.
 */
const props = defineProps<{
  paused: boolean;
  currentTime: number;
  duration: number;
  buffered: number;
  volume: number;
  muted: boolean;
  qualityLevels: QualityLevel[];
  autoQuality: boolean;
  activeQualityId: number | null;
  subtitleTracks: SubtitleTrack[];
  activeSubtitleId: number | null;
  audioTracks: AudioTrack[];
  activeAudioId: number | null;
  playbackRate: number;
  mirror: boolean;
  loop: boolean;
  autoplay: boolean;
  /** Playlist neighbours; the matching button is absent when one is missing. */
  hasPrevious: boolean;
  hasNext: boolean;
  /**
   * Docked mini-player: the bar is a fraction of its usual width, so the
   * quality/speed/subtitle shortcuts stand down and the transport stays usable.
   */
  compact?: boolean;
  /** Wide layout (the whole page width) rather than the standard column. */
  theater?: boolean;
  /** Control layout; defaults to the Dominik bar. */
  variant?: PlayerStyle;
  /** Milliseconds without input before the controls hide during playback. */
  hideDelayMs?: number;
  /** Playback surface is fullscreen, including iOS native or CSS fallback mode. */
  fullscreen?: boolean;
  /** Chapters YouTube provides for the video; empty when it has none. */
  chapters: NormalizedVideoChapter[];
}>();

const emit = defineEmits<{
  togglePlay: [];
  previous: [];
  next: [];
  seek: [seconds: number];
  seekBy: [delta: number];
  volume: [value: number];
  mute: [muted: boolean];
  quality: [auto: boolean, id?: number];
  subtitle: [id: number | null];
  audio: [id: number];
  speed: [rate: number];
  mirror: [enabled: boolean];
  loop: [enabled: boolean];
  autoplay: [enabled: boolean];
  fullscreen: [];
  theater: [];
}>();

/** Playback speeds, in the 0.25 steps the settings page also offers, fastest first. */
const SPEEDS = [2, 1.75, 1.5, 1.25, 1, 0.75, 0.5, 0.25];

type MenuView = "settings" | "quality" | "subtitles" | "speed" | "volume" | "chapters";

/** Below this player width the dominik style uses its touch layout. */
const MOBILE_MAX_WIDTH = 560;
/** With nothing drawn over the video, Firefox stops repainting parts of it. */
const KEEP_HIDDEN_BAR_DRAWN = navigator.userAgent.includes("Firefox");
const SKIP_SECONDS = 10;

const dominik = computed(() => (props.variant ?? "dominik") === "dominik");
const rootWidth = ref(Number.POSITIVE_INFINITY);
const mobile = computed(
  () => dominik.value && !props.compact && rootWidth.value < MOBILE_MAX_WIDTH,
);
/** Side of the last double-tap skip, shown briefly over that half. */
const skipFlash = ref<"back" | "forward" | null>(null);
let skipFlashTimer: number | null = null;
/** Pending single-tap toggle, dropped when the tap turns out to be a double tap. */
let tapTimer: number | null = null;
const DOUBLE_TAP_MS = 250;
/** Touch layout: the dark round chip behind its controls, and a button inside one. */
const TOUCH_CHIP = "flex h-9 shrink-0 items-center rounded-full bg-black/50 backdrop-blur-sm";
const TOUCH_BUTTON =
  "flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-white/15";
let resizeObserver: ResizeObserver | null = null;

const menu = ref<MenuView | null>(null);
/** Button that opened the menu; clicks on it toggle rather than dismiss. */
const menuTrigger = ref<HTMLElement | null>(null);
/** On a phone there is no room above the label, so the chapter list fills the player. */
const chapterFillsPlayer = ref(false);
/** Panel position inside the bar: above the seek track, or below a top button in the touch layout. */
const menuLeft = ref(0);
const menuBottom = ref(0);
/** Touch layout: menus of the top buttons hang below them, and none may outgrow the player. */
const menuTop = ref<number | null>(null);
const menuMaxHeight = ref(0);

/**
 * Hover hints for the buttons that have a keyboard shortcut. They float in the
 * same place and style as the menus, so the bar has one visual language.
 */
const hint = ref<{ kind: "play" | "previous" | "next"; target: HTMLElement } | null>(null);
const hintLeft = ref(0);
const hintBottom = ref(0);
const hintBox = ref<HTMLElement | null>(null);
const controlsVisible = ref(true);
const seeking = ref(false);
/** Only used when the parent does not pass fullscreen state (standalone use). */
const documentFullscreen = ref(false);
const isFullscreen = computed(() => props.fullscreen ?? documentFullscreen.value);
let hideTimer: number | null = null;

const root = ref<HTMLElement | null>(null);
const bar = ref<HTMLElement | null>(null);
const seekTrack = ref<HTMLElement | null>(null);
/** The visible progress line, not its touch target. */
const progressLine = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const chapterList = ref<HTMLElement | null>(null);
const chapterTooltip = ref<HTMLElement | null>(null);
/** Timeline hover position as a 0–1 fraction, and the tooltip's bar coordinates. */
const hoverRatio = ref<number | null>(null);
const hoverLeft = ref(0);
const hoverBottom = ref(0);

const activeQuality = computed(
  () => props.qualityLevels.find((level) => level.id === props.activeQualityId) ?? null,
);

const qualityLabel = computed(() => {
  if (props.autoQuality) {
    return activeQuality.value ? `Auto (${activeQuality.value.height}p)` : "Auto";
  }
  return activeQuality.value?.label ?? "Auto";
});

const subtitleLabel = computed(() => {
  if (props.activeSubtitleId === null) return "Off";
  const track = props.subtitleTracks.find((candidate) => candidate.id === props.activeSubtitleId);
  return track?.label ?? "On";
});

const audioLabel = computed(() => {
  const track = props.audioTracks.find((candidate) => candidate.id === props.activeAudioId);
  return track ? audioTrackLabel(track) : "Original";
});

const speedLabel = computed(() =>
  props.playbackRate === 1 ? "Speed" : speedText(props.playbackRate),
);

const volumePercent = computed(() => Math.round((props.muted ? 0 : props.volume) * 100));

/** Each menu is only as wide as its entries need to be. */
const panelWidth = computed(() => {
  switch (menu.value) {
    case "settings":
      return "w-64";
    case "speed":
      return "w-max min-w-28";
    case "subtitles":
      return "w-max min-w-44";
    case "quality":
      return "w-max min-w-36";
    case "volume":
      return "w-16";
    case "chapters":
      return "w-[min(24rem,calc(100vw-1rem))]";
    default:
      return "w-max";
  }
});

/** The chapter starts are already sorted by the API; keep the UI safe either way. */
const orderedChapters = computed(() =>
  [...props.chapters]
    .filter((chapter) => Number.isFinite(chapter.start) && chapter.start >= 0)
    .sort((a, b) => a.start - b.start),
);

const currentChapterIndex = computed(() => {
  let index = -1;
  for (const [position, chapter] of orderedChapters.value.entries()) {
    if (chapter.start <= props.currentTime) index = position;
    else break;
  }
  return index;
});

const currentChapter = computed(() =>
  currentChapterIndex.value >= 0
    ? (orderedChapters.value[currentChapterIndex.value] ?? null)
    : null,
);

const hoverTime = computed(() => {
  if (hoverRatio.value === null || !(props.duration > 0)) return null;
  return hoverRatio.value * props.duration;
});

const hoverChapter = computed(() => {
  const time = hoverTime.value;
  if (time === null) return null;
  let chapter: NormalizedVideoChapter | null = null;
  for (const candidate of orderedChapters.value) {
    if (candidate.start <= time) chapter = candidate;
    else break;
  }
  return chapter;
});

/** The label above the seek bar needs room; the docked player does not have it. */
const showChapterLabel = computed(() => orderedChapters.value.length > 0 && !props.compact);

/** Each chapter starts a segment; the first starts at zero and needs no marker. */
const chapterBoundaryPercents = computed(() => {
  if (!(props.duration > 0) || orderedChapters.value.length < 2) return [];
  const percents = orderedChapters.value
    .slice(1)
    .map((chapter) => (chapter.start / props.duration) * 100)
    .filter((percent) => percent > 0.5 && percent < 99.5);
  return [...new Set(percents.map((percent) => Math.round(percent * 100) / 100))];
});

/**
 * The thumbnail drawer is only worth its extra height when every chapter has a
 * still. If YouTube omitted one, fall back to the compact text list so rows
 * keep the same shape.
 */
const chapterThumbnailsAvailable = computed(
  () =>
    orderedChapters.value.length > 0 &&
    orderedChapters.value.every((chapter) => Boolean(chapter.thumbnail?.url)),
);

const playedPercent = computed(() => {
  if (!props.duration || !Number.isFinite(props.duration)) return 0;
  return Math.min(100, (props.currentTime / props.duration) * 100);
});

const bufferedPercent = computed(() => {
  if (!props.duration || !Number.isFinite(props.duration)) return 0;
  return Math.min(100, (props.buffered / props.duration) * 100);
});

/** Human label for an audio track: prefer a language name over a raw tag. */
function audioTrackLabel(track: AudioTrack): string {
  const languageName = SETTINGS_LANGUAGES.find((language) =>
    track.language.toLowerCase().startsWith(language.code),
  )?.label;
  const label = track.label?.trim();

  // Manifests often repeat the tag as the label ("en"); the language name is
  // friendlier. Named tracks ("Stable Volume") keep their name.
  if (!label || label.toLowerCase() === track.language.toLowerCase()) {
    return languageName ?? track.language.toUpperCase() ?? "Audio";
  }
  return label;
}

/** "720p HD"-style label; the suffix is only meaningful for the common ladder. */
function qualityText(level: QualityLevel): string {
  const suffix: Record<number, string> = {
    2160: "4K",
    1440: "QHD",
    1080: "FHD",
    720: "HD",
    480: "SD",
  };
  const name = suffix[level.height];
  return name ? `${level.height}p ${name}` : `${level.height}p`;
}

/** "2.0×", "1.25×": one decimal, a second only when the step needs it. */
function speedText(rate: number): string {
  const fixed = Number.isInteger(rate * 10) ? rate.toFixed(1) : rate.toFixed(2);
  return `${fixed}×`;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

function chapterLengthLabel(chapter: NormalizedVideoChapter): string {
  const minutes = Math.max(1, Math.round((chapter.end - chapter.start) / 60));
  return `${minutes} min`;
}

function showControls(): void {
  controlsVisible.value = true;
  if (hideTimer !== null) window.clearTimeout(hideTimer);
  if (!props.paused && menu.value === null) {
    hideTimer = window.setTimeout(() => {
      controlsVisible.value = false;
      // A hint belongs to a button that just faded away.
      hint.value = null;
    }, props.hideDelayMs ?? 3_000);
  }
}

/**
 * Where a floating box goes: centred on the given button, clamped so a button
 * near the right edge cannot push it off-screen, and flush with the top of the
 * progress line so the playtime below it stays visible.
 */
function anchorFor(trigger: HTMLElement, width: number): { left: number; bottom: number } | null {
  const barElement = bar.value;
  if (!barElement) return null;

  const barRect = barElement.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const center = triggerRect.left - barRect.left + triggerRect.width / 2;
  const maxLeft = Math.max(8, barRect.width - width - 8);
  const left = Math.round(Math.min(Math.max(center - width / 2, 8), maxLeft));

  const lineRect = progressLine.value?.getBoundingClientRect();
  const trackRect = seekTrack.value?.getBoundingClientRect();
  const lineTop = lineRect?.top ?? (trackRect ? trackRect.top + 8 : barRect.bottom - 48);

  return { left, bottom: barRect.bottom - lineTop };
}

function positionMenu(trigger: HTMLElement | null): void {
  if (!trigger) return;
  if (menu.value !== "chapters") chapterFillsPlayer.value = false;

  if (menu.value === "chapters") {
    if (mobile.value) {
      chapterFillsPlayer.value = true;
      menuLeft.value = 0;
      menuBottom.value = 0;
      menuTop.value = 0;
      menuMaxHeight.value = 0;
      void nextTick(scrollActiveChapterIntoView);
      return;
    }

    chapterFillsPlayer.value = false;
    const barRect = bar.value?.getBoundingClientRect();
    if (!barRect) return;
    const triggerRect = trigger.getBoundingClientRect();
    const width = panel.value?.offsetWidth ?? 384;
    const maxLeft = Math.max(8, barRect.width - width - 8);
    menuLeft.value = Math.round(Math.min(Math.max(triggerRect.left - barRect.left, 8), maxLeft));
    // The label sits above the seek line; the list opens above the label so
    // both stay visible and the label can still toggle the panel closed.
    menuBottom.value = Math.round(barRect.bottom - triggerRect.top + 8);
    menuTop.value = null;
    const rootRect = root.value?.getBoundingClientRect();
    const availableHeight = rootRect ? triggerRect.top - rootRect.top - 16 : 420;
    menuMaxHeight.value = Math.max(96, Math.round(availableHeight));
    void nextTick(scrollActiveChapterIntoView);
    return;
  }

  const anchor = anchorFor(trigger, panel.value?.offsetWidth ?? 256);
  if (!anchor) return;
  menuLeft.value = anchor.left;
  menuBottom.value = anchor.bottom;
  menuTop.value = null;
  if (!mobile.value) return;

  const barRect = bar.value?.getBoundingClientRect();
  if (!barRect) return;
  const triggerBottom = trigger.getBoundingClientRect().bottom - barRect.top;
  const lineTop = barRect.height - anchor.bottom;
  if (triggerBottom < lineTop) {
    menuTop.value = Math.round(triggerBottom + 4);
    menuMaxHeight.value = Math.max(80, Math.round(barRect.height - menuTop.value - 8));
  } else {
    menuMaxHeight.value = Math.max(80, Math.round(lineTop - 8));
  }
}

/** Keep the current chapter visible when its list opens. */
function scrollActiveChapterIntoView(): void {
  const list = chapterList.value;
  if (!list) return;
  const active = list.querySelector<HTMLElement>('[data-chapter-active="true"]');
  if (!active) return;

  const listRect = list.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  if (activeRect.top < listRect.top) list.scrollTop -= listRect.top - activeRect.top;
  else if (activeRect.bottom > listRect.bottom)
    list.scrollTop += activeRect.bottom - listRect.bottom;
}

const panelStyle = computed(() =>
  menu.value === "chapters" && chapterFillsPlayer.value
    ? { inset: "8px", width: "auto" }
    : menuTop.value === null
      ? {
          left: `${menuLeft.value}px`,
          bottom: `${menuBottom.value}px`,
          maxHeight:
            menu.value === "chapters" || mobile.value ? `${menuMaxHeight.value}px` : undefined,
        }
      : {
          left: `${menuLeft.value}px`,
          top: `${menuTop.value}px`,
          maxHeight: `${menuMaxHeight.value}px`,
        },
);

/** Touch layout: the player can dock or resize under an open menu. */
watch(mobile, () => closeMenu());
watch(
  () => props.chapters,
  () => {
    clearSeekHover();
    if (menu.value === "chapters") closeMenu();
  },
);
watch(
  () => props.compact,
  (compact) => {
    if (compact && menu.value === "chapters") closeMenu();
  },
);

/** Touch layout: there is no fader, so unmuting a zero volume must raise it. */
function toggleMute(): void {
  if (props.volume === 0) emit("volume", 1);
  else emit("mute", !props.muted);
}

/** Touch layout: quality lives in the gear menu and opens in its place. */
function openFromGear(view: MenuView): void {
  menu.value = view;
  void nextTick(() => positionMenu(menuTrigger.value));
}

/** Touch layout: hidden controls must not catch taps meant to reveal them. */
const touchTargets = computed(() =>
  controlsVisible.value || menu.value !== null ? "pointer-events-auto" : "pointer-events-none",
);

/** Label follows the player state, so it stays right while hovering Play. */
const hintLabel = computed(() => {
  switch (hint.value?.kind) {
    case "play":
      return props.paused ? "Play (Space)" : "Pause (Space)";
    case "next":
      return "Next (])";
    case "previous":
      return "Previous ([)";
    default:
      return "";
  }
});

function showHint(event: Event, kind: "play" | "previous" | "next"): void {
  if (menu.value !== null) return;
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement)) return;

  hint.value = { kind, target };
  showControls();
  void nextTick(() => {
    const box = hintBox.value;
    const current = hint.value;
    if (!box || !current) return;
    const anchor = anchorFor(current.target, box.offsetWidth);
    if (!anchor) return;
    hintLeft.value = anchor.left;
    hintBottom.value = anchor.bottom;
  });
}

function hideHint(): void {
  hint.value = null;
}

/** Open a panel on its button, or close it when that button is clicked again. */
function toggleMenu(view: MenuView, trigger: EventTarget | null): void {
  if (menu.value === view || (menu.value !== null && trigger === menuTrigger.value)) {
    closeMenu();
    return;
  }

  menu.value = view;
  menuTrigger.value = trigger instanceof HTMLElement ? trigger : null;
  hint.value = null;
  showControls();
  void nextTick(() => positionMenu(trigger instanceof HTMLElement ? trigger : null));
}

function closeMenu(): void {
  menu.value = null;
  menuTrigger.value = null;
  showControls();
}

/**
 * Any click outside the open panel dismisses it. The bar stops its own clicks
 * from bubbling, so listen in the capture phase on the document; clicks on the
 * opening button are left to its own toggle handler.
 */
function onDocumentClick(event: MouseEvent): void {
  if (menu.value === null) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (panel.value?.contains(target) || menuTrigger.value?.contains(target)) return;
  closeMenu();
  // A touch on the player that dismisses a menu does nothing else.
  if (mobile.value && root.value?.contains(target)) event.stopPropagation();
}

function chooseQuality(auto: boolean, id?: number): void {
  emit("quality", auto, id);
  closeMenu();
}

function chooseSubtitle(id: number | null): void {
  emit("subtitle", id);
  closeMenu();
}

function chooseAudio(id: number): void {
  emit("audio", id);
  closeMenu();
}

function chooseChapter(chapter: NormalizedVideoChapter): void {
  emit("seek", chapter.start);
  closeMenu();
}

function chooseSpeed(rate: number): void {
  emit("speed", rate);
  closeMenu();
}

function onVolumeWheel(event: WheelEvent, openPanel: boolean): void {
  if (!dominik.value || event.deltaY === 0) return;
  event.preventDefault();
  const current = props.muted ? 0 : props.volume;
  const step = event.deltaY < 0 ? 0.05 : -0.05;
  emit("volume", Math.min(1, Math.max(0, current + step)));

  if (openPanel && menu.value !== "volume" && event.currentTarget instanceof HTMLElement) {
    toggleMenu("volume", event.currentTarget);
  } else {
    showControls();
  }
}

function toggleFullscreen(): void {
  emit("fullscreen");
}

function syncFullscreen(): void {
  // iPhone Safari leaves fullscreenElement undefined, not null.
  documentFullscreen.value = Boolean(document.fullscreenElement);
}

function onBackgroundClick(): void {
  if (mobile.value) {
    if (menu.value !== null) return;
    // Wait out a possible second tap, so a double tap skips without flicker.
    if (tapTimer !== null) window.clearTimeout(tapTimer);
    tapTimer = window.setTimeout(() => {
      tapTimer = null;
      if (controlsVisible.value) hideControls();
      else showControls();
    }, DOUBLE_TAP_MS);
    return;
  }
  emit("togglePlay");
  showControls();
}

function hideControls(): void {
  if (hideTimer !== null) window.clearTimeout(hideTimer);
  controlsVisible.value = false;
  hint.value = null;
}

function onDoubleClick(event: MouseEvent): void {
  if (!mobile.value) {
    toggleFullscreen();
    return;
  }
  if (tapTimer !== null) window.clearTimeout(tapTimer);
  tapTimer = null;
  const target = event.target;
  if (
    target instanceof Element &&
    target.closest("button, input, [role=dialog], [data-testid=player-seek]")
  )
    return;
  const rect = root.value?.getBoundingClientRect();
  if (!rect) return;

  const forward = event.clientX - rect.left > rect.width / 2;
  emit("seekBy", forward ? SKIP_SECONDS : -SKIP_SECONDS);
  skipFlash.value = forward ? "forward" : "back";
  if (skipFlashTimer !== null) window.clearTimeout(skipFlashTimer);
  skipFlashTimer = window.setTimeout(() => {
    skipFlash.value = null;
  }, 600);
}

/** Seek by dragging the progress track; clicks seek to the pointed position. */
function seekFromPointer(event: PointerEvent): void {
  const track = event.currentTarget as HTMLElement;
  const rect = track.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  emit("seek", ratio * (props.duration || 0));
}

/** Track the chapter under a hovering pointer so the timeline can label it. */
function updateSeekHover(event: PointerEvent): void {
  if (event.pointerType === "touch") return;
  const track = event.currentTarget as HTMLElement;
  const rect = track.getBoundingClientRect();
  if (rect.width <= 0) return;

  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  hoverRatio.value = ratio;

  const barElement = bar.value;
  if (!barElement) return;
  const barRect = barElement.getBoundingClientRect();
  const lineRect = progressLine.value?.getBoundingClientRect();
  const lineTop = lineRect?.top ?? rect.top + rect.height / 2;
  hoverBottom.value = Math.round(barRect.bottom - lineTop + 10);

  const pointerLeft = event.clientX - barRect.left;
  void nextTick(() => {
    const tooltip = chapterTooltip.value;
    if (!tooltip || hoverRatio.value === null) return;
    const maxLeft = Math.max(8, barRect.width - tooltip.offsetWidth - 8);
    hoverLeft.value = Math.round(
      Math.min(Math.max(pointerLeft - tooltip.offsetWidth / 2, 8), maxLeft),
    );
  });
}

function clearSeekHover(): void {
  hoverRatio.value = null;
}

function onSeekLeave(): void {
  if (!seeking.value) clearSeekHover();
}

function onSeekDown(event: PointerEvent): void {
  seeking.value = true;
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  updateSeekHover(event);
  seekFromPointer(event);
}

function onSeekMove(event: PointerEvent): void {
  updateSeekHover(event);
  if (seeking.value) seekFromPointer(event);
}

function onSeekUp(event: PointerEvent): void {
  seeking.value = false;
  if (event.pointerType === "touch") return;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const inside =
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  if (!inside) clearSeekHover();
}

function onSeekCancel(): void {
  seeking.value = false;
  clearSeekHover();
}

function onPointerMove(event: PointerEvent): void {
  // On touch, revealing is the tap's job; a stray move would fight it.
  if (mobile.value && event.pointerType === "touch") return;
  showControls();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && menu.value !== null) closeMenu();
}

/** A panel anchored to a button would drift if the player is resized. */
function onResize(): void {
  closeMenu();
}

onMounted(() => {
  syncFullscreen();
  document.addEventListener("fullscreenchange", syncFullscreen);
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("click", onDocumentClick, true);
  window.addEventListener("resize", onResize);
  if (root.value) {
    resizeObserver = new ResizeObserver(([entry]) => {
      if (entry) rootWidth.value = entry.contentRect.width;
    });
    resizeObserver.observe(root.value);
  }
  showControls();
});
onBeforeUnmount(() => {
  document.removeEventListener("fullscreenchange", syncFullscreen);
  document.removeEventListener("keydown", onKeydown);
  document.removeEventListener("click", onDocumentClick, true);
  window.removeEventListener("resize", onResize);
  resizeObserver?.disconnect();
  if (hideTimer !== null) window.clearTimeout(hideTimer);
  if (skipFlashTimer !== null) window.clearTimeout(skipFlashTimer);
  if (tapTimer !== null) window.clearTimeout(tapTimer);
});
</script>

<template>
  <div
    ref="root"
    class="absolute inset-0 z-20 flex flex-col justify-end"
    :class="{ 'cursor-none': !controlsVisible, 'touch-manipulation': mobile }"
    @pointermove="onPointerMove"
    @click="onBackgroundClick"
    @dblclick.stop="onDoubleClick"
  >
    <!-- The bar itself, over a scrim so the white glyphs stay readable. The
         touch layout covers the video but lets taps on empty space through.
         Hidden in Firefox, it stays faintly drawn instead of leaving the
         render tree. -->
    <div
      ref="bar"
      class="transition-[opacity,visibility] duration-200"
      :class="[
        controlsVisible || menu !== null
          ? 'visible opacity-100'
          : KEEP_HIDDEN_BAR_DRAWN
            ? 'opacity-[0.01]'
            : 'invisible opacity-0',
        mobile
          ? 'pointer-events-none absolute inset-0 flex flex-col justify-end px-3 pb-3'
          : 'relative px-3 pb-2 pt-8',
      ]"
      :style="
        mobile
          ? 'background: linear-gradient(to top, rgb(0 0 0 / 0.55), rgb(0 0 0 / 0) 55%)'
          : 'background: linear-gradient(to top, rgb(0 0 0 / 0.75), rgb(0 0 0 / 0))'
      "
      @click.stop
    >
      <!-- Hover hint for the shortcut buttons; same look and anchor as the
           menus so the bar reads as one system. -->
      <div
        v-if="hint && menu === null"
        ref="hintBox"
        data-testid="player-hint"
        class="pointer-events-none absolute z-10 whitespace-nowrap rounded-md border border-white/15 bg-neutral-950/95 px-2 py-1 text-xs text-neutral-100 shadow-lg backdrop-blur"
        :style="{ left: `${hintLeft}px`, bottom: `${hintBottom}px` }"
      >
        {{ hintLabel }}
      </div>

      <!-- Chapter under the cursor while hovering the timeline. -->
      <div
        v-if="menu === null && hoverChapter && hoverTime !== null"
        ref="chapterTooltip"
        data-testid="chapter-tooltip"
        role="tooltip"
        class="pointer-events-none absolute z-10 flex max-w-[min(20rem,calc(100%-1rem))] items-center gap-2 whitespace-nowrap rounded-md border border-white/15 bg-neutral-950/95 px-2 py-1 text-xs text-neutral-100 shadow-lg backdrop-blur"
        :style="{ left: `${hoverLeft}px`, bottom: `${hoverBottom}px` }"
      >
        <span class="shrink-0 font-mono tabular-nums text-white/60">
          {{ formatTime(hoverTime) }}
        </span>
        <span class="min-w-0 truncate font-medium">{{ hoverChapter.title }}</span>
      </div>

      <!-- Panel, anchored to the button that opened it. No back button:
           which button it belongs to is the position itself. -->
      <div
        v-if="menu"
        ref="panel"
        class="absolute rounded-lg border border-white/15 bg-neutral-950/95 text-sm text-neutral-100 shadow-xl backdrop-blur"
        :class="[
          panelWidth,
          menu === 'chapters'
            ? 'flex flex-col overflow-hidden'
            : mobile
              ? 'pointer-events-auto z-20 overflow-y-auto'
              : 'overflow-hidden',
          menu === 'chapters' && mobile ? 'pointer-events-auto z-20' : '',
        ]"
        :style="panelStyle"
        role="dialog"
        :aria-label="
          menu === 'settings'
            ? 'Player settings'
            : menu === 'chapters'
              ? 'Chapters'
              : 'Playback settings'
        "
      >
        <!-- Gear: the sticky playback toggles, then the audio tracks. -->
        <template v-if="menu === 'settings'">
          <div
            class="sticky top-0 z-10 flex items-center justify-between border-b border-white/10 bg-neutral-950 py-1 pl-3 pr-1"
          >
            <span class="text-xs font-medium uppercase tracking-wide text-neutral-400">
              Settings
            </span>
            <button
              type="button"
              class="flex size-7 items-center justify-center rounded-full text-neutral-300 hover:bg-white/10 hover:text-white"
              aria-label="Close player settings"
              @click="closeMenu"
            >
              <X :size="16" />
            </button>
          </div>
          <button
            v-if="mobile"
            type="button"
            class="flex w-full items-center justify-between gap-3 border-b border-white/10 px-3 py-2 text-left hover:bg-white/10"
            @click="openFromGear('quality')"
          >
            <span>Quality</span>
            <span class="text-neutral-400">{{ qualityLabel }}</span>
          </button>
          <ul class="py-1">
            <li class="flex items-center justify-between gap-3 px-3 py-2">
              <span id="mirror-label">Mirror video</span>
              <button
                type="button"
                role="switch"
                :aria-checked="mirror"
                aria-labelledby="mirror-label"
                class="relative h-5 w-9 shrink-0 rounded-full transition-colors"
                :class="mirror ? 'bg-primary' : 'bg-white/25'"
                @click="emit('mirror', !mirror)"
              >
                <span
                  class="absolute top-0.5 size-4 rounded-full bg-white transition-all"
                  :class="mirror ? 'left-[18px]' : 'left-0.5'"
                />
              </button>
            </li>
            <li class="flex items-center justify-between gap-3 px-3 py-2">
              <span id="loop-label">Loop video</span>
              <button
                type="button"
                role="switch"
                :aria-checked="loop"
                aria-labelledby="loop-label"
                class="relative h-5 w-9 shrink-0 rounded-full transition-colors"
                :class="loop ? 'bg-primary' : 'bg-white/25'"
                @click="emit('loop', !loop)"
              >
                <span
                  class="absolute top-0.5 size-4 rounded-full bg-white transition-all"
                  :class="loop ? 'left-[18px]' : 'left-0.5'"
                />
              </button>
            </li>
            <li class="flex items-center justify-between gap-3 px-3 py-2">
              <span id="autoplay-label">Autoplay</span>
              <button
                type="button"
                role="switch"
                :aria-checked="autoplay"
                aria-labelledby="autoplay-label"
                class="relative h-5 w-9 shrink-0 rounded-full transition-colors"
                :class="autoplay ? 'bg-primary' : 'bg-white/25'"
                @click="emit('autoplay', !autoplay)"
              >
                <span
                  class="absolute top-0.5 size-4 rounded-full bg-white transition-all"
                  :class="autoplay ? 'left-[18px]' : 'left-0.5'"
                />
              </button>
            </li>
          </ul>
          <div v-if="dominik" class="border-t border-white/10 pt-1">
            <p class="px-3 pt-1 text-xs font-medium uppercase tracking-wide text-neutral-400">
              Speed
            </p>
            <ul class="grid grid-cols-4 gap-1 p-2">
              <li v-for="speed in SPEEDS" :key="speed">
                <button
                  type="button"
                  class="w-full rounded-md px-1.5 py-1 text-center text-xs tabular-nums transition-colors"
                  :class="
                    playbackRate === speed
                      ? 'bg-primary/20 text-primary'
                      : 'text-neutral-200 hover:bg-white/10'
                  "
                  :aria-pressed="playbackRate === speed"
                  @click="chooseSpeed(speed)"
                >
                  {{ speedText(speed) }}
                </button>
              </li>
            </ul>
          </div>
          <div class="border-t border-white/10 pt-1">
            <p class="px-3 pt-1 text-xs font-medium uppercase tracking-wide text-neutral-400">
              Audio
            </p>
            <ul class="py-1">
              <li v-for="track in audioTracks" :key="track.id">
                <button
                  type="button"
                  class="flex w-full items-center justify-between gap-2 whitespace-nowrap px-3 py-1.5 text-left hover:bg-white/10"
                  :aria-pressed="activeAudioId === track.id"
                  @click="chooseAudio(track.id)"
                >
                  <span>{{ audioTrackLabel(track) }}</span>
                  <Check v-if="activeAudioId === track.id" :size="14" class="text-primary" />
                </button>
              </li>
            </ul>
          </div>
        </template>

        <!-- Quality -->
        <ul
          v-else-if="menu === 'quality'"
          class="py-1"
          :class="mobile ? '' : 'max-h-72 overflow-y-auto'"
        >
          <li v-for="level in qualityLevels" :key="level.height">
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-white/10"
              :aria-pressed="!autoQuality && activeQualityId === level.id"
              @click="chooseQuality(false, level.id)"
            >
              <span>{{ qualityText(level) }}</span>
              <Check
                v-if="!autoQuality && activeQualityId === level.id"
                :size="14"
                class="text-primary"
              />
            </button>
          </li>
          <li>
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 border-t border-white/10 px-3 py-1.5 text-left text-primary hover:bg-white/10"
              :aria-pressed="autoQuality"
              @click="chooseQuality(true)"
            >
              <span>{{ qualityLabel }}</span>
              <Check v-if="autoQuality" :size="14" />
            </button>
          </li>
        </ul>

        <!-- Subtitles -->
        <ul
          v-else-if="menu === 'subtitles'"
          class="py-1"
          :class="mobile ? '' : 'max-h-72 overflow-y-auto'"
        >
          <li>
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-white/10"
              :aria-pressed="activeSubtitleId === null"
              @click="chooseSubtitle(null)"
            >
              <span>Off</span>
              <Check v-if="activeSubtitleId === null" :size="14" class="text-primary" />
            </button>
          </li>
          <li v-for="track in subtitleTracks" :key="track.id">
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-white/10"
              :aria-pressed="activeSubtitleId === track.id"
              @click="chooseSubtitle(track.id)"
            >
              <span>{{ track.label }}</span>
              <Check v-if="activeSubtitleId === track.id" :size="14" class="text-primary" />
            </button>
          </li>
          <li v-if="subtitleTracks.length === 0" class="px-3 py-2 text-neutral-400">
            No subtitles available.
          </li>
        </ul>

        <!-- Volume: a vertical fader, anchored like every other panel. -->
        <div
          v-else-if="menu === 'volume'"
          class="flex flex-col items-center gap-1 px-2 py-2"
          data-testid="volume-panel"
          @wheel="onVolumeWheel($event, false)"
        >
          <span class="text-[11px] tabular-nums text-neutral-300">{{ volumePercent }}%</span>
          <div class="relative h-24 w-5">
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              class="absolute top-1/2 left-1/2 h-5 w-24 -translate-x-1/2 -translate-y-1/2 -rotate-90 cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white [&::-moz-range-track]:h-1 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-white/35 [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-white/35 [&::-webkit-slider-thumb]:mt-[-4px] [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
              :value="muted ? 0 : volume"
              aria-label="Volume"
              @input="emit('volume', Number(($event.target as HTMLInputElement).value))"
            />
          </div>
          <button
            type="button"
            class="flex size-7 items-center justify-center rounded-full hover:bg-white/15"
            :aria-label="muted ? 'Unmute' : 'Mute'"
            @click="emit('mute', !muted)"
          >
            <VolumeX v-if="muted || volume === 0" :size="16" />
            <Volume2 v-else :size="16" />
          </button>
        </div>

        <!-- Chapters: thumbnail rows when YouTube supplies stills, otherwise a
             compact timestamp list. The current chapter stays highlighted. -->
        <template v-else-if="menu === 'chapters'">
          <div
            class="flex flex-none items-center justify-between border-b border-white/10 px-3.5 py-2.5"
          >
            <span class="text-[13px] font-semibold tracking-tight">Chapters</span>
            <div class="flex items-center gap-2">
              <span class="text-[11px] text-neutral-400">
                {{ orderedChapters.length }} chapters
              </span>
              <button
                v-if="chapterFillsPlayer"
                type="button"
                class="flex size-7 items-center justify-center rounded-full text-neutral-300 hover:bg-white/10 hover:text-white"
                aria-label="Close chapters"
                @click="closeMenu"
              >
                <X :size="16" />
              </button>
            </div>
          </div>
          <div
            ref="chapterList"
            class="min-h-0 flex-1 overflow-y-auto p-1.5"
            data-testid="chapter-list"
          >
            <button
              v-for="(chapter, index) in orderedChapters"
              :key="chapter.start"
              type="button"
              class="relative flex w-full items-center rounded-md text-left transition-colors"
              :class="[
                chapterThumbnailsAvailable ? 'gap-3 p-1.5' : 'h-8 gap-3 px-3',
                index === currentChapterIndex ? 'bg-white/10' : 'hover:bg-white/10',
              ]"
              :data-chapter-active="index === currentChapterIndex ? 'true' : undefined"
              :aria-current="index === currentChapterIndex ? 'true' : undefined"
              :aria-label="`${chapter.title} at ${formatTime(chapter.start)}`"
              @click="chooseChapter(chapter)"
            >
              <span
                v-if="index === currentChapterIndex"
                class="absolute top-1/2 left-0 h-5 w-0.5 -translate-y-1/2 rounded-full bg-primary"
                aria-hidden="true"
              />
              <span
                v-if="!chapterThumbnailsAvailable"
                class="w-10 shrink-0 font-mono text-[11px] tabular-nums text-white/45"
                :class="index === currentChapterIndex ? 'text-white/80' : ''"
              >
                {{ formatTime(chapter.start) }}
              </span>
              <span
                v-if="chapterThumbnailsAvailable"
                class="relative aspect-video w-24 shrink-0 overflow-hidden rounded-md bg-white/10"
              >
                <img
                  :src="chapter.thumbnail?.url"
                  alt=""
                  loading="lazy"
                  class="h-full w-full object-cover"
                />
                <span
                  class="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent"
                  aria-hidden="true"
                />
                <span
                  class="absolute bottom-1 left-1.5 rounded bg-black/75 px-1 py-0.5 font-mono text-[10px] tabular-nums text-white"
                >
                  {{ formatTime(chapter.start) }}
                </span>
              </span>
              <span class="min-w-0 flex-1">
                <span
                  class="block text-[13px] text-white/80"
                  :class="[
                    chapterThumbnailsAvailable ? 'line-clamp-2' : 'truncate',
                    index === currentChapterIndex ? 'font-semibold text-white' : '',
                  ]"
                >
                  {{ chapter.title }}
                </span>
                <span
                  v-if="chapterThumbnailsAvailable"
                  class="mt-0.5 flex items-center gap-1.5 text-[11px]"
                  :class="index === currentChapterIndex ? 'text-primary' : 'text-white/40'"
                >
                  <span
                    v-if="index === currentChapterIndex"
                    class="inline-flex h-2.5 items-end gap-0.5"
                    aria-hidden="true"
                  >
                    <span class="h-1.5 w-0.5 rounded-full bg-current" />
                    <span class="h-2.5 w-0.5 rounded-full bg-current" />
                    <span class="h-2 w-0.5 rounded-full bg-current" />
                  </span>
                  {{ index === currentChapterIndex ? "Now playing" : chapterLengthLabel(chapter) }}
                </span>
              </span>
            </button>
          </div>
        </template>

        <!-- Speed -->
        <ul v-else class="py-1">
          <li v-for="speed in SPEEDS" :key="speed">
            <button
              type="button"
              class="block w-full whitespace-nowrap px-3 py-1.5 text-left hover:bg-white/10"
              :class="playbackRate === speed ? 'text-primary' : ''"
              :aria-pressed="playbackRate === speed"
              @click="chooseSpeed(speed)"
            >
              {{ speedText(speed) }}
            </button>
          </li>
        </ul>
      </div>

      <!-- Current chapter: the label doubles as the chapter list's trigger. -->
      <div
        v-if="showChapterLabel"
        class="flex min-w-0 items-center pb-1"
        :class="mobile ? touchTargets : ''"
      >
        <button
          type="button"
          data-testid="player-chapter"
          class="inline-flex h-7 max-w-full min-w-0 items-center gap-2 rounded-md border border-white/15 bg-black/55 px-2 text-white shadow-sm backdrop-blur-sm transition-colors hover:bg-black/75"
          :aria-expanded="menu === 'chapters'"
          aria-haspopup="dialog"
          :title="currentChapter?.title"
          @click="toggleMenu('chapters', $event.currentTarget)"
        >
          <template v-if="currentChapter">
            <span class="shrink-0 text-[10px] font-semibold tracking-wider text-white/55 uppercase">
              Chapter {{ currentChapterIndex + 1 }} of {{ orderedChapters.length }}
            </span>
            <span class="min-w-0 truncate text-[13px] font-semibold">
              {{ currentChapter.title }}
            </span>
          </template>
          <template v-else>
            <span class="text-[13px] font-semibold">Chapters</span>
            <span class="text-[11px] text-white/55">{{ orderedChapters.length }}</span>
          </template>
          <ChevronUp
            v-if="menu === 'chapters'"
            :size="14"
            class="shrink-0 text-white/70"
            aria-hidden="true"
          />
          <ChevronDown v-else :size="14" class="shrink-0 text-white/70" aria-hidden="true" />
        </button>
      </div>

      <!-- Seek track: buffered behind, played in front, pointer drag to scrub. -->
      <div
        ref="seekTrack"
        data-testid="player-seek"
        class="group relative -mx-1 h-5 cursor-pointer touch-none select-none"
        :class="mobile ? ['mb-1', touchTargets] : ''"
        @pointerdown="onSeekDown"
        @pointerenter="updateSeekHover"
        @pointermove="onSeekMove"
        @pointerup="onSeekUp"
        @pointercancel="onSeekCancel"
        @pointerleave="onSeekLeave"
      >
        <div
          ref="progressLine"
          class="absolute inset-x-1 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/25 transition-[height] group-hover:h-1.5"
          :class="{ 'h-1.5': seeking }"
        >
          <div
            class="absolute inset-y-0 left-0 bg-white/30"
            :style="{ width: `${bufferedPercent}%` }"
          />
          <div
            class="absolute inset-y-0 left-0 bg-primary"
            :style="{ width: `${playedPercent}%` }"
          />
          <div
            v-for="percent in chapterBoundaryPercents"
            :key="percent"
            data-testid="chapter-marker"
            class="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-neutral-950/95"
            :style="{ left: `${percent}%` }"
            aria-hidden="true"
          />
        </div>
        <div
          class="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary opacity-0 transition-opacity group-hover:opacity-100"
          :class="{ 'opacity-100': seeking || mobile }"
          :style="{ left: `calc(${playedPercent}% + 0px)` }"
        />
      </div>

      <div v-if="!mobile" class="flex flex-wrap items-center gap-1 gap-y-1 text-white">
        <!-- The step buttons exist only where stepping is possible: no playlist,
             or a first/last entry, leaves them out rather than greying them. -->
        <button
          v-if="hasPrevious"
          type="button"
          class="flex size-9 items-center justify-center rounded-full hover:bg-white/15"
          aria-label="Previous video"
          @click="emit('previous')"
          @mouseenter="showHint($event, 'previous')"
          @mouseleave="hideHint"
          @focus="showHint($event, 'previous')"
          @blur="hideHint"
        >
          <StepBack :size="19" />
        </button>

        <button
          type="button"
          class="flex size-10 items-center justify-center rounded-full hover:bg-white/15"
          :aria-label="paused ? 'Play' : 'Pause'"
          @click="emit('togglePlay')"
          @mouseenter="showHint($event, 'play')"
          @mouseleave="hideHint"
          @focus="showHint($event, 'play')"
          @blur="hideHint"
        >
          <Play v-if="paused" :size="22" />
          <Pause v-else :size="22" />
        </button>

        <button
          v-if="hasNext"
          type="button"
          class="flex size-9 items-center justify-center rounded-full hover:bg-white/15"
          aria-label="Next video"
          @click="emit('next')"
          @mouseenter="showHint($event, 'next')"
          @mouseleave="hideHint"
          @focus="showHint($event, 'next')"
          @blur="hideHint"
        >
          <StepForward :size="19" />
        </button>

        <span class="ml-1 select-none font-mono text-xs tabular-nums text-white/90">
          {{ formatTime(currentTime) }} / {{ formatTime(duration) }}
        </span>

        <span class="flex-1" />

        <!-- The right cluster is spaced a little wider than the transport: each
             button opens its own menu, and a roomier row keeps them from
             reading as one control. -->
        <div class="ml-auto flex items-center gap-2">
          <button
            v-if="!compact"
            type="button"
            class="rounded px-3 py-1 text-sm font-medium hover:bg-white/15"
            :aria-label="`Quality: ${qualityLabel}`"
            @click="toggleMenu('quality', $event.currentTarget)"
          >
            {{ autoQuality ? "Auto" : (activeQuality?.label ?? "Auto") }}
          </button>

          <template v-if="!compact && !dominik">
            <button
              type="button"
              class="rounded px-3 py-1 text-sm font-medium hover:bg-white/15"
              :aria-label="`Speed: ${playbackRate}×`"
              @click="toggleMenu('speed', $event.currentTarget)"
            >
              {{ speedLabel }}
            </button>

            <button
              type="button"
              class="rounded px-3 py-1 text-sm font-medium hover:bg-white/15"
              :class="activeSubtitleId !== null ? 'text-primary' : ''"
              :aria-label="`Subtitles: ${subtitleLabel}`"
              @click="toggleMenu('subtitles', $event.currentTarget)"
            >
              Subtitles
            </button>
          </template>

          <button
            v-else-if="!compact"
            type="button"
            class="flex size-9 items-center justify-center rounded-full hover:bg-white/15"
            :class="activeSubtitleId !== null ? 'text-primary' : ''"
            :aria-label="`Subtitles: ${subtitleLabel}`"
            :aria-expanded="menu === 'subtitles'"
            @click="toggleMenu('subtitles', $event.currentTarget)"
          >
            <Captions :size="19" />
          </button>

          <button
            type="button"
            class="ml-1 flex size-9 items-center justify-center rounded-full hover:bg-white/15"
            aria-label="Volume"
            :aria-expanded="menu === 'volume'"
            @click="toggleMenu('volume', $event.currentTarget)"
            @wheel="onVolumeWheel($event, true)"
          >
            <VolumeX v-if="muted || volume === 0" :size="19" />
            <Volume2 v-else :size="19" />
          </button>

          <button
            type="button"
            class="flex size-9 items-center justify-center rounded-full hover:bg-white/15"
            aria-label="Player settings"
            :aria-expanded="menu === 'settings'"
            @click="toggleMenu('settings', $event.currentTarget)"
          >
            <Settings :size="18" />
          </button>

          <button
            v-if="!compact"
            type="button"
            class="flex size-9 items-center justify-center rounded-full hover:bg-white/15"
            :class="theater ? 'text-primary' : ''"
            :aria-label="theater ? 'Exit theater mode' : 'Theater mode'"
            :aria-pressed="theater"
            @click="emit('theater')"
          >
            <RectangleHorizontal :size="18" />
          </button>

          <button
            type="button"
            class="flex size-9 items-center justify-center rounded-full hover:bg-white/15"
            :aria-label="isFullscreen ? 'Exit fullscreen' : 'Fullscreen'"
            :aria-pressed="isFullscreen"
            @click="emit('fullscreen')"
          >
            <Minimize v-if="isFullscreen" :size="18" />
            <Maximize v-else :size="18" />
          </button>
        </div>
      </div>
      <!-- Touch layout, after YouTube's phone player: the menus top right,
           play, mute and time bottom left, fullscreen bottom right. Playlist
           steps are left to the list below the player. -->
      <template v-else>
        <div class="absolute right-3 top-3 text-white" :class="[TOUCH_CHIP, touchTargets]">
          <button
            type="button"
            :class="[TOUCH_BUTTON, activeSubtitleId !== null ? 'text-primary' : '']"
            :aria-label="`Subtitles: ${subtitleLabel}`"
            :aria-expanded="menu === 'subtitles'"
            @click="toggleMenu('subtitles', $event.currentTarget)"
          >
            <Captions :size="19" />
          </button>
          <button
            type="button"
            :class="TOUCH_BUTTON"
            aria-label="Player settings"
            :aria-expanded="menu === 'settings'"
            @click="toggleMenu('settings', $event.currentTarget)"
          >
            <Settings :size="19" />
          </button>
        </div>

        <div class="flex items-center gap-1.5 text-white">
          <button
            type="button"
            :class="[TOUCH_CHIP, TOUCH_BUTTON, touchTargets]"
            :aria-label="paused ? 'Play' : 'Pause'"
            @click="emit('togglePlay')"
          >
            <Play v-if="paused" :size="19" fill="currentColor" class="translate-x-px" />
            <Pause v-else :size="19" fill="currentColor" />
          </button>

          <button
            type="button"
            :class="[TOUCH_CHIP, TOUCH_BUTTON, touchTargets]"
            :aria-label="muted || volume === 0 ? 'Unmute' : 'Mute'"
            @click="toggleMute"
            @wheel="onVolumeWheel($event, true)"
          >
            <VolumeX v-if="muted || volume === 0" :size="19" />
            <Volume2 v-else :size="19" />
          </button>

          <span
            class="select-none whitespace-nowrap px-3 text-[13px] font-medium tabular-nums"
            :class="TOUCH_CHIP"
          >
            {{ formatTime(currentTime) }} / {{ formatTime(duration) }}
          </span>

          <span class="flex-1" />

          <button
            type="button"
            :class="[TOUCH_CHIP, TOUCH_BUTTON, touchTargets]"
            :aria-label="isFullscreen ? 'Exit fullscreen' : 'Fullscreen'"
            :aria-pressed="isFullscreen"
            @click="emit('fullscreen')"
          >
            <Minimize v-if="isFullscreen" :size="19" />
            <Maximize v-else :size="19" />
          </button>
        </div>
      </template>
    </div>

    <!-- Double-tap skip feedback, at the edge of the half that was tapped. -->
    <div
      v-if="skipFlash"
      class="pointer-events-none absolute inset-y-0 z-10 flex w-1/3 items-center justify-center"
      :class="skipFlash === 'forward' ? 'right-0' : 'left-0'"
    >
      <span
        class="flex items-center gap-0.5 whitespace-nowrap rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white"
      >
        <ChevronsLeft v-if="skipFlash === 'back'" :size="18" />
        {{ SKIP_SECONDS }} seconds
        <ChevronsRight v-if="skipFlash === 'forward'" :size="18" />
      </span>
    </div>
  </div>
</template>
