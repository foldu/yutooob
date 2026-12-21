import { desc, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { channelUploads, channelVideos } from "../db/schema.js";
import { createChannelRefreshQueue } from "../lib/channelRefreshQueue.js";
import { decodeHtmlEntities } from "../lib/htmlEntities.js";
import { logger } from "../lib/logger.js";
import type { NormalizedVideo } from "../lib/normalize.js";
import { getChannelFeed } from "./youtube.js";

/**
 * Cached upload lists, one channel at a time.
 *
 * A subscription feed merges every subscribed channel, so without a store it
 * costs a YouTube round trip per channel on every page load — with a hundred
 * subscriptions that is the better part of a minute the user waits on. The rows
 * live in SQLite: shared between users, kept across restarts, and merged with
 * one indexed query, so a page load reads the newest videos instead of parsing
 * every channel's page.
 */

/** Uploads confirmed upstream less than this ago are served without asking again. */
const CHANNEL_UPLOADS_TTL_MS = 15 * 60 * 1000;

/** A failed channel backs off for this long instead of retrying on every load. */
const CHANNEL_UPLOADS_ERROR_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * How many of a channel's uploads to keep. The feed is a highlights list, not
 * an archive, and one page is 24 videos: storing a channel's whole history
 * would only bloat the cache.
 */
const CHANNEL_UPLOADS_ITEMS = 30;

/** How many channels to refresh from upstream at once. */
const REFRESH_CONCURRENCY = 4;

/** SQLite binds one parameter per array entry; keep queries well under the limit. */
const QUERY_CHUNK = 400;

/** Rows written per transaction. */
const WRITE_CHUNK = 25;

export interface CachedUploads {
  /** Epoch milliseconds of the last upstream confirmation. */
  fetchedAt: number;
  videoCount: number;
  /** Why the last fetch failed, if it did. */
  error: string | null;
}

export function isUploadsFresh(cached: CachedUploads, now = Date.now()): boolean {
  const age = now - cached.fetchedAt;
  return cached.error ? age < CHANNEL_UPLOADS_ERROR_TTL_MS : age < CHANNEL_UPLOADS_TTL_MS;
}

function chunked<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function parseVideo(raw: string): NormalizedVideo | null {
  try {
    const video = JSON.parse(raw) as NormalizedVideo;
    return {
      ...video,
      title: decodeHtmlEntities(video.title),
      description: video.description === null ? null : decodeHtmlEntities(video.description),
      channel: {
        ...video.channel,
        name: decodeHtmlEntities(video.channel.name),
        handle: video.channel.handle === null ? null : decodeHtmlEntities(video.channel.handle),
      },
    };
  } catch {
    return null;
  }
}

/** Per-channel cache state for these channels. Channels with no row are unknown. */
export async function readChannelUploads(
  channelIds: string[],
): Promise<Map<string, CachedUploads>> {
  const cached = new Map<string, CachedUploads>();
  if (channelIds.length === 0) return cached;

  for (const chunk of chunked(channelIds, QUERY_CHUNK)) {
    const rows = await db
      .select()
      .from(channelUploads)
      .where(inArray(channelUploads.channelId, chunk));

    for (const row of rows) {
      const fetchedAt = Date.parse(row.fetchedAt);
      if (!Number.isFinite(fetchedAt)) continue;
      cached.set(row.channelId, { fetchedAt, videoCount: row.videoCount, error: row.error });
    }
  }

  return cached;
}

/**
 * The newest videos across these channels, straight from SQL. Only the rows the
 * caller asked for are parsed, however many channels are involved.
 */
export async function readRecentVideos(
  channelIds: string[],
  limit?: number,
): Promise<NormalizedVideo[]> {
  if (channelIds.length === 0) return [];

  const videos: NormalizedVideo[] = [];
  for (const chunk of chunked(channelIds, QUERY_CHUNK)) {
    const query = db
      .select({ payload: channelVideos.payload })
      .from(channelVideos)
      .where(inArray(channelVideos.channelId, chunk))
      .orderBy(desc(channelVideos.publishedAt), desc(channelVideos.videoId));
    const rows = limit === undefined ? await query : await query.limit(limit);

    for (const row of rows) {
      const video = parseVideo(row.payload);
      if (video) videos.push(video);
    }
  }

  videos.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
  return limit === undefined ? videos : videos.slice(0, limit);
}

/** Replace one chunk of channels: videos first, then the confirming state row. */
async function writeUploads(entries: [string, NormalizedVideo[]][]): Promise<void> {
  const fetchedAt = new Date().toISOString();

  for (const chunk of chunked(entries, WRITE_CHUNK)) {
    const channelIds = chunk.map(([channelId]) => channelId);
    const videos = chunk.flatMap(([channelId, items]) =>
      items.map((item) => ({
        channelId,
        videoId: item.id,
        publishedAt: item.publishedAt,
        payload: JSON.stringify(item),
      })),
    );

    await db.transaction(async (tx) => {
      await tx.delete(channelVideos).where(inArray(channelVideos.channelId, channelIds));
      if (videos.length > 0) {
        await tx.insert(channelVideos).values(videos).onConflictDoNothing();
      }

      await tx
        .insert(channelUploads)
        .values(
          chunk.map(([channelId, items]) => ({
            channelId,
            fetchedAt,
            videoCount: items.length,
            error: null,
          })),
        )
        .onConflictDoUpdate({
          target: channelUploads.channelId,
          set: {
            fetchedAt: sql`excluded.fetched_at`,
            videoCount: sql`excluded.video_count`,
            error: sql`excluded.error`,
          },
        });
    });
  }
}

/**
 * Remember a failed fetch without throwing away what is already stored: the
 * old videos keep the feed populated, and the backoff keeps a channel that
 * disappeared from being requested on every page load.
 */
async function recordFailures(failures: [string, string][]): Promise<void> {
  if (failures.length === 0) return;

  const fetchedAt = new Date().toISOString();
  for (const chunk of chunked(failures, 50)) {
    await db
      .insert(channelUploads)
      .values(
        chunk.map(([channelId, error]) => ({
          channelId,
          fetchedAt,
          videoCount: 0,
          error,
        })),
      )
      .onConflictDoUpdate({
        target: channelUploads.channelId,
        set: { fetchedAt: sql`excluded.fetched_at`, error: sql`excluded.error` },
      });
  }
}

async function fetchUploads(channelId: string): Promise<NormalizedVideo[] | string> {
  try {
    const feed = await getChannelFeed(channelId);
    return feed.items.slice(0, CHANNEL_UPLOADS_ITEMS);
  } catch (err) {
    logger.warn({ err, channelId }, "subscription feed: channel unavailable");
    return err instanceof Error ? err.message : String(err);
  }
}

export const refreshChannelUploads = createChannelRefreshQueue(
  REFRESH_CONCURRENCY,
  async (channelIds) => {
    const uploads = await Promise.all(channelIds.map(fetchUploads));
    const writable: [string, NormalizedVideo[]][] = [];
    const failures: [string, string][] = [];
    for (const [index, result] of uploads.entries()) {
      const channelId = channelIds[index]!;
      if (Array.isArray(result)) writable.push([channelId, result]);
      else failures.push([channelId, result]);
    }

    try {
      await writeUploads(writable);
      await recordFailures(failures);
    } catch (err) {
      logger.error({ err }, "channel uploads: could not persist refresh");
    }
  },
);

/**
 * Fill in the cache for channels that have no row yet, in the background. Called
 * after an import and at startup so the next visit to the subscriptions page is
 * a cache hit rather than a stampede.
 */
export async function warmChannelUploads(channelIds: string[]): Promise<void> {
  if (channelIds.length === 0) return;

  const cached = await readChannelUploads(channelIds);
  const missing = channelIds.filter((channelId) => !cached.has(channelId));
  if (missing.length === 0) return;

  logger.info({ channels: missing.length }, "subscription feed: warming channel uploads");
  const started = Date.now();
  await refreshChannelUploads(missing);
  logger.info(
    { channels: missing.length, ms: Date.now() - started },
    "subscription feed: warm done",
  );
}

/** Drop a channel's cache row and videos, once nobody follows it any more. */
export async function forgetChannelUploads(channelId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(channelVideos).where(inArray(channelVideos.channelId, [channelId]));
    await tx.delete(channelUploads).where(inArray(channelUploads.channelId, [channelId]));
  });
}
