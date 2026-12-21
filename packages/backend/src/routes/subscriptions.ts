import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { HttpError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import type { NormalizedVideo } from "../lib/normalize.js";
import { requireAuth, type AppEnv } from "../middleware/auth.js";
import {
  forgetChannelUploads,
  isUploadsFresh,
  readChannelUploads,
  readRecentVideos,
  refreshChannelUploads,
  warmChannelUploads,
} from "../services/channelUploads.js";
import {
  buildSubscriptionsOpml,
  OpmlParseError,
  OPML_MAX_BYTES,
  OPML_MAX_ENTRIES,
  parseSubscriptionsOpml,
} from "../services/opml.js";
import {
  addSubscription,
  addSubscriptions,
  isChannelFollowed,
  listSubscriptions,
  removeSubscription,
  type SubscriptionView,
} from "../services/subscriptions.js";

/** Videos per feed page. */
const FEED_PAGE_SIZE = 24;
/**
 * A cold import can have a hundred channels to fetch. Rather than block the
 * first page for the whole fetch, wait this long, answer with what has landed,
 * and let the client ask again (`refreshing: true`) while the rest arrives.
 */
const COLD_PARTIAL_WAIT_MS = 1500;
/** Below this many missing channels a first load simply waits; the fetch is quick. */
const COLD_PARTIAL_MIN_CHANNELS = 24;
/**
 * The feed is an offset into the cached ordering rather than a YouTube
 * continuation. It is opaque to the client and unsigned: tampering can only
 * produce a page of the same public feed.
 */
function encodeOffset(offset: number): string {
  return Buffer.from(`offset:${offset}`).toString("base64url");
}

function decodeOffset(cursor: string | undefined): number {
  if (!cursor) return 0;
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const match = /^offset:(\d+)$/.exec(raw);
  return match ? Number(match[1]) : -1;
}

/**
 * Merge every subscribed channel's recent uploads, newest first.
 *
 * The uploads come from the persisted per-channel cache, so a warm list is two
 * queries: one for cache state, one for the newest videos across the channels.
 * Channels that were never fetched block on a single refresh (there is nothing
 * to show for them); channels that are merely stale are refreshed in the
 * background and the page renders from what is already stored.
 */
interface FeedSnapshot {
  items: NormalizedVideo[];
  /** More channels are still being fetched; ask again shortly for the rest. */
  refreshing: boolean;
}

async function collectRecent(subs: SubscriptionView[]): Promise<FeedSnapshot> {
  const channelIds = subs.map((sub) => sub.channelId);
  if (channelIds.length === 0) return { items: [], refreshing: false };

  const cached = await readChannelUploads(channelIds);
  const now = Date.now();

  const missing = channelIds.filter((channelId) => !cached.has(channelId));
  let refreshing = false;
  if (missing.length > COLD_PARTIAL_MIN_CHANNELS) {
    // A big cold list: start the fetch, wait a moment, then answer with what is
    // already stored instead of keeping the page blank for the whole sweep.
    const refresh = refreshChannelUploads(missing).catch((err) => {
      logger.warn({ err }, "subscription feed: cold refresh failed");
    });
    refreshing = !(await Promise.race([
      refresh.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), COLD_PARTIAL_WAIT_MS)),
    ]));
  } else if (missing.length > 0) {
    await refreshChannelUploads(missing);
  }

  const stale = channelIds.filter((channelId) => {
    const entry = cached.get(channelId);
    return entry !== undefined && !isUploadsFresh(entry, now);
  });
  if (stale.length > 0) {
    // Stale-while-revalidate: the page renders from what is stored and the
    // refresh lands in time for the next visit.
    void refreshChannelUploads(stale).catch((err) =>
      logger.warn({ err, channels: stale.length }, "subscription feed: background refresh failed"),
    );
  }

  return { items: await readRecentVideos(channelIds), refreshing };
}

const subscribeSchema = z.object({
  channelId: z.string().min(1),
  channelName: z.string().min(1),
  channelThumbnail: z.string().url().nullish(),
});

const subscriptions = new Hono<AppEnv>();

subscriptions.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.code, message: err.message }, err.status);
  }
  logger.error({ err }, "subscriptions request failed");
  return c.json({ error: "Internal Server Error", message: "Something went wrong" }, 500);
});

subscriptions.use("*", requireAuth);

// GET /api/subscriptions — subscribed channels, newest first.
subscriptions.get("/", async (c) => {
  return c.json({ channels: await listSubscriptions(c.get("userId")) });
});

