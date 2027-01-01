<script setup lang="ts">
import { computed, useTemplateRef } from "vue";
import { onKeyStroke, useScroll } from "@vueuse/core";
import { useRouter } from "vue-router";
import OverlayCloseButton from "@/components/layout/OverlayCloseButton.vue";
import { useDocumentTitle } from "@/composables/useDocumentTitle";
import { useLeaveOnOutsideClick } from "@/composables/useLeaveOnOutsideClick";
import { useToast } from "@/composables/useToast";
import { leavePage } from "@/lib/navigation";
import { SEGMENT_CATEGORIES } from "@/lib/sponsorBlock";
import {
  CONTROLS_HIDE_DELAY_MS,
  PLAYBACK_SPEEDS,
  QUALITY_PREFERENCES,
  SETTINGS_LANGUAGES,
} from "@/lib/settings";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";

const router = useRouter();
const settings = useSettingsStore();
const auth = useAuthStore();
const toast = useToast();
const content = useTemplateRef<HTMLElement>("content");
const scroller = useTemplateRef<HTMLElement>("scroller");
const { y: scrollY } = useScroll(scroller);
const scrolled = computed(() => scrollY.value > 0);

useDocumentTitle("Settings");
useLeaveOnOutsideClick(content);
onKeyStroke("Escape", (event) => {
  if (!event.defaultPrevented && !event.isComposing && !event.repeat) leavePage(router);
});

const sponsorBlock = computed(() => settings.sponsorBlock);
const player = computed(() => settings.player);
const comments = computed(() => settings.comments);

const scrollbarClass = [
  "min-h-0 flex-1 overflow-y-auto overscroll-contain",
  "pl-4 pr-4 pt-5 pb-[max(2rem,env(safe-area-inset-bottom))] sm:pl-7 sm:pr-7 sm:pt-6 sm:pb-10 lg:pl-8 lg:pr-8",
  "[scrollbar-width:thin]",
  "[scrollbar-color:color-mix(in_oklch,var(--muted-foreground)_35%,transparent)_transparent]",
  "[&::-webkit-scrollbar]:w-2.5 [&::-webkit-scrollbar]:bg-transparent",
  "[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-[3px] [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-clip-content",
  "[&::-webkit-scrollbar-thumb]:bg-[color-mix(in_oklch,var(--muted-foreground)_35%,transparent)]",
].join(" ");

const selectClass =
  "mt-2.5 h-11 w-full rounded-xl border border-input bg-background pl-3 pr-9 text-sm text-foreground transition-colors focus:border-ring focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 sm:mt-0 sm:h-9 sm:w-64 sm:shrink-0 sm:rounded-lg lg:mt-2.5 lg:h-10 lg:w-full";

const rowClass = "px-4 py-3.5 sm:px-5 sm:py-4";

/** Run a preference write, reporting a failure instead of silently reverting. */
async function persist(change: () => Promise<void>): Promise<void> {
  try {
    await change();
  } catch (error: any) {
    toast.show(error?.message ?? "Could not save your settings", "error");
  }
}

function toggleSponsorBlock(enabled: boolean): void {
  void persist(() => settings.setSponsorBlockEnabled(enabled));
}

function toggleCategory(category: string, enabled: boolean): void {
  void persist(() => settings.setCategoryEnabled(category, enabled));
}

function selectValue(event: Event): string {
  return (event.target as HTMLSelectElement).value;
}

function setDefaultQuality(event: Event): void {
  void persist(() => settings.setPlayerDefault("quality", selectValue(event)));
}

function setDefaultSubtitles(event: Event): void {
  void persist(() => settings.setPlayerDefault("subtitles", selectValue(event)));
}

function setDefaultAudio(event: Event): void {
  void persist(() => settings.setPlayerDefault("audio", selectValue(event)));
}

function setDefaultSpeed(event: Event): void {
  const rate = Number(selectValue(event));
  void persist(() => settings.setPlayerDefault("playbackRate", rate));
}

function setPlayerStyle(event: Event): void {
  const style = selectValue(event) === "text-heavy" ? "text-heavy" : "dominik";
  void persist(() => settings.setPlayerDefault("style", style));
}

function setControlsHideDelay(event: Event): void {
  const input = event.target as HTMLInputElement;
  const { min, max } = CONTROLS_HIDE_DELAY_MS;
  const delay = Math.min(max, Math.max(min, Math.round(input.valueAsNumber)));
  if (!Number.isFinite(delay)) {
    input.value = String(player.value.controlsHideDelayMs);
    return;
  }
  input.value = String(delay);
  void persist(() => settings.setPlayerDefault("controlsHideDelayMs", delay));
}

function setAutoPlaylist(enabled: boolean): void {
  void persist(() => settings.setPlayerDefault("autoPlaylist", enabled));
}

