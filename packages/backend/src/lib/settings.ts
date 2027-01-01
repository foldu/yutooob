import { z } from "zod";
import { SKIP_CATEGORIES, type SponsorCategory } from "./sponsorBlock/payload.js";

/**
 * The user-facing preference document.
 *
 * It is stored as JSON in `user_settings`, mirrored to `localStorage` for
 * anonymous viewers, and validated on every write and read: a client can send
 * whatever it likes, and an old row must not be able to inject an unknown
 * category or an out-of-range speed into the player.
 */
export interface UserSettings {
  sponsorBlock: {
    /** Skip segments at all. */
    enabled: boolean;
    /** Categories to skip, in canonical order. */
    categories: SponsorCategory[];
  };
  /** Defaults applied when a video starts playing. */
  player: {
    /** "auto" or a height cap, e.g. "720p". */
    quality: QualityPreference;
    /** "off", "auto" (the video's own default track) or a language code. */
    subtitles: string;
    /** "original" or a language code. */
    audio: string;
    /** Playback speed, a multiple of 0.25 between 0.25 and 2. */
    playbackRate: number;
    /** Flip the picture horizontally. */
    mirror: boolean;
    /** Loop the current video. */
    loop: boolean;
    /** Start playing as soon as the video is ready. */
    autoplay: boolean;
    autoPlaylist: boolean;
    /** Show the related videos shelf below the player. */
    relatedVideos: boolean;
    /** Player control layout: the default Dominik bar or the text-heavy bar. */
    style: PlayerStyle;
    /** Milliseconds without input before the controls hide during playback. */
    controlsHideDelayMs: number;
  };
  /** Comment presentation preferences. */
  comments: {
    /** Show timestamped comments as scrolling text over the player. */
    danmaku: boolean;
  };
}

export const QUALITY_PREFERENCES = ["auto", "1080p", "720p", "480p", "360p"] as const;
export type QualityPreference = (typeof QUALITY_PREFERENCES)[number];

export const CONTROLS_HIDE_DELAY_MS = { default: 3_000, min: 500, max: 30_000 } as const;

export const PLAYER_STYLES = ["dominik", "text-heavy"] as const;
export type PlayerStyle = (typeof PLAYER_STYLES)[number];

/** Older clients and stored rows used "standard" for the text-heavy layout. */
const playerStyleSchema = z
  .union([z.enum(PLAYER_STYLES), z.literal("standard")])
  .transform((style): PlayerStyle => (style === "standard" ? "text-heavy" : style))
  .default("dominik");

/** BCP-47-ish language tags as the manifests use them, e.g. `en`, `pt-BR`. */
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** Settings for a user who has never saved any. */
export function defaultSettings(): UserSettings {
  return {
    sponsorBlock: { enabled: true, categories: [...SKIP_CATEGORIES] },
    player: {
      quality: "auto",
      subtitles: "off",
      audio: "original",
      playbackRate: 1,
      mirror: false,
      loop: false,
      autoplay: true,
      autoPlaylist: false,
      relatedVideos: true,
      style: "dominik",
      controlsHideDelayMs: CONTROLS_HIDE_DELAY_MS.default,
    },
    comments: { danmaku: false },
  };
}

const categorySchema = z.enum([...SKIP_CATEGORIES] as [SponsorCategory, ...SponsorCategory[]]);
const languageSchema = z.string().regex(LANGUAGE_PATTERN, "Invalid language tag");

/**
 * Request schema. Every field has a default, so `{ sponsorBlock: {} }` is a
 * valid way to say "the defaults", and unknown keys are dropped rather than
 * rejected: a newer client's extra preference must not make an older server
 * fail a save.
 */
export const settingsBodySchema = z.object({
  sponsorBlock: z
    .object({
      enabled: z.boolean().default(true),
      categories: z.array(categorySchema).default([...SKIP_CATEGORIES]),
    })
    .default({ enabled: true, categories: [...SKIP_CATEGORIES] }),
  player: z
    .object({
      quality: z.enum(QUALITY_PREFERENCES).default("auto"),
      subtitles: z.union([z.literal("off"), z.literal("auto"), languageSchema]).default("off"),
      audio: z.union([z.literal("original"), languageSchema]).default("original"),
      playbackRate: z
        .number()
        .min(0.25)
        .max(2)
        .refine((rate) => Number.isInteger(rate * 4), "Playback speed must be in 0.25 steps")
        .default(1),
      mirror: z.boolean().default(false),
      loop: z.boolean().default(false),
      autoplay: z.boolean().default(true),
      autoPlaylist: z.boolean().default(false),
      relatedVideos: z.boolean().default(true),
      style: playerStyleSchema,
      controlsHideDelayMs: z
        .number()
        .int()
        .min(CONTROLS_HIDE_DELAY_MS.min)
        .max(CONTROLS_HIDE_DELAY_MS.max)
        .default(CONTROLS_HIDE_DELAY_MS.default),
    })
    .default({
      quality: "auto",
      subtitles: "off",
      audio: "original",
      playbackRate: 1,
      mirror: false,
      loop: false,
      autoplay: true,
      autoPlaylist: false,
      relatedVideos: true,
      style: "dominik",
      controlsHideDelayMs: CONTROLS_HIDE_DELAY_MS.default,
    }),
  comments: z
    .object({
      danmaku: z.boolean().default(false),
    })
    .default({ danmaku: false }),
});

/** Canonical order, deduplicated; the settings page can send any order. */
function canonicalCategories(categories: readonly SponsorCategory[]): SponsorCategory[] {
  const chosen = new Set(categories);
  return SKIP_CATEGORIES.filter((category) => chosen.has(category));
}

/** Validate untrusted settings input (a request body or stored JSON). */
export function normaliseSettings(value: unknown): UserSettings {
  const parsed = settingsBodySchema.parse(value);
  return {
    sponsorBlock: {
      enabled: parsed.sponsorBlock.enabled,
      categories: canonicalCategories(parsed.sponsorBlock.categories),
    },
    player: {
      quality: parsed.player.quality,
      subtitles: parsed.player.subtitles,
      audio: parsed.player.audio,
      playbackRate: parsed.player.playbackRate,
      mirror: parsed.player.mirror,
      loop: parsed.player.loop,
      autoplay: parsed.player.autoplay,
      autoPlaylist: parsed.player.autoPlaylist,
      relatedVideos: parsed.player.relatedVideos,
      style: parsed.player.style,
      controlsHideDelayMs: parsed.player.controlsHideDelayMs,
    },
    comments: {
      danmaku: parsed.comments.danmaku,
    },
  };
}

/** Stored JSON that no longer validates reads as defaults, never as an error. */
export function parseStoredSettings(json: string): UserSettings {
  try {
    return normaliseSettings(JSON.parse(json));
  } catch {
    return defaultSettings();
  }
}