// POST /api/subscriptions — subscribe to a channel.
subscriptions.post("/", zValidator("json", subscribeSchema), async (c) => {
  const body = c.req.valid("json");
  const { created, subscription } = await addSubscription(c.get("userId"), body);

  if (!created) {
    throw new HttpError(
      409,
      "AlreadySubscribed",
      `Already subscribed to ${subscription.channelName}`,
    );
  }

  // Fetch the new channel's uploads now, so the feed does not pay for it later.
  void warmChannelUploads([body.channelId]).catch((err) =>
    logger.warn({ err, channelId: body.channelId }, "subscription feed: warm failed"),
  );

  return c.json(subscription, 201);
});

// DELETE /api/subscriptions/:channelId
subscriptions.delete("/:channelId", async (c) => {
  const channelId = c.req.param("channelId");
  const removed = await removeSubscription(c.get("userId"), channelId);
  if (!removed) {
    throw new HttpError(404, "NotFound", "Subscription not found");
  }

  // The cache row is shared, so it only goes when nobody follows the channel.
  if (!(await isChannelFollowed(channelId))) {
    await forgetChannelUploads(channelId).catch((err) =>
      logger.warn({ err, channelId }, "channel uploads: could not drop unused row"),
    );
  }

  return c.body(null, 204);
});

// GET /api/subscriptions/opml — the subscription list as an OPML document.
subscriptions.get("/opml", async (c) => {
  const channels = await listSubscriptions(c.get("userId"));
  const opml = buildSubscriptionsOpml(channels);

  c.header("Content-Type", "text/x-opml; charset=utf-8");
  c.header("Content-Disposition", 'attachment; filename="yutooob-subscriptions.opml"');
  return c.body(opml);
});

// POST /api/subscriptions/opml — import channels from an OPML document.
subscriptions.post("/opml", async (c) => {
  const declaredLength = Number(c.req.header("content-length") ?? 0);
  if (declaredLength > OPML_MAX_BYTES) {
    throw new HttpError(413, "PayloadTooLarge", "OPML document is too large (max 1 MB)");
  }

  const document = await c.req.text();
  if (Buffer.byteLength(document, "utf8") > OPML_MAX_BYTES) {
    throw new HttpError(413, "PayloadTooLarge", "OPML document is too large (max 1 MB)");
  }

  let parsed;
  try {
    parsed = parseSubscriptionsOpml(document);
  } catch (err) {
    if (err instanceof OpmlParseError) {
      throw new HttpError(400, "InvalidOpml", err.message);
    }
    throw err;
  }

  if (parsed.entries.length > OPML_MAX_ENTRIES) {
    throw new HttpError(
      400,
      "TooManyChannels",
      `OPML lists too many channels (max ${OPML_MAX_ENTRIES})`,
    );
  }

  const userId = c.get("userId");
  const { imported, skipped } = await addSubscriptions(
    userId,
    parsed.entries.map((entry) => ({
      channelId: entry.channelId,
      channelName: entry.name,
      channelThumbnail: null,
    })),
  );

  logger.info(
    { userId, imported, skipped, invalid: parsed.invalid },
    "subscriptions: imported OPML",
  );

  // A large import would otherwise leave the first feed load fetching every
  // channel; start that work now, while the user is still reading the toast.
  void warmChannelUploads(parsed.entries.map((entry) => entry.channelId)).catch((err) =>
    logger.warn({ err }, "subscription feed: warm after import failed"),
  );

  return c.json({
    imported,
    skipped,
    invalid: parsed.invalid,
    total: parsed.entries.length,
  });
});

// GET /api/subscriptions/feed?continuation=...
subscriptions.get(
  "/feed",
  zValidator("query", z.object({ continuation: z.string().min(1).optional() })),
  async (c) => {
    const { continuation } = c.req.valid("query");
    const offset = decodeOffset(continuation);
    if (offset < 0) {
      throw new HttpError(400, "InvalidCursor", "Cursor is not valid");
    }

    const merged = await collectRecent(await listSubscriptions(c.get("userId")));
    const items = merged.items.slice(offset, offset + FEED_PAGE_SIZE);
    const nextOffset = offset + items.length;

    return c.json({
      items,
      continuation: nextOffset < merged.items.length ? encodeOffset(nextOffset) : null,
      estimatedResults: merged.items.length,
      refreshing: merged.refreshing,
    });
  },
);

export { subscriptions };