function setShowRelatedVideos(enabled: boolean): void {
  void persist(() => settings.setPlayerDefault("relatedVideos", enabled));
}

function toggleDanmaku(enabled: boolean): void {
  void persist(() => settings.setDanmakuEnabled(enabled));
}
</script>

<template>
  <div
    class="fixed inset-0 z-[60] overflow-hidden bg-black/50 backdrop-blur-sm sm:top-16 sm:z-40 sm:p-6"
    data-testid="settings-backdrop"
  >
    <div class="flex h-full w-full items-stretch justify-center sm:items-center">
      <div
        ref="content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        class="relative flex h-full w-full flex-col overflow-hidden bg-background sm:max-h-[43rem] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-border sm:shadow-2xl lg:max-h-[48rem] lg:max-w-5xl"
      >
        <OverlayCloseButton />

        <header
          class="relative z-10 shrink-0 border-b transition-[box-shadow,border-color] duration-200 pb-4 pl-5 pr-14 pt-5 sm:pb-5 sm:pl-7 sm:pr-16 sm:pt-6 lg:pl-8"
          :class="
            scrolled
              ? 'border-foreground/15 shadow-[0_1px_0_color-mix(in_oklab,var(--foreground)_15%,transparent),0_6px_12px_-6px_rgb(0_0_0/0.15)] dark:shadow-[0_1px_0_color-mix(in_oklab,var(--foreground)_15%,transparent),0_6px_12px_-6px_rgb(0_0_0/0.6)]'
              : 'border-border/70'
          "
        >
          <h1 id="settings-title" class="text-xl font-semibold tracking-tight sm:text-2xl">
            Settings
          </h1>
          <p class="mt-1 text-[13px] leading-5 text-muted-foreground sm:text-sm">
            <template v-if="auth.local">Saved on this device.</template>
            <template v-else-if="auth.isAuthenticated">
              Saved to your account, so these settings follow you to every device you sign in on.
            </template>
            <template v-else>
              Saved in this browser.
              <button
                type="button"
                class="rounded-sm font-medium text-foreground underline decoration-muted-foreground/70 underline-offset-2 transition-colors hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
                @click="auth.login()"
              >
                Sign in
              </button>
              to keep these settings across devices.
            </template>
          </p>
        </header>

        <div ref="scroller" :class="scrollbarClass">
          <div
            class="grid gap-y-9 sm:gap-y-10 lg:grid-cols-2 lg:items-start lg:gap-x-10 lg:gap-y-9"
          >
            <section class="lg:col-start-1 lg:row-start-1">
              <h2 class="text-lg font-semibold tracking-tight text-foreground">SponsorBlock</h2>
              <p class="mt-1.5 text-sm leading-6 text-muted-foreground">
                Skip sponsor reads and other segments from the crowd-sourced
                <a
                  href="https://sponsor.ajay.app"
                  target="_blank"
                  rel="noreferrer noopener"
                  class="rounded-sm font-medium text-foreground underline decoration-muted-foreground/70 underline-offset-2 transition-colors hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
                  >SponsorBlock</a
                >
                map. Fetched by this server, never your browser.
              </p>

              <div class="mt-4 overflow-hidden rounded-2xl border border-border bg-card/40">
                <div class="flex items-center justify-between gap-4" :class="rowClass">
                  <div class="min-w-0">
                    <label
                      for="sponsorblock-enabled"
                      class="block cursor-pointer text-sm font-medium leading-5"
                    >
                      Skip segments
                    </label>
                    <p class="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      Skip the categories selected below.
                    </p>
                  </div>
                  <input
                    id="sponsorblock-enabled"
                    type="checkbox"
                    class="switch"
                    :checked="sponsorBlock.enabled"
                    aria-label="Skip SponsorBlock segments"
                    @change="toggleSponsorBlock(($event.target as HTMLInputElement).checked)"
                  />
                </div>

                <fieldset
                  class="min-w-0 divide-y divide-border border-t border-border"
                  :disabled="!sponsorBlock.enabled"
                >
                  <legend class="sr-only">Categories to skip</legend>
                  <label
                    v-for="category in SEGMENT_CATEGORIES"
                    :key="category.id"
                    class="flex items-center justify-between gap-4 transition-opacity"
                    :class="[
                      rowClass,
                      !sponsorBlock.enabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer',
                    ]"
                  >
                    <span class="min-w-0">
                      <span class="block text-sm font-medium leading-5">{{ category.label }}</span>
                      <span class="mt-0.5 block text-[13px] leading-5 text-muted-foreground">{{
                        category.description
                      }}</span>
                    </span>
                    <input
                      type="checkbox"
                      class="switch"
                      :checked="sponsorBlock.categories.includes(category.id)"
                      :disabled="!sponsorBlock.enabled"
                      @change="
                        toggleCategory(category.id, ($event.target as HTMLInputElement).checked)
                      "
                    />
                  </label>
                </fieldset>

                <p
                  v-if="!sponsorBlock.enabled"
                  class="border-t border-border px-4 py-3 text-[13px] leading-5 text-muted-foreground sm:px-5 sm:py-3.5"
                >
                  Segments are not skipped at all while this is off.
                </p>
              </div>
            </section>

            <section class="lg:col-start-2 lg:row-span-2 lg:row-start-1">
              <h2 class="text-lg font-semibold tracking-tight text-foreground">Playback</h2>
              <p class="mt-1.5 text-sm leading-6 text-muted-foreground">
                Defaults applied when a video starts. The menu inside the player changes only the
                video you are watching.
              </p>

              <div
                class="mt-4 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card/40"
              >
                <div
                  :class="rowClass"
                  class="sm:flex sm:items-center sm:justify-between sm:gap-6 lg:block"
                >
                  <div class="min-w-0 max-w-prose">
                    <label for="player-quality" class="block text-sm font-medium leading-5">
                      Default quality
                    </label>
                    <p class="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      A ceiling for the automatic quality; the video can still drop lower.
                    </p>
                  </div>
                  <select
                    id="player-quality"
                    :class="selectClass"
                    :value="player.quality"
                    @change="setDefaultQuality"
                  >
                    <option value="auto">Auto</option>
                    <option
                      v-for="quality in QUALITY_PREFERENCES.slice(1)"
                      :key="quality"
                      :value="quality"
                    >
                      {{ quality }}
                    </option>
                  </select>
                </div>

                <div
                  :class="rowClass"
                  class="sm:flex sm:items-center sm:justify-between sm:gap-6 lg:block"
                >
                  <div class="min-w-0 max-w-prose">
                    <label for="player-speed" class="block text-sm font-medium leading-5">
                      Default speed
                    </label>
                    <p class="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      In 0.25 steps; the player menu can change it per video.
                    </p>
                  </div>
                  <select
                    id="player-speed"
                    :class="selectClass"
                    :value="player.playbackRate"
                    @change="setDefaultSpeed"
                  >
                    <option v-for="speed in PLAYBACK_SPEEDS" :key="speed" :value="speed">
                      {{ speed }}×
                    </option>
                  </select>
                </div>

                <div
                  :class="rowClass"
                  class="sm:flex sm:items-center sm:justify-between sm:gap-6 lg:block"
                >
                  <div class="min-w-0 max-w-prose">
                    <label for="player-subtitles" class="block text-sm font-medium leading-5">
                      Default subtitles
                    </label>
                    <p class="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      A language is shown when the video has it; otherwise subtitles stay off.
                    </p>
                  </div>
                  <select
                    id="player-subtitles"
                    :class="selectClass"
                    :value="player.subtitles"
                    @change="setDefaultSubtitles"
                  >
                    <option value="off">Off</option>
                    <option value="auto">Automatic (the video's own track)</option>
                    <option
                      v-for="language in SETTINGS_LANGUAGES"
                      :key="language.code"
                      :value="language.code"
                    >
                      {{ language.label }}
                    </option>
                  </select>
                </div>

                <div
                  :class="rowClass"
                  class="sm:flex sm:items-center sm:justify-between sm:gap-6 lg:block"
                >
                  <div class="min-w-0 max-w-prose">
                    <label for="player-audio" class="block text-sm font-medium leading-5">
                      Default audio
                    </label>
                    <p class="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      A language is chosen when the video offers it; otherwise its original audio
                      plays.
                    </p>
                  </div>
                  <select
                    id="player-audio"
                    :class="selectClass"
                    :value="player.audio"
                    @change="setDefaultAudio"
                  >
                    <option value="original">Original audio</option>
                    <option
                      v-for="language in SETTINGS_LANGUAGES"
                      :key="language.code"
                      :value="language.code"
                    >
                      {{ language.label }}
                    </option>
                  </select>
                </div>

                <div
                  :class="rowClass"
                  class="sm:flex sm:items-center sm:justify-between sm:gap-6 lg:block"
                >
                  <div class="min-w-0 max-w-prose">
                    <label for="player-style" class="block text-sm font-medium leading-5">
                      Player style
                    </label>
                    <p class="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      Dominik is the default: speed moves into the gear menu, subtitles become an
                      icon, and the scroll wheel changes the volume. Text heavy keeps separate Speed
                      and Subtitles labels.
                    </p>
                  </div>
                  <select
                    id="player-style"
                    :class="selectClass"
                    :value="player.style"
                    @change="setPlayerStyle"
                  >
                    <option value="dominik">Dominik</option>
                    <option value="text-heavy">Text heavy</option>
                  </select>
                </div>

                <div
                  :class="rowClass"
                  class="sm:flex sm:items-center sm:justify-between sm:gap-6 lg:block"
                >
                  <div class="min-w-0 max-w-prose">
                    <label for="player-hide-delay" class="block text-sm font-medium leading-5">
                      Hide controls after (ms)
                    </label>
                    <p class="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      How long the controls stay up without mouse or touch input while a video
                      plays. Between {{ CONTROLS_HIDE_DELAY_MS.min }} and
                      {{ CONTROLS_HIDE_DELAY_MS.max }}.
                    </p>
                  </div>
                  <input
                    id="player-hide-delay"
                    type="number"
                    inputmode="numeric"
                    :class="selectClass"
                    class="pr-3"
                    :min="CONTROLS_HIDE_DELAY_MS.min"
                    :max="CONTROLS_HIDE_DELAY_MS.max"
                    step="100"
                    :value="player.controlsHideDelayMs"
                    @change="setControlsHideDelay"
                  />
                </div>

                <div class="flex items-center justify-between gap-4" :class="rowClass">
                  <div class="min-w-0 max-w-prose">
                    <label
                      for="player-auto-playlist"
                      class="block cursor-pointer text-sm font-medium leading-5"
                    >
                      Automatic channel playlists
                    </label>
                    <p
                      id="player-auto-playlist-description"
                      class="mt-0.5 text-[13px] leading-5 text-muted-foreground"
                    >
                      Queue other videos from the same channel when you open a video.
                    </p>
                  </div>
                  <input
                    id="player-auto-playlist"
                    type="checkbox"
                    class="switch"
                    aria-describedby="player-auto-playlist-description"
                    :checked="player.autoPlaylist"
                    @change="setAutoPlaylist(($event.target as HTMLInputElement).checked)"
                  />
                </div>

                <div class="flex items-center justify-between gap-4" :class="rowClass">
                  <div class="min-w-0 max-w-prose">
                    <label
                      for="player-related-videos"
                      class="block cursor-pointer text-sm font-medium leading-5"
                    >
                      Show related videos
                    </label>
                    <p
                      id="player-related-videos-description"
                      class="mt-0.5 text-[13px] leading-5 text-muted-foreground"
                    >
                      Display the related videos shelf below the player.
                    </p>
                  </div>
                  <input
                    id="player-related-videos"
                    type="checkbox"
                    class="switch"
                    aria-describedby="player-related-videos-description"
                    :checked="player.relatedVideos"
                    @change="setShowRelatedVideos(($event.target as HTMLInputElement).checked)"
                  />
                </div>
              </div>
            </section>

            <section class="lg:col-start-1 lg:row-start-2">
              <h2 class="text-lg font-semibold tracking-tight text-foreground">Comments</h2>
              <p class="mt-1.5 text-sm leading-6 text-muted-foreground">
                Show comments that start with a timestamp, such as
                <code class="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">1:23 text</code>,
                as scrolling danmaku over the video. The comment list then also gets a Timestamped
                only filter.
              </p>

              <div class="mt-4 overflow-hidden rounded-2xl border border-border bg-card/40">
                <div class="flex items-center justify-between gap-4" :class="rowClass">
                  <div class="min-w-0 max-w-prose">
                    <label
                      for="comments-danmaku"
                      class="block cursor-pointer text-sm font-medium leading-5"
                    >
                      Show timestamped comments as danmaku
                    </label>
                    <p
                      id="comments-danmaku-description"
                      class="mt-0.5 text-[13px] leading-5 text-muted-foreground"
                    >
                      Off by default. Only comments loaded in the comment list are used.
                    </p>
                  </div>
                  <input
                    id="comments-danmaku"
                    type="checkbox"
                    class="switch"
                    aria-describedby="comments-danmaku-description"
                    :checked="comments.danmaku"
                    @change="toggleDanmaku(($event.target as HTMLInputElement).checked)"
                  />
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.switch {
  position: relative;
  flex-shrink: 0;
  appearance: none;
  -webkit-appearance: none;
  width: 2.5rem;
  height: 1.5rem;
  margin: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 9999px;
  background-color: var(--muted);
  background-image: none;
  cursor: pointer;
  transition:
    background-color 150ms ease,
    border-color 150ms ease;
}

.switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 9999px;
  background-color: var(--muted-foreground);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
  transform: translateX(0);
  transition:
    transform 150ms ease,
    background-color 150ms ease;
}

.switch:checked {
  border-color: var(--primary);
  background-color: var(--primary);
}

.switch:checked::after {
  background-color: var(--primary-foreground);
  transform: translateX(1rem);
}

.switch:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.switch:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .switch,
  .switch::after {
    transition-duration: 0.01ms;
  }
}
</style>
