# Yutooob — Design Document

> Alternative YouTube frontend using YouTube.js, Vue 3, Tailwind CSS 4, VueUse, and shadcn-vue.

---

## 1. Project Overview

**Yutooob** is a self-hosted alternative frontend for YouTube. It consists of:

- A **TypeScript backend** that acts as a YouTube proxy (required for YouTube.js browser usage), manages user accounts, and handles channel subscriptions.
- A **TypeScript frontend** built with Vue 3 + Vite, styled with Tailwind CSS 4 + shadcn-vue, using VueUse for composable utilities.

Inspiration: [kira](https://github.com/LuanRT/kira) — the official YouTube.js demo frontend.
Its SABR player was the starting point for our `ShakaPlayerAdapter`; see
§14 for provenance and licensing.

### Core Features

| Feature | Description |
|---|---|
| YouTube proxy | CORS bypass so the browser can reach InnerTube and googlevideo CDN endpoints |
| Video browsing | Search, channel pages, playlists, subscription feed |
| Video playback | SABR/UMP streaming via googlevideo + Shaka Player, proxied through the backend |
| User accounts | Authelia SSO (OIDC authorization code + PKCE) |
| Channel subscriptions | Subscribe/unsubscribe to channels; the signed-in landing page; OPML import/export |
| Dark mode | Via Tailwind CSS 4 `dark:` variant + VueUse `useDark` |

---

## 2. Repository Structure

```
yutooob/
├── docs/
│   ├── DESIGN.md              ← this document
│   ├── NOTICE.md              ← third-party attribution
│   └── screenshot-dark.png
├── package.json               ← root workspace config (pnpm workspaces)
├── pnpm-workspace.yaml        ← pnpm workspace definition
├── tsconfig.base.json         ← shared TypeScript settings
│
├── packages/
│   ├── backend/               ← backend server
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── openapi.yaml         ← OpenAPI 3.1 specification
│   │   ├── src/
│   │   │   ├── index.ts           ← entry point (Hono or Express server)
│   │   │   ├── config.ts          ← env / config loading
│   │   │   ├── db/
│   │   │   │   ├── schema.ts      ← Drizzle ORM schema
│   │   │   │   ├── migrations/    ← SQL migration files
│   │   │   │   └── index.ts       ← db connection + client
│   │   │   ├── routes/
│   │   │   │   ├── auth.ts        ← /api/auth/*
│   │   │   │   ├── subscriptions.ts ← /api/subscriptions/*
│   │   │   │   ├── youtube.ts     ← /api/youtube/* (curated YouTube data)
│   │   │   │   ├── sponsorblock.ts ← /api/sponsorblock/* (cached segments)
│   │   │   │   ├── settings.ts    ← /api/settings/* (account preferences)
│   │   │   │   └── proxy.ts       ← /api/proxy/* (CORS bypass)
│   │   │   ├── services/
│   │   │   │   ├── youtube.ts     ← YouTube.js session management
│   │   │   │   ├── sponsorBlock.ts ← cache + upstream fetch + request budget
│   │   │   │   ├── settings.ts    ← validated per-user preference document
│   │   │   │   └── feed.ts        ← subscription feed builder
│   │   │   ├── middleware/
│   │   │   │   └── auth.ts        ← session-cookie middleware
│   │   │   └── lib/
│   │   │       ├── oidc.ts        ← Authelia discovery, PKCE, callback
│   │   │       ├── session.ts     ← session + login-state cookies
│   │   │       ├── settings.ts     ← preference schema, defaults, validation
│   │   │       └── sponsorBlock/   ← payload, cache-band and token-bucket logic
│   │   └── drizzle.config.ts
│   │
│   └── frontend/              ← Vue 3 SPA
│       ├── package.json
│       ├── tsconfig.json
│       ├── vite.config.ts
│       ├── index.html
│       ├── components.json     ← shadcn-vue config
│       ├── src/
│       │   ├── main.ts
│       │   ├── App.vue
│       │   ├── style.css       ← @import "tailwindcss"
│       │   ├── router/
│       │   │   └── index.ts    ← Vue Router routes
│       │   ├── stores/         ← Pinia stores
│       │   │   ├── auth.ts
│       │   │   ├── settings.ts  ← local vs account preference storage
│       │   │   ├── subscriptions.ts
│       │   │   └── player.ts
│       │   ├── composables/    ← VueUse + custom composables
│       │   │   ├── useApi.ts
│       │   │   ├── useInfiniteScroll.ts
│       │   │   ├── useSponsorBlock.ts ← skip decisions for the current video
│       │   │   └── useYoutubePlayer.ts
│       │   ├── streaming/      ← SABR player adapter bridge
│       │   │   ├── ShakaPlayerAdapter.ts
│       │   │   └── sabrSegments.ts
│       │   ├── components/
│       │   │   ├── ui/         ← shadcn-vue components (auto-generated)
│       │   │   ├── layout/
│       │   │   │   ├── Navbar.vue
│       │   │   │   └── PageLayout.vue
│       │   │   ├── video/
│       │   │   │   ├── VideoCard.vue
│       │   │   │   ├── VideoGrid.vue
│       │   │   │   ├── VideoDescription.vue
│       │   │   │   ├── CommentSection.vue
│       │   │   │   ├── CommentItem.vue
│       │   │   │   ├── ShortCard.vue
│       │   │   │   └── VideoPlayer.vue
│       │   │   ├── channel/
│       │   │   │   ├── ChannelHeader.vue
│       │   │   │   ├── ChannelVideosTab.vue
│       │   │   │   ├── ChannelShortsTab.vue
│       │   │   │   ├── ChannelPlaylistsTab.vue
│       │   │   │   ├── ChannelPlaylistShelf.vue
│       │   │   │   ├── PlaylistCard.vue
│       │   │   │   └── SubscribeButton.vue
│       │   ├── pages/
│       │   │   ├── SearchPage.vue
│       │   │   ├── WatchPage.vue
│       │   │   ├── ChannelPage.vue
│       │   │   ├── PlaylistPage.vue
│       │   │   ├── SubscriptionsPage.vue
│       │   │   ├── ChannelsPage.vue
│       │   │   ├── SettingsPage.vue
│       │   │   └── AboutPage.vue
│       │   ├── lib/
│       │   │   ├── api.ts          ← typed fetch wrapper
│       │   │   ├── settings.ts      ← preference shape, defaults, localStorage
│       │   │   ├── sponsorBlock.ts ← pure skip-selection rules
│       │   │   └── utils.ts        ← formatting helpers (duration, views, etc.)
│       │   └── types/
│       │       └── index.ts        ← shared TypeScript types
│       └── public/
│           ├── favicon.svg         ← brand mark (see §5.7)
│           ├── favicon-32.png      ← raster fallback for Safari
│           └── apple-touch-icon.png
```

The tree above is the target layout. `packages/` currently holds `backend`,
`frontend` and `dev-idp`; the player store is still a sketch, the rest of the
tree is written.

---

## 3. Technology Stack

### Backend

| Technology | Version | Purpose |
|---|---|---|
| **TypeScript** | 5.x | Language |
| **Hono** | 4.x | HTTP framework (lightweight, fast, great TypeScript support) |
| **YouTube.js** | ^18.3 | InnerTube client — search, video info, channels |
| **Drizzle ORM** | ^0.45 | Type-safe SQL ORM (via `drizzle-orm/libsql`) |
| **@libsql/client** | ^0.18 | SQLite/Turso driver — local file for dev, Turso Cloud in production |
| **openid-client** | ^6.8 | OIDC client — discovery, PKCE, code exchange, ID token validation |
| **hono/jwt** | (hono) | Signs the session and login-state cookies |
| **zod** | latest | Request/response validation |
| **pino** | ^10 | Structured JSON logger (pretty-printed in dev) |
| **Bun** | 1.4+ | HTTP runtime and TypeScript execution (dev + production) |

**Why Hono over Express/Fastify?** Hono is lighter, has built-in Zod integration via `@hono/zod-validator`, excellent streaming support (useful for proxying video segments), and a clean middleware API. It also runs on Node, Deno, and Bun — giving deployment flexibility.

The backend itself runs on Bun; Node 24 remains the build and test runtime for
TypeScript, Vite, and Playwright.

**Why Turso over better-sqlite3?** For local development, `@tursodatabase/database` works just like SQLite — a single file, zero config. For production, you can point it at a Turso Cloud database for distributed read replicas, edge caching, and horizontal scale — without changing a line of query code. Drizzle ORM abstracts the connection via `drizzle-orm/tursodatabase/database`, so migration between local file and cloud is a config change.

### Frontend

| Technology | Version | Purpose |
|---|---|---|
| **Vue** | ^3.5 | UI framework |
| **Vite** | ^6 | Build tool |
| **TypeScript** | 5.x | Language |
| **Tailwind CSS** | ^4 | Utility-first CSS (via `@tailwindcss/vite` plugin) |
| **shadcn-vue** | latest | Component primitives (Button, Card, Dialog, etc.) |
| **VueUse** | latest | Composition utilities (useDark, useFetch, useInfiniteScroll, useMediaQuery) |
| **Vue Router** | ^4 | Client-side routing |
| **Pinia** | ^2 | State management |
| **Shaka Player** | ^4.16 (pinned) | Media playback engine (audio/video decode + rendering) |
| **googlevideo** | ^5.0 | SABR/UMP streaming protocol — streaming adapter, UMP parser, protobuf types |
| **Lucide Vue** | latest | Icons (comes with shadcn-vue) |

**Why Shaka Player + googlevideo together?** googlevideo handles YouTube's proprietary SABR/UMP streaming protocol (Server-Adaptive Bitrate over Universal Media Protocol). It provides `SabrStreamingAdapter` (the orchestrator) and `SabrUmpProcessor` (the binary UMP parser). Shaka Player provides the media playback engine — decoding, rendering, adaptive bitrate decisions, and UI controls. A custom `ShakaPlayerAdapter` (implementing googlevideo's `SabrPlayerAdapter` interface) bridges the two: it registers custom scheme handlers in Shaka's networking engine, intercepts segment requests, feeds UMP responses through the processor, and returns clean media data to Shaka. This is the architecture of kira's player, and `ShakaPlayerAdapter` began as a port of
that file (MIT, Copyright © 2025 LuanRT) before being extended for multi-segment SABR
responses and caching — see §14.

> **Shaka is pinned to 4.16 on purpose.** Shaka 5 resolves the scheme plugin
> synchronously, before async request filters run. googlevideo's SABR adapter
> depends on a request filter rewriting `sabr://` URIs to the real Server ABR URL,
> so on Shaka 5 that URI reaches the networking engine as an unknown scheme and
> fails with `UNSUPPORTED_SCHEME` (code 1000). Moving to Shaka 5 requires the
> adapter to register a first-class `sabr` scheme instead.

---

## 4. Backend Architecture

### 4.1 YouTube Proxy (`/api/proxy/*`)

The proxy is the critical piece that makes YouTube.js work from a browser.

**How it works (standard YouTube.js proxy pattern):**

1. The browser-side YouTube.js is configured with a custom `fetch` function.
2. That custom `fetch` rewrites requests like `https://www.youtube.com/youtubei/v1/player?...` into `http://localhost:3001/api/proxy?__host=www.youtube.com` with the original path as the proxy path suffix.
3. The backend reconstructs the real URL, copies relevant headers (User-Agent, Content-Type, etc.), forwards the request to YouTube, and returns the response with CORS headers.

**Backend proxy handler pseudocode:**

```typescript
// routes/proxy.ts
app.all('/api/proxy/*', async (c) => {
  const host = c.req.query('__host')      // e.g. "www.youtube.com"
  const proxyPath = c.req.path.replace('/api/proxy', '')
  const realUrl = `https://${host}${proxyPath}${c.req.url.includes('?') ? '?' + new URL(c.req.url).searchParams.toString() : ''}`

  const headers = new Headers(c.req.raw.headers)
  headers.set('Origin', `https://${host}`)
  headers.set('Referer', `https://${host}/`)
  headers.delete('Host')

  const response = await fetch(realUrl, {
    method: c.req.method,
    headers,
    body: c.req.method !== 'GET' && c.req.method !== 'HEAD'
      ? await c.req.arrayBuffer()
      : undefined,
    redirect: 'follow',
  })

  // Add CORS headers
  const resHeaders = new Headers(response.headers)
  resHeaders.set('Access-Control-Allow-Origin', '*')
  resHeaders.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  resHeaders.set('Access-Control-Allow-Headers', '*')

  return new Response(response.body, {
    status: response.status,
    headers: resHeaders,
  })
})
```

Two things in that sketch did not survive contact with YouTube:

- **Bodies are buffered, not streamed.** Chromium only supports streamed uploads over
  HTTP/2, and forwarding a `ReadableStream` produced
  `net::ERR_ALPN_NEGOTIATION_FAILED`.
- **The upstream request is `https.request`, not `fetch`.** YouTube answers a browser
  user agent with about 17 KiB of response headers (report-only CSP and a
  connection-allowlist policy). undici caps response headers at 16 KiB and throws
  `UND_ERR_HEADERS_OVERFLOW`, which the handler reported as `502`; player creation then
  failed with "Failed to get player id". `http`/`https` take `maxHeaderSize` per
  request, so the proxy sets 64 KiB and follows redirects itself.

**What it proxies:**
- `www.youtube.com` — InnerTube API (`/youtubei/v1/*`)
- `googlevideo.com` — SABR/UMP streaming endpoints + video/audio segments
- `i.ytimg.com` — Thumbnails and channel avatars
- `youtubei.googleapis.com` — Alternative InnerTube endpoint

### 4.2 YouTube.js Service

The backend maintains a server-side YouTube.js `Innertube` session.

```typescript
// services/youtube.ts
import { Innertube } from 'youtubei.js'

let innertube: Innertube | null = null

export async function getInnertube(): Promise<Innertube> {
  if (!innertube) {
    innertube = await Innertube.create({
      generate_session_locally: true,  // faster startup
      enable_session_cache: true,
      cache: new DrizzleCache(db),     // persist session to SQLite
    })
  }
  return innertube
}
```

**Session caching:** YouTube.js sessions are serialisable. A `DrizzleCache` implementation stores the session blob in the `youtube_sessions` table, keyed by library version. On restart, the cached session is restored, avoiding a fresh session negotiation.

**Exposed operations (wrapped as API endpoints):**

| Endpoint | YouTube.js call | Description |
|---|---|---|
| `GET /api/youtube/search?q=...` | `innertube.search(q)` | Search videos/channels |
| `GET /api/youtube/suggestions?q=...` | `innertube.getSearchSuggestions(q)` | Search-bar autocomplete |
| `GET /api/youtube/video/:id` | `innertube.getInfo(id)` | Video metadata + streaming data |
| `GET /api/youtube/channel/:id` | `innertube.getChannel(id)` | Channel metadata |
| `GET /api/youtube/channel/:id/videos` | `innertube.getChannel(id).getVideos()` | Channel uploads |
| `GET /api/youtube/channel/:id/shorts` | `innertube.getChannel(id).getShorts()` | Channel shorts |
| `GET /api/youtube/channel/:id/playlists` | `innertube.getChannel(id).getPlaylists()` | Channel playlists |
| `GET /api/youtube/playlist/:id` | `innertube.getPlaylist(id)` | Playlist header + videos |
| `GET /api/youtube/home` | `innertube.getHomeFeed()` | Home feed (recommendations, planned) |
| `GET /api/youtube/comments/:videoId?sort=top\|new` | `innertube.getComments(videoId, sort)` | Video comments |
| `GET /api/youtube/related/:videoId` | `innertube.getInfo(id)` → `watch_next_feed` | Watch-page recommendations |
| `GET /api/youtube/streaming/:videoId` | `innertube.getInfo(id)` → extract SABR config | SABR streaming parameters (server URL, ustreamer config, formats, PO token) |

**Response normalisation:** Each endpoint normalises the parsed YouTube.js response into a clean JSON structure that the frontend can consume directly. This avoids leaking InnerTube internals to the client and makes the frontend resilient to YouTube.js parser changes.

**Comments and descriptions.** Two watch-page surfaces need data the listing
endpoints do not carry:

- The player response only carries a truncated `short_description`, so
  `/youtube/video/:id` takes the full description from the watch page's
  secondary info, falling back to the truncated copy when that block is absent.
  The text keeps its newlines; the SPA renders it as text (never HTML) and
  linkifies bare URLs itself and turns timestamps (in descriptions and comments)
  into seekable buttons.
- Comments are fetched separately, only when the watch page asks for them. The
  thread's header count becomes `estimatedResults` on the first page, and the
  cursor carries it forward because continuation pages have no header. Ages are
  relative text ("4 years ago"), parsed back into a timestamp like listing dates.
  Pinned, creator, member and hearted flags come from the same nodes; replies are
  counted but not fetched, which keeps the contract a flat `PaginatedResponse`.

A video whose comments are turned off answers `200` with an empty page rather
than an error, so the SPA shows "no comments" instead of a failure.

**Timestamped comments and danmaku.** A comment is classified as timestamped
only when its text starts with a valid `m:ss` or `h:mm:ss` timestamp followed by
text; the convention (`1:23 the chorus`) is what the filtering relies on.
Viewers can opt in to `comments.danmaku` (off by default) to show those comments
as scrolling danmaku over the player. The comment list then offers a
`Timestamped only` filter. The overlay uses the comments already loaded by the
comment section (including pages added with Load more), so it adds no comment
requests of its own; it pauses with the player and clears on seeks.

**Watch-page recommendations.** The watch page's "next" feed rides along with
the video details call, so `/youtube/related/:videoId` re-reads the same watch
page and normalises its `watch_next_feed`. That feed now answers `LockupView`
nodes rather than the `Video` renderers listings use: the id lives in
`content_id`, the duration in a thumbnail badge, views and age are compact
strings in one metadata row ("2M", "1y ago" — which is why the date parser
accepts abbreviated units), and the channel appears as text *without* an id.
The card therefore names the channel but does not link it, exactly as YouTube's
own watch page does. Playlists, mixes and shorts share the renderer but carry a
different `content_type`, so they are dropped from the shelf. YouTube.js exposes
the next page through `getWatchNextContinuation()`, which advances the
`VideoInfo` in place; the service wraps it in the same feed shape the other
cursors use, so paging works unchanged. The SPA renders the list as a
horizontally scrollable shelf under a full-width player (theater-style layout),
pulling the next page when the shelf is scrolled to its end.

**Channel tabs and playlists.** A channel page browses one tab at a time. The
cached `Channel` object is kept in the channel feed entry, so the shorts and
playlist tabs reuse it instead of refetching the home page; each tab answers its
own cursor and the continuation objects expose the same `videos`/`playlists`
getters as the first page. Shorts are ordinary videos under the hood
(`ShortsLockupView` only changes the card and the 9:16 thumbnail), so their cards
link to the normal watch page. Channel metadata carries `hasShorts` and
`hasPlaylists`, letting the SPA hide tabs a channel does not have.

A playlist page is a header plus paged videos. YouTube's continuation response
has no header, so the header rides in the cursor and comes back on every page —
the same trick the comments endpoint uses for the thread count. Playlists that
mix in Shorts list those rows as `ShortsLockupView`s instead of video renderers:
the id sits on the tap endpoint, the title and view count in the overlay and the
picture is the portrait frame, so they are normalised into ordinary video cards
(otherwise they arrived with no id, title, thumbnail or view count).

### 4.3 User System (Authelia OIDC)

Authentication is delegated to **Authelia**, the identity provider already
running in the lab. Yutooob is an OIDC relying party: it stores no passwords and
keeps no refresh-token table — Authelia owns sessions, MFA and lockout.

**Why not local accounts, or forward-auth?** Local passwords would duplicate an
IdP that already does SSO and 2FA. Forward-auth headers (`Remote-User`) are
simpler but only work behind the reverse proxy and leave no local dev story.

**Flow (authorization code + PKCE, backend as BFF):**

1. `GET /api/auth/login` generates `state`, `nonce` and a PKCE verifier, stores
   them in a short-lived (10 min) signed HttpOnly cookie, and 302s to Authelia.
2. The user authenticates at Authelia, possibly reusing an existing SSO session.
3. `GET /api/auth/callback` checks `state`, exchanges the code
   (`client_secret_post`), validates the ID token against JWKS and the `nonce`,
   then upserts the local user mirror.
4. The backend sets the session cookie and redirects to `returnTo`.

The SPA never sees an OIDC token. The session cookie is HttpOnly,
`SameSite=Lax`, `Secure` when the redirect URI is https, and holds a signed JWT
(`SESSION_SECRET`, default TTL 7d).

**Endpoints**

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/auth/login` | Start sign-in (302 to Authelia) |
| `GET` | `/api/auth/callback` | OIDC redirect URI |
| `GET` | `/api/auth/me` | Current user, 401 when signed out |
| `POST` | `/api/auth/logout` | Clear the session cookie |

Authelia advertises no `end_session_endpoint`, so logout clears Yutooob's own
session only; the Authelia SSO session stays alive.

**Local testing.** `packages/dev-idp` is a fixture OIDC provider built on
`oidc-provider` with two accounts (`alice`, `bob`) and a groups claim. The
Playwright suite starts it and signs in through a real browser, so the whole
code exchange is covered without Authelia; only `OIDC_ISSUER` and the client
credentials differ between the two.

**Schema (`src/db/schema.ts`)**

```sql
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issuer TEXT NOT NULL,              -- OIDC iss
  subject TEXT NOT NULL,             -- OIDC sub
  email TEXT,
  username TEXT NOT NULL,            -- preferred_username / email local part
  name TEXT,
  groups TEXT,                       -- JSON array of Authelia groups
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE UNIQUE INDEX users_issuer_subject_unique ON users (issuer, subject);
```

`(issuer, subject)` is the stable identity; the remaining columns are a mirror
refreshed on every sign-in. Groups are stored so later features can gate on them.

### 4.4 Subscription System

#### Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/subscriptions` | required | List user's subscribed channels |
| `POST` | `/api/subscriptions` | required | Subscribe to a channel `{ channelId, channelName, channelThumbnail }` |
| `DELETE` | `/api/subscriptions/:channelId` | required | Unsubscribe from a channel |
| `GET` | `/api/subscriptions/feed` | required | Recent videos from all subscribed channels |
| `GET` | `/api/subscriptions/opml` | required | Export the list as an OPML 2.0 document |
| `POST` | `/api/subscriptions/opml` | required | Import channels from an OPML document |

#### Subscription Feed Algorithm

```
1. Query the user's subscribed channel ids
2. Read per-channel cache state from SQLite (`channel_uploads`)
3. Channels with no row at all are fetched once, twelve at a time
4. Merge the newest videos with one indexed query over `channel_videos`
5. Return pages of 24 from that ordering; `continuation` is the next offset
6. Channels whose cache is older than 15 minutes refresh in the background
```

Uploads are cached **per channel in SQLite**, not per user and not only in
memory. Two tables: `channel_uploads` holds the state (`fetched_at`, video
count, last error) and `channel_videos` holds one row per video with its
`published_at` and the normalised payload. The merge is then a SQL query —
newest 120 videos across the subscribed channels — so the feed parses only the
rows it returns instead of every channel's whole page.

Measured on a 131-channel OPML import (the sandbox's own list):

| Path | Before | After |
|---|---|---|
| Feed request, warm cache | 14.4 s (in-memory cache thrashed at 24 entries) | **6 ms** |
| Feed request, cold cache | 16.2 s | 10–19 s, once, in the background |
| Browser: `/subscriptions` reload → first card | ~14–16 s | **123 ms** |
| Browser: first visit right after a 131-channel import | ~16 s blank | 1.9 s to first card, then fills in |

The remaining cold cost is paid where nobody waits for it:

- The OPML import route warms the imported channels in the background.
- Subscribing to a channel warms it.
- Server start-up warms every subscribed channel (capped at 500), so a restart
  or deploy absorbs the work instead of the first page view.

A warm feed request is two indexed queries plus a small payload parse. A stale
channel does not block: the page renders from what is stored (stale-while-
revalidate) and the refresh lands before the next visit.

A channel that has never been fetched normally blocks — there is nothing to show
for it — but a big cold list (more than 24 missing channels, e.g. the first visit
after importing a large OPML) does not hold the page for the whole sweep. The
route waits 1.5 s, answers with whatever has landed and sets `refreshing: true`;
the store re-asks every 1.5 s (up to twelve times) until the flag clears, so the
grid fills in progressively instead of staying blank for ten seconds.

Failures are cached too: a channel that errors is remembered with its message
and backed off for six hours, so a Shorts-only or deleted channel is not
retried on every page load. Channels that publish no long-form videos are
detected via `has_videos` and stored as empty rather than as an error.

The merged list includes every cached upload across the subscribed channels;
the browser fetches a page of 24 at a time and keeps scrolling through it. The
cursor is an offset into the sorted list rather than a YouTube continuation. If
a channel refreshes mid-scroll, an item can shift between pages; the client
de-duplicates by video id.

#### OPML import/export

The subscription list moves between YouTube, podcast readers and this app as
OPML. Export writes a flat OPML 2.0 document with one outline per channel:

```xml
<outline text="Linus Tech Tips" title="Linus Tech Tips" type="rss"
         xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=UC…"
         htmlUrl="https://www.youtube.com/channel/UC…"/>
```

That is the same shape YouTube's takeout uses, so the file imports elsewhere
(and back here) without conversion.

Import is deliberately tolerant, because OPML from other tools varies: outlines
may be nested under category folders, and the channel may only appear as an
`htmlUrl`. A channel id is accepted from a `channel_id=` query parameter or a
`/channel/UC…` path in any URL attribute; folder outlines are ignored and feed
outlines that do not name a YouTube channel are counted as `invalid`. Duplicate
channels collapse, and channels that are already subscribed count as `skipped`,
so re-importing the same file is a no-op.

Names come from the outline's `title`/`text`, falling back to the channel id.
Import does not call YouTube: a large list stays one fast request instead of
hundreds of browse calls, and a subscribed channel's thumbnail is optional.
The document is capped at 1 MB and 2000 channels; both limits are checked by the
route and mirrored in the UI before upload.

**Alternative approach:** Instead of fetching all channel videos, we can use YouTube's "subscriptions" browse endpoint, which returns a unified feed. YouTube.js exposes this via `innertube.getSubscriptionsFeed()`. However, this requires an authenticated (logged-in) YouTube session with OAuth, which is more complex. For v1, the channel-by-channel approach is simpler and avoids YouTube OAuth entirely.

### 4.5 SABR/UMP Streaming Flow

YouTube's SABR (Server-Adaptive Bitrate) protocol streams video over UMP (Universal Media Protocol) — a binary format with content type `application/vnd.yt-ump`. Unlike DASH (which uses separate audio/video manifests with independent segment requests), SABR delivers audio+video interleaved in a single streaming response per segment, with the server selecting bitrates adaptively based on client-reported buffer state.

**Backend's role — mint PO tokens:**

```
1. Frontend calls GET /api/youtube/po-token/:videoId
2. Backend loads the video's watch page and reads the BotGuard challenge
   (window.ytAtN) together with the page's ytcfg
3. Backend runs the BotGuard VM in a jsdom realm, exchanges its snapshot for
   an integrity token, and mints a token bound to the video id
4. Backend returns { token }; tokens are cached per video for 30 minutes
```

The challenge source matters: a challenge fetched from `/youtubei/v1/att/get`
yields tokens the streaming server treats as cold-start forever, so
`streamProtectionStatus` never leaves 2 and no media is served. A watch page's
challenge, with its `ytcfg` installed as `yt.config_` before the VM runs, mints
tokens the server accepts.

The watch page cannot be fetched with plain `fetch`: YouTube answers a browser
user agent with roughly 17–19 KiB of response headers (report-only CSP,
`reporting-endpoints`, origin trials) while Node/undici and Bun's
Node-compatible HTTP client start at 16 KiB, so the request failed with
`Headers Overflow Error` before a byte was read. That left every SABR session
unattested — the player played for as long as the server's cold-start budget
lasted, then died. `lib/httpText.ts` is the `fetch` replacement for those three
requests (watch page, BotGuard interpreter, Web Anti-Abuse API): it raises the
header limit per request, follows redirects like `fetch`, and bounds the body.

**Frontend's role — run the SABR client:**

```
5. Frontend creates a SabrStreamingAdapter with the backend's config
6. Frontend creates a ShakaPlayerAdapter (custom bridge to Shaka)
7. SabrStreamingAdapter.attach(shakaPlayer)
   → registers request/response interceptors in Shaka's NetworkingEngine
8. Shaka Player requests a manifest → intercepted → SABR handshake
9. Subsequent segment requests are intercepted:
   a. Request interceptor builds a VideoPlaybackAbrRequest protobuf
      (including ABR state, buffered ranges, streamer context)
   b. POSTs to the server ABR URL through the proxy
   c. Response interceptor detects content-type: application/vnd.yt-ump
   d. Creates a SabrUmpProcessor, feeds the response stream chunk-by-chunk
   e. UMP parser extracts MEDIA_HEADER, MEDIA, MEDIA_END parts
   f. When segment is complete → returned as clean media data to Shaka
   g. Response stream is aborted early (saves bandwidth)
10. Shaka plays the decoded audio/video normally
```

**Proxy considerations for UMP:** The proxy must pass through the binary UMP response body unchanged. Since UMP uses `application/vnd.yt-ump` content type, the proxy only needs to add CORS headers — no transformation required. The streaming adapter also posts protobuf request bodies (`VideoPlaybackAbrRequest`) to the SABR endpoint, which the proxy forwards verbatim.

**Key architectural insight:** The backend is *not* involved in the streaming data path — it only provides the initial SABR configuration and PO tokens. All segment requests go directly from the browser (through the proxy) to googlevideo's SABR endpoints. This keeps backend load minimal during playback.

#### 4.5.1 PO tokens and the SABR request shape

YouTube gates some videos behind proof-of-origin attestation. Without a token
the SABR server answers with a 58-byte policy-only frame
(`streamProtectionStatus: 2`), the player sees "empty response with no redirect
information", and playback dies. Two token placements matter:

- `serviceIntegrityDimensions.poToken` on the YouTube.js player request, and
- `streamerContext.poToken` (raw bytes, not base64) on every ABR request, fed by
  `sabrAdapter.onMintPoToken()`.

Minting runs on the backend (`services/poToken.ts`) because BotGuard needs a
browser-ish global scope; jsdom supplies one. The token is content-bound, not
user-bound, so one minted token per video serves every visitor.

The server's expectations shaped the client adapter (`ShakaPlayerAdapter`):

1. **A request must not announce its own track as fully buffered.** The SABR
   adapter marks every *other* active track as "fully buffered" to signal it
   should be dropped; if the requested format is resolved to a lookalike entry
   (same itag, different `xtags`), the requested track itself is marked that
   way and the server sends no media for it. The active formats therefore keep
   the requested format as-is instead of re-resolving it through the manifest.
2. **`nextRequestPolicy.backoffTimeMs` is a request to retry, not a failure.**
   The adapter resends the same ABR request after the requested delay instead of
   failing the segment.
3. **One response can hold several complete segments.** Shaka learns a
   format's segment table by asking for its `indexRange` (the `sidx`/`Cues`
   box). The SABR answer starts with the init segment — which carries that
   index — and continues with media segments until the server has filled its
   readahead budget (`targetVideoReadaheadMs`, 15 s). Shaka can only receive one
   segment per request, so the adapter has to keep the rest.

   The streaming server will *not* send a segment twice: a request for data it
   already delivered is answered with a policy-only frame that carries no media
   at all. Dropping the extra segments therefore killed playback a few requests
   later with "empty response with no redirect information" (Shaka 1002) — and
   slicing a media segment with an `indexRange` produced
   `MP4_SIDX_WRONG_BOX_TYPE` (Shaka 3004).

   The adapter now reads the whole response, drives `SabrUmpProcessor` to
   collect *every* terminal part (`takeResults()`, a pnpm patch in
   `patches/googlevideo@5.0.1.patch`), hands Shaka the segment the request asked
   for and stores the rest in `CacheManager`, keyed by byte range. The following
   segment requests are then answered from memory; `handleCachedRequest` serves
   them only when the cached bytes actually cover the requested range.
   `selectSabrSegment` (`streaming/sabrSegments.ts`) owns the matching rules and
   is unit-tested in `tests/sabr-segments.spec.ts`: init/index requests only
   accept an initialization prefix that covers the range, media requests only
   accept a media segment that does. Everything else is cached, never delivered.

   The cache is sized for a burst of readahead (128 MB, entries kept for the
   session): an evicted segment would be requested again, which is exactly the
   case the server refuses to answer. `sabr.cachedSegments`, `sabr.storedSegments`,
   `sabr.emptyResponses`, `sabr.cachedBytes`, `sabr.backoffRetries` and
   `sabr.playbackReloads` in the playback report show how that is going.
   A policy-only answer still fails the request with a recoverable
   "sent no segment for byte range …" error instead of handing zero bytes to
   Shaka (where it surfaced as a parser failure); `sabr.emptyResponses` in the
   report counts them.

4. **An attestation ask needs a new token *and* a rebuilt request.**
   `STREAM_PROTECTION_STATUS` 2 (pending) and 3 (rejected) both mean "mint
   another PO token" — googlevideo's own `SabrStream` refreshes for both, and a
   stream that only renewed on 3 replayed a stale token until Shaka gave up with
   `HTTP_ERROR 1002` ("SABR server sent no segment for byte range …"). Renewing
   the token is not enough on its own: the token is embedded in the ABR request
   body, and Shaka's network retries resend that body unchanged, so the retry
   carries the same refused token. The adapter therefore snapshots each request
   before the SABR interceptor rewrites it, marks the video's token rejected
   (`GET /api/youtube/po-token/:id?refresh=1` bypasses the backend's cache),
   rebuilds the request from the snapshot — which mints a fresh token and sends
   current playback state — and retries it, up to `MAX_ATTESTATION_ATTEMPTS`.
   The rebuilt URL goes through the same proxy rewrite as the original
   (`setUrlRewriter`), because it never passed through Shaka's filter chain.

   `streaming/sabrProtection.ts` owns the "no media, now what?" rules and is
   unit-tested in `tests/sabr-protection.spec.ts`; `tests/sabr-attestation.spec.ts`
   stubs a `status: 2` segment response and checks that a `?refresh=1` token is
   minted and then appears in a rebuilt segment request. `sabr.attestationRetries`
   in the playback report counts the rebuilds.

   The token minter is registered even when the initial mint failed. Otherwise
   the attestation retry above rebuilt the request without any token at all
   (the retry was a no-op), and a video whose first mint failed could never
   recover. A failed mint is remembered for 30 s so a broken backend is not
   asked once per segment request.

5. **A `RELOAD_PLAYER_RESPONSE` needs a new player response, not an empty
   answer.** When the server wants the session rebuilt it answers with
   `RELOAD_PLAYER_RESPONSE` (new streaming URL, new ustreamer config, usually a
   new token) and no media. Handing that empty answer to Shaka is what produced
   `MP4_SIDX_WRONG_BOX_TYPE` (3004): the response to an `indexRange` request
   contained no `sidx` box to parse. `ShakaPlayerAdapter.onPlaybackReload` gives
   the owner the reload (`useYoutubePlayer` re-requests `/player` with the
   server's `reloadPlaybackContext`, re-decipher the SABR URL, updates the
   adapter), and the adapter then rebuilds the segment request from its snapshot
   — Shaka's own retry would resend the old body — up to `MAX_RELOAD_ATTEMPTS`.
   Redirects and context updates still go back to the SABR adapter's response
   interceptor as an empty response, because that interceptor is what follows
   them; the classifier now tells all three apart so only those two take that
   path.

6. **A PO token minter is single-use, and the Web Anti-Abuse API is not always
   straightforward.** Minting starts from a BotGuard VM built from a watch
   page's `ytAtN` challenge. That VM is good for exactly one snapshot: every
   later snapshot grows an internal buffer, tokens minted from it come out
   longer, and the streaming server refuses them (`streamProtectionStatus` never
   leaves 2, which after the server's 1–2 MB cold-start budget becomes the same
   `HTTP_ERROR 1002`). `services/poToken.ts` therefore installs a **fresh VM for
   every new minter**, keeps that one minter minting many content-bound tokens,
   and retries when the API answers with the non-attested integrity token
   variant (`68` bytes instead of the attested `66`) — tokens minted from it are
   refused the same way. A `?refresh=1` request drops the cached minter as well
   as the token: when every freshly minted token is refused, the minter is the
   suspect, and rebuilding it is the only way out.
   `tests/po-token.spec.ts` covers the attested-token classification.
7. **Anything that is not UMP is not media.** A segment request answered with
   another content type is failed with a recoverable error that names the
   content type instead of handing the bytes to Shaka, where an empty body would
   surface as `MP4_SIDX_WRONG_BOX_TYPE` far away from the cause.

### 4.6 API Specification

The complete API is formalised as an OpenAPI 3.1 document at [`packages/backend/openapi.yaml`](packages/backend/openapi.yaml). It covers all endpoints across seven tag groups:

| Tag | Endpoints |
|---|---|
| **Auth** | `GET /api/auth/login`, `GET /api/auth/callback`, `GET /api/auth/me`, `POST /api/auth/logout` |
| **Subscriptions** | `GET/POST /api/subscriptions`, `DELETE /api/subscriptions/{channelId}`, `GET /api/subscriptions/feed`, `GET/POST /api/subscriptions/opml` |
| **YouTube** | `GET /api/youtube/search`, `/video/{id}`, `/comments/{videoId}`, `/channel/{id}`, `/channel/{id}/videos`, `/channel/{id}/shorts`, `/channel/{id}/playlists`, `/playlist/{id}`, `/home`, `/streaming/{videoId}`, `/po-token/{videoId}` |
| **SponsorBlock** | `GET /api/sponsorblock/{videoId}` — cached skip segments |
| **Settings** | `GET/PUT /api/settings` — the signed-in account's preferences |
| **Progress** | `GET/PUT /api/progress/{videoId}` — the signed-in account's playback position |
| **Proxy** | `ALL /api/proxy/{+path}` — CORS bypass for YouTube CDNs |

The document is the contract for the finished app, so it also specifies
one endpoint that is still to be built: `/youtube/home`.
Implemented today are the auth group, the subscriptions group,
`/youtube/search`, `/youtube/video/{id}`, `/youtube/comments/{videoId}`,
`/youtube/channel/{id}`, `/youtube/channel/{id}/videos`,
`/youtube/channel/{id}/shorts`, `/youtube/channel/{id}/playlists`,
`/youtube/playlist/{id}`, `/youtube/streaming/{videoId}` and the proxy. Building `/comments` expanded the
`Comment` schema in place: the sketch had `likes` and a single author thumbnail,
which the implementation replaced with `likeCount` (matching `replyCount` and the
rest of the API's `*Count` naming), a `CommentAuthor` object and the pinned,
member, creator and hearted flags the watch page renders.

All paginated endpoints return a `PaginatedResponse` envelope with a
`continuation` cursor, and pass it back as `?continuation=`. Search and channel
cursors refer to a live feed held by the backend: they are single-use and expire
after ten minutes, and a restart of the backend drops them all, so they answer
`410` once stale. The SPA treats that as "the listing has to start over": it
fetches the first page again, keeping the items already on screen until the
replacement arrives, instead of stopping at the last loaded page until the
visitor reloads. The subscription feed's cursor is an offset into
its merged ordering and answers `400` when it cannot be decoded. Authenticated
endpoints use the `yutooob_session` HttpOnly cookie.

### 4.7 SponsorBlock Cache

SponsorBlock is a public, crowd-run API; the design question is not how to call
it but how rarely. The browser never talks to it: `GET
/api/sponsorblock/{videoId}` is the only path, so one SQLite row per video is
shared by every viewer, device and restart, and a third party sees this
instance's IP rather than each viewer's.

The service (`services/sponsorBlock.ts`) makes three decisions per request:

| Age of the row | Answer | Upstream |
|---|---|---|
| under `SPONSORBLOCK_TTL_HOURS` (24 h) | cached copy, `stale: false` | untouched |
| under `SPONSORBLOCK_STALE_HOURS` (168 h) | cached copy, `stale: true` | revalidated in the background with `If-None-Match` |
| older, or no row | revalidate first | fetched in the request; on failure an old row is still served |

A `304` restarts the fresh window (the ETag says the data is current), an
upstream `404` is cached as an empty list (most videos have no segments, and a
re-watch must not ask again), and a failed refresh is not retried for five
minutes so a broken upstream is not hit once per view. Concurrent requests for
one video share a single in-flight promise.

Two limiter layers bound the traffic: a token bucket (burst 3, one token per
second) around every upstream call, and a global 60 s pause after a `429`. Both
are per process, which is right for the single-node deployment this is written
for and documented as such.

Payload normalisation (`lib/sponsorBlock/payload.ts`) is deliberately paranoid:
the database is crowd-maintained, so categories outside the fixed skip set,
`poi` action types, reversed or sub-half-second ranges and duplicate UUIDs are
dropped. `preview` and `filler` are left out of the category set entirely.

The browser keeps only the skip decision (`lib/sponsorBlock.ts`): find the
segment the playhead has entered, seek to its end, and remember undos so a
viewer who asked to watch a segment is not skipped again. Nothing is skipped
while paused.

### 4.8 User Settings

The app works signed out, so preferences cannot live only on an account. One
document, two homes:

| Viewer | Read/write | Endpoint |
|---|---|---|
| Signed out | `localStorage`, key `yutooob.settings.v1` | none — the backend is never involved |
| Signed in | `user_settings` row (validated JSON, cascades with the user) | `GET`/`PUT /api/settings` |

The document is one JSON column rather than a column per switch, because
settings are read and written as a whole and a new preference should not need a
migration. `lib/settings.ts` owns the zod schema: every field defaults, unknown
keys are dropped, categories are restricted to the server's fixed set and
rerun in canonical order, so a client can send `{ sponsorBlock: {} }` or a
tampered `localStorage` document and get valid settings back. A stored row that
no longer validates reads as defaults rather than breaking the page.

The settings store (`stores/settings.ts`) loads on boot, watches the auth state,
and swaps source on sign-in (`account`) and sign-out (`local`). Writes are
optimistic and revert on failure. SponsorBlock needs no refetch when a category
changes: `/api/sponsorblock` returns every category it caches, and the player
filters with the viewer's list, so only the master switch changes what is
requested. `PUT` replaces the document rather than merging fields — two open
tabs toggling different switches should not interleave partial writes.

The document has three groups. `sponsorBlock` is the master switch and the
categories to skip. `player` holds the defaults a video starts with and the
player's sticky toggles:

| Field | Values | Applied |
|---|---|---|
| `quality` | `auto`, `1080p`, `720p`, `480p`, `360p` | An ABR **ceiling** (`abr.restrictions.maxHeight`), so playback still drops lower; the in-player menu can pin a rendition for one video |
| `subtitles` | `off`, `auto` (the manifest's first track), or a language tag | Matching track shown on load, if the video has it |
| `audio` | `original`, or a language tag | Matching dub selected on load, if the video has it |
| `playbackRate` | 0.25–2 in 0.25 steps | Media element rate on load |
| `mirror`, `loop` | booleans | Live: the watch page applies them as they change |
| `autoplay` | boolean | Start playing when the video is ready; otherwise the first frame waits |
| `autoPlaylist` | boolean | Queue videos from the same channel (off by default) |
| `relatedVideos` | boolean | Show the related videos shelf below the player |
| `style` | `dominik` (default) or `text-heavy` | Which control bar to render; the old `standard` value is read as `text-heavy` |

`comments` holds comment presentation. Its `danmaku` boolean is off by default;
when enabled it shows comments that begin with a timestamp as scrolling text
over the player and adds the `Timestamped only` filter to the comment list.

The server validates the same fields (a bad speed or an unknown quality answers
`400`), so a tampered `localStorage` document can only choose from the real
menus. The gear menu writes the three toggles through the same store, which is
why they survive a reload and follow the account.

### 4.9 Watch Progress

Resuming a video needs a position per (account, video). The watch page reads
`GET /api/progress/{videoId}` before playback and writes `PUT` every ten seconds
while playing, on pause, when switching videos, and on
`pagehide`/`visibilitychange` — the last one with `keepalive`, so closing the tab
still lands its position. The `watch_progress` table is keyed by
`(user_id, video_id)`, cascades with the user, and stores whole seconds.

| Reported position | Stored |
|---|---|
| under 5 s, or within 10 s of the end | the row is deleted — nothing to resume |
| anywhere else | the row is upserted, replacing the old one |

Deleting on finish is what makes a rewatch start at 0:00 without a separate
"finished" flag. A signed-out viewer has no account row to hang a position on,
so the client composable (`useWatchProgress`) stops asking after the API's first
`401` and playback starts at the beginning. The seek waits for both the player's
duration and the position read, because a seek made before the manifest is ready
is dropped by Shaka; only then does the resume toast ("Resumed at 12:34", with a
**Start over** action) appear. A saved position that no longer fits the video
(longer than its duration) is ignored client-side.

---

## 5. Frontend Architecture

### 5.1 Route Design

| Path | Page | Auth | Description |
|---|---|---|---|
| `/` | — (redirect) | optional | Subscriptions when signed in, the configured landing path otherwise (`LANDING_URL`, the instance popular overview by default) |
| `/popular` | `PopularPage` | no | Most-watched videos on this instance |
| `/search` | `SearchPage` | no | Search results (`?q=...`) |
| `/watch` | `WatchPage` | no | Video player (`?v=videoId`, plus `?list=playlistId` when opened from a playlist) |
| `/channel/:id` | `ChannelPage` | no | Channel page with subscribe button and Videos/Shorts/Playlists tabs |
| `/playlist/:id` | `PlaylistPage` | no | Playlist header and its videos |
| `/subscriptions` | `SubscriptionsPage` | required | Infinitely scrolling subscription feed |
| `/channels` | `ChannelsPage` | required | Subscribed channels, playlist shelves, and channel management |
| `/about` | `AboutPage` | no | Build identity, licence, credits and the SponsorBlock attribution |
| `/settings` | `SettingsPage` | no | Viewer preferences: SponsorBlock master switch and categories; account-synced when signed in, this browser otherwise |

There is no sign-in page: the UserMenu links straight to `GET /api/auth/login`,
which 302s to Authelia.

The anonymous landing target is server configuration: `LANDING_URL` holds an
in-app path, `GET /api/config` exposes it, and the router fetches that once on
the first navigation. Only paths are accepted (an absolute URL would turn the
redirect into an open redirect); an unknown path or an unreachable config
endpoint falls back to the built-in `/popular` overview.

`GET /api/youtube/video/{id}` increments the instance-wide view counter for
each successful watch-page load. `GET /api/popular` returns the most-watched
videos with their normalised metadata snapshotted in SQLite, so the anonymous
landing page needs no YouTube request per card.

Browser tab titles follow the page through `useDocumentTitle`: a watch page
shows the video's title, channel and playlist pages their name, search its
query and subscriptions a static label, each suffixed with the app name
(`<title> - Yutooob`). While a page is still loading the tab keeps the plain
app name, and the composable resets it on unmount only when its own title is
still the one applied — a route swap can mount the next page before the old
one unmounts, and the leaving page must not overwrite the arriving one.

### 5.2 Component Tree

```
App.vue
├── Navbar.vue
│   ├── SearchBar (shadcn Input + Command palette for suggestions)
│   ├── ThemeToggle (VueUse useDark)
│   └── UserMenu (shadcn DropdownMenu)
│       ├── "My Subscriptions" link
│       ├── "Settings" link
│       └── "Logout" button
│
└── <RouterView>
    ├── WatchPage.vue
    │   ├── VideoPlayer.vue (Shaka Player container)
    │   ├── Video title + metadata
    │   ├── Channel info + SubscribeButton.vue
    │   ├── VideoDescription.vue (collapsible, linkified)
    │   ├── RelatedVideos.vue (horizontally scrollable shelf, paged)
    │   └── CommentSection.vue (sort toggle, "load more")
    │       └── CommentItem.vue × N
    │
    ├── SearchPage.vue
    │   ├── Search filters (chips/tabs: All, Videos, Channels)
    │   └── VideoGrid.vue (or Channel list, depending on filter)
    │
    ├── ChannelPage.vue
    │   ├── ChannelHeader.vue
    │   │   ├── Banner image
    │   │   ├── Avatar
    │   │   ├── Channel name + handle
    │   │   ├── Subscriber count
    │   │   └── SubscribeButton.vue
    │   ├── Tabs (Videos | Shorts | Playlists)
    │   │   ├── ChannelVideosTab.vue → VideoGrid.vue
    │   │   ├── ChannelShortsTab.vue → ShortCard.vue × N
    │   │   └── ChannelPlaylistsTab.vue → PlaylistCard.vue × N
    │
    ├── PlaylistPage.vue
    │   ├── Playlist header (cover, title, channel, counts)
    │   └── VideoGrid.vue (playlist videos)
    │
    ├── SubscriptionsPage.vue
    │   └── VideoGrid.vue (infinitely scrolling feed)
    │
    ├── ChannelsPage.vue
    │   ├── OPML import/export
    │   └── channel sections (unsubscribe + ChannelPlaylistShelf.vue)
    │
    └── (no auth pages — sign-in is a redirect to Authelia, triggered from
        Navbar → UserMenu.vue)
```

**The video grid.** `VideoGrid.vue` is shared by search, the subscription feed,
channel videos and playlist pages. It sizes its rows from the width it is given
rather than from a breakpoint table: `useElementSize` reads the grid's content
width, the column count is `floor((width + 16) / (280 + 16))` clamped to 1–5, and
every track is `1fr` with 16 px gaps. A 16:9 card therefore never gets narrower
than 280 px and a row never grows past five cards (the bilibili-style layout) —
a narrower window drops columns instead of shrinking the thumbnails. Wide
windows stop growing cards at 380 px: the grid is capped at five of those plus
the gaps and its own padding (1996 px) and centres that block, so the surplus
becomes space on both sides rather than a sixth column or a wall of oversized
thumbnails.

### 5.3 State Management (Pinia)

#### `authStore`
```typescript
interface AuthState {
  user: PublicUser | null
  loading: boolean
  isAuthenticated: ComputedRef<boolean>
}
// Actions: fetchMe(), signIn(), signOut()
// No tokens and no localStorage: the session lives in an HttpOnly cookie, so
// signIn() only navigates to GET /api/auth/login.
```

#### `subscriptionsStore`
```typescript
interface SubscriptionsState {
  channels: ChannelSubscription[]
  feed: Video[]
  feedLoading: boolean
}
// Actions: fetchSubscriptions(), subscribe(), unsubscribe(),
//          fetchFeed(), isSubscribed(channelId)
```

#### `settingsStore`
```typescript
interface SettingsState {
  preferences: Preferences   // { sponsorBlock: { enabled, categories } }
  source: "local" | "account"
  loaded: boolean
  saving: boolean
}
// Actions: load(), save(), setSponsorBlockEnabled(), setCategoryEnabled()
// Reads localStorage when signed out and GET /api/settings when signed in; a
// watcher on the auth user swaps source on sign-in/sign-out.
```

#### `playerStore`
```typescript
interface PlayerState {
  currentVideo: VideoDetails | null
  isPlaying: boolean
  volume: number
  quality: string
}
```

### 5.4 Composables

| Composable | Based on | Purpose |
|---|---|---|
| `useApi()` | Custom (fetch wrapper) | Typed API calls to backend, sends the session cookie |
| `useYouTube()` | Custom | Wraps `/api/youtube/*` endpoints |
| `useInfiniteScroll()` | VueUse `useInfiniteScroll` | Load more videos on scroll |
| `useYoutubePlayer()` | Custom (Shaka + googlevideo wrapper) | Initialise Shaka, wire ShakaPlayerAdapter + SabrStreamingAdapter, expose transport/track state for the control bar and apply the playback defaults |
| `useSponsorBlock()` | Custom | Fetch the current video's segments, answer "has playback entered a segment?", track undos |
| `useToast()` | Custom | Shared toast queue; action toasts (e.g. "Undo") live long enough to click |
| `useDark()` | VueUse `useDark` | Dark mode toggle, synced to localStorage + `<html>` class |
| `useMediaQuery()` | VueUse `useMediaQuery` | Responsive breakpoints for grid layout |
| `useFormatDuration()` | Custom | Format ISO 8601 / seconds → "12:34" |
| `useFormatCount()` | Custom | Format view counts → "1.2M views" |
| `useFormatDate()` | Custom | Relative dates → "3 days ago" |

### 5.5 Video Player Integration (SABR via googlevideo)

The player integration has three layers:

**Layer 1: ShakaPlayerAdapter** (implements `SabrPlayerAdapter` from googlevideo)

This is a custom class living in `src/streaming/ShakaPlayerAdapter.ts`. It bridges Shaka's networking engine to the SABR protocol. Based on googlevideo's [reference implementation](https://github.com/LuanRT/googlevideo/blob/main/examples/sabr-shaka-example/src/ShakaPlayerAdapter.ts).

```typescript
// streaming/ShakaPlayerAdapter.ts
import type { SabrPlayerAdapter, SabrFormat } from 'googlevideo/sabr-streaming-adapter'
import type { RequestMetadataManager } from 'googlevideo/utils'
import { CacheManager } from 'googlevideo/utils'
import { SabrUmpProcessor } from 'googlevideo/sabr-streaming-adapter'
import shaka from 'shaka-player/dist/shaka-player.ui'

export class ShakaPlayerAdapter implements SabrPlayerAdapter {
  private player: shaka.Player
  private requestMetadataManager: RequestMetadataManager
  private cache: CacheManager

  initialize(player: shaka.Player, metadataManager: RequestMetadataManager, cache: CacheManager) {
    this.player = player
    this.requestMetadataManager = metadataManager
    this.cache = cache

    // Register custom scheme handlers at PREFERRED priority to intercept
    // all Google Video segment requests before Shaka's default HTTP plugin
    const netEngine = player.getNetworkingEngine()!
    netEngine.registerScheme('http', this.makeSchemeHandler())
    netEngine.registerScheme('https', this.makeSchemeHandler())
  }

  private makeSchemeHandler() {
    // Returns a shaka.extern.SchemePlugin that:
    // 1. Wraps each segment request in fetch() with AbortController
    // 2. Adds proxy prefix to googlevideo URLs
    // 3. For UMP responses (content-type: application/vnd.yt-ump):
    //    - Creates a SabrUmpProcessor per request
    //    - Streams response body chunk-by-chunk into processor.processChunk()
    //    - When processChunk() returns { data, done: true }, aborts stream
    //    - Returns clean media data as shaka.extern.Response
    // 4. Falls back to arrayBuffer() for browsers without ReadableStream
  }

  getPlayerTime() { return this.player.getMediaElement().currentTime }
  getPlaybackRate() { return this.player.getPlaybackRate() }
  getBandwidthEstimate() { /* from Shaka stats */ }
  getActiveTrackFormats(active: SabrFormat, all: SabrFormat[]) { /* map Shaka variant tracks → SabrFormat */ }
  registerRequestInterceptor(fn) { /* delegate to Shaka NetworkingEngine */ }
  registerResponseInterceptor(fn) { /* delegate to Shaka NetworkingEngine */ }
  dispose() { /* unregister scheme handlers and filters */ }
}
```

**Layer 2: SabrStreamingAdapter** (from googlevideo)

The orchestrator that connects the player adapter to YouTube's SABR protocol. It:
- Attaches to the player adapter via `.attach(player)`
- Registers request interceptors that build `VideoPlaybackAbrRequest` protobufs
- Registers response interceptors that handle UMP parsing, redirects, context updates
- Manages ABR state, buffered ranges, and SABR session lifecycle

**Layer 3: useYoutubePlayer composable**

```typescript
// composables/useYoutubePlayer.ts
import { SabrStreamingAdapter } from 'googlevideo/sabr-streaming-adapter'
import { ShakaPlayerAdapter } from '@/streaming/ShakaPlayerAdapter'

export function useYoutubePlayer(containerRef: Ref<HTMLElement | null>) {
  const player = shallowRef<shaka.Player | null>(null)
  const sabrAdapter = shallowRef<SabrStreamingAdapter | null>(null)
  const playerAdapter = shallowRef<ShakaPlayerAdapter | null>(null)
  const error = ref<string | null>(null)
  const state = ref<'idle' | 'loading' | 'playing' | 'paused' | 'error'>('idle')

  async function loadVideo(videoId: string) {
    shaka.polyfill.installAll()

    // 1. Create Shaka player
    if (!player.value) {
      player.value = new shaka.Player()
      await player.value.attach(containerRef.value!)
      player.value.configure({
        streaming: {
          rebufferingGoal: 15,
          bufferBehind: 30,
        },
      })
    }

    // 2. Mint the PO token, then fetch the player response directly through
    //    the proxy with the token in serviceIntegrityDimensions
    const poToken = await getContentPoToken(videoId)
    const info = await innertube.getInfo(videoId, { po_token: poToken })
    const { server_abr_streaming_url, adaptive_formats } = info.streaming_data
    const ustreamerConfig = info.player_config.media_common_config
      .media_ustreamer_request_config.video_playback_ustreamer_config

    // 3. Create and wire adapters
    playerAdapter.value = new ShakaPlayerAdapter()
    sabrAdapter.value = new SabrStreamingAdapter({
      playerAdapter: playerAdapter.value,
      clientInfo,
      caching: { enabled: true },
    })

    sabrAdapter.value.setStreamingURL(server_abr_streaming_url)
    sabrAdapter.value.setUstreamerConfig(ustreamerConfig)
    sabrAdapter.value.setServerAbrFormats(adaptive_formats.map(buildSabrFormat))
    sabrAdapter.value.onMintPoToken(async () => poToken)

    // 4. Attach — this registers interceptors and starts the SABR handshake
    await sabrAdapter.value.attach(player.value)

    // 5. Load a placeholder manifest to kick off Shaka
    //    (Shaka needs a manifest; SABR interceptors handle the real segment fetching)
    await player.value.load(createPlaceholderManifest(formats))
  }

  return { player, error, state, loadVideo, play, pause, seek, setVolume }
}
```

**Manifest strategy:** Shaka Player needs a manifest to initialise its streaming engine. For SABR, we generate a minimal in-memory DASH manifest from the available formats (just enough for Shaka to create its Stream object and start requesting segments). The actual segment data comes from the SABR interceptors, which bypass Shaka's normal HTTP fetching. The manifest only needs to list the available tracks with correct MIME types, codecs, and bandwidths — segment URLs can be placeholder values since they'll be intercepted.

#### Playback recovery

Phones drop connections and suspend tabs, so a failed stream is not reported
right away (`src/streaming/playbackRecovery.ts`). The SABR adapter resends a
request that delivers no bytes for 10 s. After that the stream is resumed with
growing delays while the buffer keeps playing; once playback is stuck for 20 s
the video is reloaded at the same position with a new session. The error overlay
with **Try again** only appears when the reload fails too. Returning to the tab
or the network starts over.

On Apple devices `src/streaming/decodableFormats.ts` also drops formats the
browser has no decoder for, because Shaka's polyfill there accepts AV1 on
hardware without it.

#### Playback error reporting

A fatal playback error produces one canonical, versioned text block
(`src/diagnostics/playbackReport.ts`) rather than a bare message. The watch
page's overlay shows it behind **Copy error details**, logs it once with
`console.error`, and leaves it on `window.__yutooobPlaybackError` (text) and
`window.__yutooobPlaybackReport` (object) for `copy(window.__yutooobPlaybackError)`.

The report has four sections: **build** (commit, `-dirty` marker, version,
mode), **error** (Shaka severity/category/code with enum names, message, `data`
and stack), **playback** (tracks, timing, buffered ranges, SABR/PO-token setup,
backoff attempts) and **recent events** (a 40-entry ring in
`src/diagnostics/playbackDiagnostics.ts`, rendered as the last 20; the SABR
adapter records segment requests, UMP/stream-protection status and backoff
retries). URLs lose their query, token-ish keys are redacted and arrays/stacks
are truncated, so the block stays a few KB and safe to share.

The commit is a compile-time constant: `vite.config.ts` defines
`__APP_COMMIT__` from `YUTOOOB_COMMIT` (set by the flake's `shortRev` /
`dirtyShortRev`, and by Docker's build arg) or `git rev-parse` in a normal
checkout, degrading to `"unknown"`. The flake source is a git-filtered copy, so
the env var is the only way a Nix build can know its revision.

### 5.5.1 Control bar, menus and the playlist queue

The player draws its own chrome (`components/video/PlayerControls.vue`) over the
video element; the native controls are switched off in the composable. The
element itself is created once, imperatively, and reused when the next video of a
queue is selected, so the watch page only replaces itself with a skeleton for the
first video: unmounting the player subtree while it is playing would detach that
element and leave the audio running with a black picture. The default `dominik`
bar has the transport, time, seek track, captions icon, volume and a gear, with
quality and speed in the gear. The `text-heavy` bar keeps separate quality,
speed and subtitle labels on the bar.

Each menu is a single panel anchored to the button that opens it. Quality and
speed open from the bar in the text-heavy style and from the gear in the default
dominik style; subtitles open from their label or the captions button; the
speaker opens volume; and the gear also holds the Mirror/Loop/Autoplay toggles and
the audio tracks. The volume panel is the one vertical control in the bar: a
fader (a rotated range input, so it works in every
engine without `writing-mode` support) with the percentage above it and a mute
toggle beneath, sized to its contents like the others and anchored the same way. The panel is centred on its button (clamped to the player so a
button near the right edge cannot push it off-screen), sits flush with the top of
the progress line so the playtime stays visible, and is only as wide as its
entries. There is
no second level or back button — clicking elsewhere dismisses it. Everything
reads reactive state from `useYoutubePlayer`, which mirrors Shaka's variant, text
and audio tracks after every load and on `variantchanged`, `texttrackvisibility`
and `audiotrackchanged`.

Chapters come from YouTube's chapter markers. If the video has none, the watch
page parses a chapter list out of the description; without one there, it checks
the top-sorted comments in order for the first qualifying list. A fallback list
needs at least two timestamp-and-title lines (`0:00 Introduction`) and is
converted into ordinary chapter ranges with no thumbnails, so the chapter menu
uses its compact timestamp rows instead of stills.

The transport buttons (play/pause, previous, next) show their key in a hover
tooltip that shares the menus' anchor and styling. `usePlayerShortcuts` adds
Space (play/pause), `]` and `[` (next/previous playlist video), and ←/→ (seek five seconds) on `window`, so they work whatever has focus; it skips text fields,
modifier combinations and key repeats, and `preventDefault`s so Space neither
scrolls the page nor re-clicks a focused button.

Two details matter for SABR:

- **Quality pinning keeps the buffer.** `selectVariantTrack(track, true)` clears
  the buffer and makes Shaka re-initialise the stream, which the SABR server does
  not take kindly to (the next segment request comes back empty and surfaces as
  `Shaka Error 1002`). With `false`, the new rendition is fetched at the next
  segment boundary, exactly like an ABR switch.
- **The proxy filter is re-registered last on every load.** Playwright-style
  Shaka request filters run in registration order, and the SABR adapter
  re-registers its own filter on every `attach()`; the googlevideo→`/api/proxy`
  rewrite must therefore be unregistered and appended after each attach, or a
  second video in the same SPA session fetches googlevideo directly and dies on
  CORS.

The playlist queue lives in the watch page: cards inside a playlist carry
`?list=`, the page fetches that playlist (walking continuations to find a deep
link), and the step buttons move to the previous/next entry by pushing a new
`/watch?v=…&list=…` location. Each row names its channel and, when the playlist
row carries one, the view count. The step buttons are only drawn when stepping is
possible: a video opened without `list` shows neither, and the first and last
entries of a playlist show only the one that leads somewhere.

By default, videos open on their own. Enabling **Automatic channel playlists**
adds a queue without storing a playlist. YouTube generates several playlists
from a `UC…` channel id, and `ChannelVideosTab`
uses the long-form one: `UULF…` lists the channel's non-Shorts, non-live uploads
in upload order, so appending `?list=UULF…` to every card starts a transient
queue of that channel with the clicked video marked, and no playlist has to be
created or cached on our side. The all-uploads `UU…` mirror is deliberately not
used — it also holds the channel's Shorts and past live streams, which the
Videos tab never shows but which would appear as queue steps. Members-only
videos are in neither list (they never play anyway), so those clicks show the
queue without a current row.

With this setting enabled, search results, subscriptions, history and popular
videos also open in a channel queue. `VideoGrid` passes `autoPlaylist` to
`VideoCard`, which derives the playlist from each video's own channel id.
An explicit `listId` always wins, so playlist pages keep their own queue
regardless of the setting.

**Two layouts.** The watch page has a standard layout and a theater layout,
toggled by the last button in the bar (`theater` prop/emit on `PlayerControls`,
state owned by the page):

- **Standard (default):** a centred column (`mx-auto max-w-7xl`) holding the
  player, metadata, description, related shelf and comments. An active playlist
  takes a 360 px column to the right of the player (`lg:grid` two columns); on
  narrow screens, and whenever the page is narrower than `lg`, it falls under
  the player instead.
- **Theater:** the page container drops the max width, so the player fills the
  window — except that its width is capped at
  `calc((100dvh - 6rem) * 16 / 9)` (navbar plus page padding) and it centres
  itself, so a wide screen letterboxes the player rather than cutting its bottom
  off. The playlist renders under it as `PlaylistPanel`'s `horizontal`
  orientation — a sideways-scrolling strip of cards. A column has nowhere to go
  once the video is full width, which is why the panel changes shape rather than
  position.

The panel is one component with two orientations; only one instance is mounted
at a time (`useMediaQuery("(min-width: 1024px)")` picks the side column, theater
mode or a narrow window picks the strip), so the visible list is never doubled.

**Docking.** The player follows the reader: once the player slot has scrolled
past the fixed navbar (`rect.bottom <= header bottom`), the same shell element
is pinned with `fixed` to the bottom-right (16 px inset, `min(360px, 100vw-2rem)`
wide, `z-40` under the navbar) and keeps playing; as soon as any of it is back
on screen it returns to its slot. The slot keeps its `aspect-video` height
whether or not the shell is inside it, so docking never shifts the page. There
is one video element, so it cannot be shown twice — the trigger is therefore
"has left the viewport", not "is not fully visible", which also avoids a hole
where the player used to be. Fullscreen clears docking: there is nothing to
scroll past. In docked mode the bar is `compact`, which drops the quality and
subtitle shortcuts (they do not fit 360 px) and keeps transport, time, volume
and the gear.

The queue is also **shown** (`components/video/PlaylistPanel.vue`): a list of the
playlist's videos with the current one marked, its position ("4 / 143") and the
playlist's own title, linked back to `/playlist/:id`. On wide screens the panel
takes a 360 px column to the right of the player — the player shrinks to make
room, like YouTube's playlist column — and below 1280 px it moves under the
player, capped at 24 rem and scrolling internally. Its list keeps its own scroll
and nudges itself so the current row stays visible without ever scrolling the
page; reaching the bottom of the list pulls the next playlist page. A chip beside
Subscribe (`playlist-toggle`) shows the playlist title and position and
collapses or reopens the panel; the state is per visit, not a stored preference.
The subtitle leaves the channel out when the title already names it, so a
playlist titled after its channel does not print the channel twice.

### 5.6 Key shadcn-vue Components Used

| Component | Where | Purpose |
|---|---|---|
| `Button` | Everywhere | Primary actions |
| `Input` | SearchBar, Forms | Text input |
| `Card` | VideoCard, ChannelHeader | Content containers |
| `Dialog` | Auth modals, confirmation dialogs | Overlays |
| `DropdownMenu` | UserMenu, video actions | Context menus |
| `Tabs` | SubscriptionsPage, SearchPage | Tab navigation |
| `Skeleton` | VideoCard (loading state) | Loading placeholders |
| `Avatar` | Channel avatars, user menu | Circular images |
| `Badge` | Video duration, LIVE indicator | Inline labels |
| `Command` | Search suggestions | Search autocomplete |
| `Separator` | Layout dividers | Visual separation |
| `Tooltip` | Icon buttons | Hover labels |
| `Toast` (Sonner) | Subscribe/unsubscribe confirmations | Notifications |
| `AspectRatio` | Video thumbnails | 16:9 ratio enforcement |
| `Progress` | Video player buffer/loading | Playback progress indicator |

---

### 5.7 Brand mark

The icon is a `:^)` — a very pleased face — set in white inside a rounded red
pill: the play-button silhouette played as a parody rather than a logo. Its nose
is an upturned play button, which is the joke in one shape: the triangle that
normally sits in YouTube's button became the face's nose, and the face is what a
video frontend does to you anyway. Two square dots make the colon, a tall
parenthesis the mouth.

It is drawn as SVG (`public/favicon.svg`) with a 32 px PNG and an Apple touch
icon for browsers that do not take SVG favicons; the navbar renders the same file
instead of a `▶` glyph.

It is our own artwork. The placeholder it replaced was an unidentified
design-tool export (Figma node ids in the file, no licence), which is the one
thing the licence audit could not clear.

## 6. Data Flow Diagrams

### 6.1 Search Flow

```
User types in SearchBar
       │
       ▼
Vue Router → /search?q=hello+world
       │
       ▼
SearchPage.vue → useYouTube().search("hello world")
       │
       ▼
GET /api/youtube/search?q=hello+world
       │
       ▼
backend → innertube.search("hello world")
       │
       ▼
InnerTube API (proxied if browser, direct if server)
       │
       ▼
Parse response → Video[] (normalised JSON)
       │
       ▼
SearchPage renders VideoGrid → VideoCard × N
```

### 6.2 Video Playback Flow (SABR/UMP)

```
User clicks VideoCard
       │
       ▼
Vue Router → /watch?v=dQw4w9WgXcQ
       │
       ▼
WatchPage.vue → useYoutubePlayer().loadVideo("dQw4w9WgXcQ")
       │
       ├─────────────────────────────────────────────────────┐
       ▼                                                     ▼
GET /api/youtube/po-token/dQw4w9WgXcQ           GET /api/youtube/video/dQw4w9WgXcQ
  → load the watch page's BotGuard                 → innertube.getInfo(id)
    challenge, mint a video-bound token            → return { title, channel,
  → return { token }                                            description, ... }
       │                                                     │
       └────────────── merged in WatchPage ◄─────────────────┘
                              │
                              ▼
       innertube.getInfo(id, { po_token }) → serverAbrStreamingUrl,
         ustreamerConfig and formats (the browser talks to InnerTube directly
         through /api/proxy)
                              │
                              ▼
              SabrStreamingAdapter.attach(shakaPlayer)
                → ShakaPlayerAdapter registers scheme handlers
                → Request/response interceptors installed
                              │
                              ▼
              Shaka loads placeholder manifest → starts requesting segments
                              │
                              ▼
              Request interceptor: builds VideoPlaybackAbrRequest protobuf
                → POSTs to SABR endpoint via proxy
                              │
                              ▼
              Response interceptor: detects application/vnd.yt-ump
                → SabrUmpProcessor.processChunk() on stream
                → Extracts MEDIA_HEADER → MEDIA → MEDIA_END
                → Returns clean media data to Shaka
                → Aborts remaining stream (bandwidth saving)
                              │
                              ▼
              Shaka decodes and renders → <video> element
```

### 6.3 Auth Flow

```
Sign in:
  Browser            Backend                     Authelia
  GET /api/auth/login
    ───────────────▶  create state/nonce/PKCE
                      set yutooob_oidc cookie (10 min)
    ◀───────────────  302 Location: /api/oidc/authorization?...
    ─────────────────────────────────────────────────────▶  authenticate (SSO / MFA)
    ◀──────────────────────────────────────────────────────  302 /api/auth/callback?code&state
  GET /api/auth/callback?code&state
    ───────────────▶  verify state, exchange code (client_secret_post)
                                                    ─────▶  token endpoint
                                                    ◀─────   id_token + access_token
                      validate id_token (JWKS + nonce)
                      upsert user by (issuer, subject)
                      set yutooob_session cookie
    ◀───────────────  302 returnTo

Authenticated request:
  GET /api/auth/me          (cookie: yutooob_session)
    → middleware verifies the signed cookie → sets userId

Sign out:
  POST /api/auth/logout → clear cookie (Authelia session untouched)
```

---

## 7. Configuration & Environment

### Backend `.env`

```bash
PORT=3001
DATABASE_PATH=./data/yutooob.db
# For Turso Cloud production, set DATABASE_URL + DATABASE_AUTH_TOKEN instead
# DATABASE_URL=libsql://your-db.turso.io
# DATABASE_AUTH_TOKEN=your-token
# Authelia OIDC — no passwords are stored by Yutooob
OIDC_ISSUER=https://auth.home.5kw.li
OIDC_CLIENT_ID=yutooob
OIDC_CLIENT_SECRET=change-me
# The URI the browser sees; must be registered on the Authelia client.
OIDC_REDIRECT_URI=http://localhost:5173/api/auth/callback
OIDC_SCOPE=openid profile email groups

SESSION_SECRET=change-me-to-a-random-64-char-string
SESSION_TTL=7d
CORS_ORIGIN=http://localhost:5173
# Path prefix the app is served under, e.g. /youtube/. Defaults to /.
BASE_PATH=/

# Rate limiting: fixed window per client IP.
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX=600

# SponsorBlock: the server fetches and caches, the browser never asks.
SPONSORBLOCK_ENABLED=true
SPONSORBLOCK_API_URL=https://sponsor.ajay.app
SPONSORBLOCK_TTL_HOURS=24
SPONSORBLOCK_STALE_HOURS=168
# Enable only behind a reverse proxy that sets X-Forwarded-For.
TRUST_PROXY=false
```

### Frontend configuration

The SPA needs no environment variables: it calls `<base>api/...` on its own
origin and Vite proxies `/api` to the backend in development (`server.proxy` in
`vite.config.ts`). In production the reverse proxy serves the built SPA and
routes `<base>api/` to the backend.

### Hosting below a path

`BASE_PATH` (Nix: `services.yutooob.basePath`) serves the whole app under a
prefix such as `/youtube/`, decided at start-up rather than at build time:

- The build uses relative asset URLs, and `index.html` carries
  `<base href="/">`. Whoever serves `index.html` rewrites that to the prefix:
  the backend for `FRONTEND_DIR`, the web image's entrypoint, or the Nix
  module's `webRoot`. The same rewrite prefixes the root-relative `og:image`,
  since link preview scrapers ignore `<base href>`.
- The web app manifest and `sw.js` use relative URLs, so the installed app's
  scope and start URL are the prefix too.
- The frontend reads the prefix back from `document.baseURI`
  (`src/lib/basePath.ts`) for the router, API calls and the segment proxy.
- The backend mounts every route under the prefix and scopes cookies and
  sign-in redirects to it, so a reverse proxy in front forwards the path
  unchanged instead of stripping it.

---

## 8. Development Workflow

### Initial Setup

```bash
# 1. Clone and install
git clone <repo> yutooob && cd yutooob
pnpm install

# 2. Backend
cd packages/backend
cp .env.example .env
pnpm db:push                     # create/update database tables (from repo root)
pnpm dev                         # starts on :3001

# 3. Frontend (separate terminal, from the repo root)
pnpm dev:frontend                # starts on :5173

# 4. Optional: local OIDC provider for sign-in without Authelia
pnpm dev:idp                     # starts on :9091
```

### Package Scripts

**Root `package.json`:**
```json
{
  "private": true,
  "workspaces": ["packages/*"],
  "scripts": {
    "dev": "pnpm run --recursive dev",
    "dev:backend": "pnpm run -C packages/backend dev",
    "dev:frontend": "pnpm run -C packages/frontend dev",
    "dev:idp": "pnpm run -C packages/dev-idp dev",
    "build": "pnpm run --recursive build",
    "typecheck": "pnpm run --recursive typecheck",
    "lint": "pnpm run --recursive lint",
    "format:check": "pnpm run --recursive format:check",
    "db:push": "pnpm run -C packages/backend db:push",
    "db:studio": "pnpm run -C packages/backend db:studio",
    "test": "playwright test"
  }
}
```

**Backend scripts:**
```json
{
  "scripts": {
    "dev": "bun --watch --max-http-header-size=65536 src/index.ts",
    "build": "tsc",
    "start": "bun --max-http-header-size=65536 dist/index.js",
    "typecheck": "tsc --noEmit",
    "lint": "oxlint src",
    "db:push": "drizzle-kit push",
    "db:studio": "drizzle-kit studio"
  }
}
```

**Frontend scripts:**
```json
{
  "scripts": {
    "dev": "vite",
    "build": "vue-tsc -b && vite build",
    "lint": "oxlint src",
    "preview": "vite preview"
  }
}
```

---

## 9. Production Deployment

### Two containers, two images

The flake builds two runtime images with `dockerTools.buildLayeredImage`:

| Image | Contents | Port |
|---|---|---|
| `docker-backend` | Bun + `dist/`, `node_modules/`, `drizzle/` | 3001 |
| `docker-web` | nginx + the built SPA + `deploy/nginx.conf` | 80 |

The SPA is static and calls the API on its own origin, so nginx proxies `/api/`
to the backend and falls back to `index.html` for client-side routes. Video
segments arrive through `/api/proxy`, where buffering is disabled and the read
timeout raised so a long stream is not cut short.

The backend image runs the wrapped Bun server with `DATABASE_PATH=/data/yutooob.db`
and a `/data` volume; the web image contains nginx and the static SPA only.

The release workflow in `.github/workflows/release.yml` builds both only on
version tags (`v*`) and publishes
`ghcr.io/<owner>/<repo>-backend` and `ghcr.io/<owner>/<repo>-web` to GitHub
Container Registry (the version tag and `latest`). Locally, `nix build
.#docker-backend` or `nix build .#docker-web` produces a tarball that `docker
load -i` accepts.

`docker-compose.ghcr.yml` runs those published images with the same environment
and volume layout as the local-image compose. Both compose files include a test
Dex OIDC provider (`deploy/dex.yaml`) with a static test account, so the local
stack works without external Authelia:

```bash
cp docker.env.example .env
docker compose -f docker-compose.ghcr.yml up -d
```

Set `YUTOOOB_BACKEND_IMAGE` or `YUTOOOB_WEB_IMAGE` to pin a published tag or use
a different registry prefix.

### Schema on a fresh volume

Development uses `drizzle-kit push`, which diffs the schema against the live
database. A container starts against an empty volume, so it applies the committed
SQL migrations instead: `drizzle/0000_init.sql` runs through drizzle's libSQL
migrator before the server starts listening. Migration is opt-in with
`RUN_MIGRATIONS=true` (compose sets it) because the test suite creates its schema
with `push` and would otherwise see a clashing migration journal.

### Compose

For images built locally by Nix:

```bash
nix build .#docker-backend -o result-backend
nix build .#docker-web -o result-web
docker load -i result-backend
docker load -i result-web
cp docker.env.example .env
docker compose up -d
```

Both compose files interpolate the OIDC client values and `SESSION_SECRET`
with `:?`, so it refuses to start rather than booting half-configured. SQLite
lives on the `yutooob-data` volume: recreating the containers keeps users and
subscriptions.

### Behind TLS

Terminate HTTPS in front of the `web` container and keep `TRUST_PROXY=true` (as
compose does) so rate limits key on the forwarded client address. Register
`https://<host>/api/auth/callback` on the Authelia client, and set
`OIDC_REDIRECT_URI` to the same value.

### Desktop app

The Tauri app is a shell around the same backend and SPA. On start it picks a
free loopback port, spawns the Bun backend as a sidecar (or, during `tauri dev`,
the workspace Bun binary), and waits for it to listen. The window then loads
`http://127.0.0.1:<port>`, and the backend serves the built SPA from
`FRONTEND_DIR`. Keeping the SPA and API on the same origin means the existing
fetch calls, proxy URLs, and cookies need no desktop-specific branch.

Desktop mode sets `YUTOOOB_LOCAL=true`. The backend then skips OIDC, creates one
stable local user, and lets the normal per-user routes use that account. The
database lives under the Tauri app-data directory. `pnpm desktop:dev` builds and
stages the assets, then runs Tauri; `pnpm desktop:build` bundles the backend
into production JavaScript chunks (keeping only native addons and migrations),
stages the SPA, and copies the platform Bun binary as a Tauri sidecar before
bundling.
On Linux the bundle target is an AppImage; on Windows it is an NSIS `.exe`
installer; on macOS it is an Apple Silicon DMG plus an `.app.tar.gz` updater
bundle. Pushing a `v*` tag runs `.github/workflows/release.yml`: it builds the
desktop bundles on Ubuntu, Windows, and macOS, builds the Android APK with
Nix, and builds and publishes the container images to GHCR. The desktop
bundles, Android APK, and updater manifest are attached to the GitHub release;
the tag must match the desktop app version. The macOS build is ad-hoc signed
and not notarized, so its first launch needs approval under System Settings →
Privacy & Security. `just release major|minor|patch` bumps the
desktop version, commits it, tags it, and pushes the commit and tag to
GitLab (`origin`), which auto-pushes them to GitHub.

Release builds check the static updater manifest on the latest GitHub release
at startup. The check and the install prompt run in the Rust shell rather than
the SPA: the window loads the backend origin, and the served page has no Tauri
IPC access. If a newer version exists, a native dialog offers to install it;
accepting downloads the installer, verifies Tauri's signature with the public
key compiled into the app, installs it, and restarts into the new version. The
updater's Windows pre-exit hook stops the Bun sidecar before the installer
replaces its files. The release workflow signs the Linux, Windows, and macOS
bundles with `TAURI_SIGNING_PRIVATE_KEY` through
`pnpm desktop:build:release` and writes `latest.json` with each platform
updater's signature and download URL. Local
`pnpm desktop:build` builds stay keyless and skip updater artifacts. Debug
builds skip the startup check.

### Rate limits

Each API group has its own fixed window per client — `RATE_LIMIT_MAX` requests
per `RATE_LIMIT_WINDOW_MS` (default 600 per minute), with auth at a quarter of
that. Buckets are per process: several backend replicas each allow their own
budget, which is fine for a single-server deployment and avoids a Redis
dependency.

### NixOS

`flake.nix` pins nixpkgs to the nixos.org channel tarball and exposes:
`packages.default` (backend runtime plus the built SPA), `devShells.default`
(Node 24, Bun, pnpm, Playwright's browsers) and `nixosModules.default`.

The dependency tree is one `fetchPnpmDeps` derivation, addressed by the single
`pnpmDepsHash` in `flake.nix`, and every consumer installs from it offline
through `pnpmConfigHook`: the package, the type check, the linter, the formatter,
the production build and the browser suite all share it, so `nix flake check`
fetches nothing twice. The package derivation builds both packages, then drops
the dev dependency tree with a filtered `--prod --frozen-lockfile --offline
install` (`pnpm deploy` resolves against the registry, which a sandboxed build
cannot reach) before wrapping `bun dist/index.js` with `makeWrapper`.

`checks` is the offline gate — package, `tsc`, `oxlint`, `oxfmt`, `nixfmt` — and
is what `nix flake check` runs. The browser suite cannot be one: it exercises the
real app against YouTube, and sandboxed builds have no network. CI therefore
builds `packages.e2e-tree` (the checkout with node_modules installed offline) and
runs `pnpm test` from a dev shell, so dependencies and Chromium still come from
the store rather than from `pnpm install` on an alpine runner.

`nixosModules.default` runs the backend as a `yutooob` system user, applies
migrations on start, and reads the OIDC client secret and session secret through
systemd `LoadCredential`, so the service user never needs read access to those
files. The data directory is a systemd state directory under `/var/lib`, or an
arbitrary absolute path the unit is given write access to.

The module deliberately fronts nothing by default: `web.enable = false`, with the
README carrying the Caddy configuration (an alternate front is the common case).
When it is on, the module writes an nginx virtual host — the SPA from
`share/yutooob/web`, `/assets` cached immutably, `/api` proxied with buffering off
— and both `bindAddress` and `trustProxy` follow `web.enable`, so the backend is
never reachable around the front and the rate limiter sees real clients.

---

## 10. Implementation Phases

### Phase 1: Core Proxy + Backend Skeleton (Week 1) ✅
- [x] Monorepo setup (pnpm workspaces)
- [x] Backend: Hono server with proxy endpoint
- [x] Backend: YouTube.js session management + cache
- [x] Backend: `/api/youtube/search`, `/api/youtube/video/:id` endpoints
- [x] Frontend: Vite + Vue 3 + Tailwind + shadcn-vue scaffold
- [x] Frontend: Navbar layout
- [x] Frontend: VideoGrid + VideoCard (search-driven)

### Phase 2: Video Playback (Week 1-2) ✅
- [x] Frontend: ShakaPlayerAdapter class (implementing `SabrPlayerAdapter` interface)
- [x] Frontend: SABR/UMP response handling (SabrUmpProcessor integration for `application/vnd.yt-ump`)
- [x] Frontend: SabrStreamingAdapter wiring (attach, config, interceptors)
- [x] Backend: SABR streaming config endpoint (`/api/youtube/streaming/:id`)
- [x] Frontend: Placeholder manifest generation for Shaka initialisation
- [x] Frontend: WatchPage with VideoPlayer + SABR playback
- [x] Frontend: SearchPage with results

### Phase 3: User System (Week 2) ✅
- [x] Backend: Drizzle schema for the local user mirror (`users`)
- [x] Backend: Authelia OIDC relying party — `/login`, `/callback`, `/me`, `/logout`
- [x] Backend: `requireAuth` / `optionalAuth` middleware over the session cookie
- [x] Backend: User upsert keyed on `(issuer, subject)`, claims merged from userinfo
- [x] Frontend: Pinia authStore — cookie session, no tokens in the SPA
- [x] Frontend: UserMenu in Navbar with sign-in and sign-out
- [x] Test: fixture OIDC provider (`packages/dev-idp`) plus an end-to-end sign-in test

### Phase 4: Subscriptions (Week 2-3) ✅
- [x] Backend: Subscriptions table keyed on `(user_id, channel_id)`
- [x] Backend: Subscription CRUD endpoints
- [x] Backend: Subscription feed endpoint merging uploads newest first
- [x] Backend: `/api/youtube/channel/{id}` and `/channel/{id}/videos` with a shared cache
- [x] Frontend: Pinia subscriptionsStore
- [x] Frontend: SubscribeButton component
- [x] Frontend: SubscriptionsPage (feed + manage)
- [x] Frontend: ChannelPage
- [x] Test: subscription API contract and a subscribe-to-feed browser flow

### Phase 5: Polish (Week 3) ✅
- [x] Frontend: Dark mode toggle with persistence (VueUse `useDark`)
- [x] Frontend: Shared loading skeletons
- [x] Frontend: Error states inline, toasts for failed actions
- [x] Frontend: Infinite scroll on the search and subscription grids
- [x] Frontend: Responsive layout down to a phone
- [x] Backend: Rate limiting per client and per API group
- [x] Backend: Zod validation on every route, including path parameters
- [x] Production build + deployment docs (Nix images, compose, nginx)

### Phase 6: Comments and Descriptions (Week 4) ✅
- [x] Backend: full description from the watch page secondary info
- [x] Backend: `GET /api/youtube/comments/{videoId}` with sort and cursor paging
- [x] Backend: comment normalisation, header count carried through the cursor
- [x] Frontend: collapsible description with linkified URLs
- [x] Frontend: `CommentSection` with sort toggle, "load more", states
- [x] Frontend: `CommentItem` with pinned/creator/member/hearted markers
- [x] Test: comments API contract (paging, sorting, stale cursors, empty thread)
- [x] Test: watch page renders the description and comments

### Phase 7: Channel Tabs and Playlists (Week 4) ✅
- [x] Backend: `GET /youtube/channel/{id}/shorts` with cursor paging
- [x] Backend: `GET /youtube/channel/{id}/playlists` with cursor paging
- [x] Backend: `GET /youtube/playlist/{id}` with the header carried through the cursor
- [x] Backend: `hasShorts` / `hasPlaylists` on channel metadata
- [x] Frontend: shadcn Tabs on the channel page, lazy per tab
- [x] Frontend: ShortCard and PlaylistCard grids
- [x] Frontend: PlaylistPage and `/playlist/:id` route
- [x] Test: tab and playlist API contracts, channel tab switching and playlist navigation

### Phase 8: Landing Page, No Sidebar (Week 4) ✅
- [x] Frontend: Remove the sidebar; the navbar is the only chrome
- [x] Frontend: Remove the trending page and its `trending` search stand-in
- [x] Frontend: `/` redirects by session — subscriptions when signed in, the configured landing path otherwise
- [x] Backend: Drop `/youtube/trending` from the API contract
- [x] Test: anonymous and signed-in landing redirects

### Phase 9: Watch-Page Recommendations ✅
- [x] Backend: `GET /api/youtube/related/{videoId}` normalising the watch-next
      feed (lockup videos only, current video filtered, compact dates parsed)
- [x] Backend: cursor paging through `getWatchNextContinuation()`
- [x] Frontend: full-width player with a horizontally scrollable
      `RelatedVideos` shelf underneath, pulling more on scroll
- [x] Test: related API contract (shape, current-video exclusion, paging, stale
      cursor) and the watch-page shelf UI

### Phase 10: SponsorBlock ✅
- [x] Backend: `sponsor_segments` table (migration `0001`) and the cache service
- [x] Backend: TTL / stale-while-revalidate, `If-None-Match` revalidation,
      cached `404`, single-flight, token bucket and `429` backoff
- [x] Backend: `GET /api/sponsorblock/{videoId}`, config, OpenAPI, NixOS options
- [x] Frontend: `api.getSponsorSegments`, skip loop on the player's progress
      events, "Skipped · Undo" toast with per-video opt-out
- [x] Test: unit cache-band/token-bucket/skip selection, API against a local
      stub (`hit`, `404`, `429`, coalescing), UI skip + undo on the real player

### Phase 11: Settings ✅
- [x] Backend: `user_settings` table (migration `0002`), validated document,
      `GET`/`PUT /api/settings` behind the session
- [x] Frontend: preferences store that reads `localStorage` signed out and the
      account's document signed in, swapping on sign-in/sign-out
- [x] Frontend: `/settings` page with a SponsorBlock master switch and one
      switch per category; navbar entry
- [x] Player: skip loop honours the master switch (no fetch when off) and
      filters fetched segments by the chosen categories
- [x] Test: API auth/round-trip/validation, UI persistence for anonymous and
      signed-in viewers, and a category that is turned off not being skipped

### Phase 12: Player controls ✅
- [x] Frontend: custom control bar — transport, time, seek track, volume,
      Auto/Speed shortcuts, gear; native controls disabled
- [x] Frontend: quality menu (renditions plus Auto at the bottom), speed menu in
      0.25 steps, subtitle on/off/language, audio track picker
- [x] Frontend: gear toggles for Mirror, Loop and Autoplay, persisted with the
      rest of the settings
- [x] Frontend: playlist previous/next via `?list=`, with a continuation walk
      for deep links
- [x] Settings: playback defaults (quality ceiling, subtitle language, audio
      language, speed) applied on load; server-validated with the rest of the
      preference document
- [x] Fix: re-register the proxy filter after each SABR attach, and pin quality
      without clearing the buffer, so changing videos no longer fails with
      `Shaka Error 1002`
- [x] Test: bar/menus, seeking, mirror/loop persistence, subtitles, defaults and
      playlist stepping

### Phase 13: Subscription Feed Performance ✅
- [x] Backend: `channel_uploads` + `channel_videos` tables (migration `0003`),
      per channel and shared between users, replacing the 24-entry in-memory
      cache that a 131-channel feed thrashed on every load
- [x] Backend: merge the newest videos with one indexed SQL query (cap 120)
      instead of fetching, parsing and sorting every channel's whole page
- [x] Backend: stale-while-revalidate refresh at concurrency 12, in-flight
      dedupe per channel, and a six-hour backoff that records failed channels
- [x] Backend: warm the cache on import, on subscribe and at start-up
- [x] Backend + frontend: a large cold list answers `refreshing: true` after
      1.5 s and the store re-asks until the cache is full, so the first visit
      after an import shows cards immediately
- [x] Backend: bulk OPML insert (one query for existing ids, one insert) instead
      of a lookup and insert per channel
- [x] Backend: channels without a videos tab (`has_videos`) are cached as empty
      instead of erroring on every feed load
- [x] Test: existing feed paging/ordering contract still passes

### Phase 14: Playlist View ✅
- [x] Frontend: `PlaylistPanel` lists the active playlist beside the player on
      wide screens and under it otherwise, marking the current video
- [x] Frontend: position ("4 / 143"), playlist title linked to `/playlist/:id`,
      duration badges, lazy thumbnails
- [x] Frontend: clicking a row steps the watch page to that video and keeps the
      `?list=` context; the list follows the current video and pages in more
- [x] Frontend: a chip beside Subscribe collapses/reopens the panel
- [x] Test: panel appears for a playlist video, follows a click, hides and
      reopens, and is absent for a video watched on its own

### Phase 15: SABR Attestation Renewal ✅
- [x] Frontend: treat `STREAM_PROTECTION_STATUS` 2 as an attestation ask (not
      just 3), so the PO token is renewed instead of replayed
- [x] Frontend: rebuild the ABR request from a pre-rewrite snapshot with the
      fresh token and retry it (`MAX_ATTESTATION_ATTEMPTS`), applying the proxy
      rewrite to the rebuilt URL
- [x] Frontend: `sabrProtection.ts` classification (server error, redirect or
      context update, attestation, backoff, plain empty) with unit tests
- [x] Frontend: `sabr.attestationRetries` in the playback report
- [x] Test: stubbed `status: 2` segment response mints `?refresh=1` and the next
      segment body carries the new token; the test fails on the old behaviour

### Phase 16: PO Token and Reload Recovery ✅
- [x] Backend: fetch the watch page, the BotGuard interpreter and the Web
      Anti-Abuse API with a raised response header limit (`lib/httpText.ts`) —
      YouTube's ~19 KiB of headers exceeded Node's/undici's 16 KiB cap, so every
      mint failed with `Headers Overflow Error` and playback ran unattested until
      the server's cold-start budget ran out
- [x] Frontend: always register the PO token minter, tolerant of failures and
      with a 30 s cooldown, so attestation retries carry a token and a video
      whose first mint failed can still recover
- [x] Frontend: handle `RELOAD_PLAYER_RESPONSE` by re-requesting `/player` with
      the server's context and rebuilding the segment request, instead of
      handing Shaka an empty index response (`MP4_SIDX_WRONG_BOX_TYPE`, 3004)
- [x] Frontend: `sabrProtection.ts` tells redirect, context update and reload
      apart; `sabr.playbackReloads` in the playback report
- [x] Test: `fetchText` survives >16 KiB response headers where `fetch` does not;
      classifier tests cover the reload outcome

---

## 11. Open Design Decisions

The following decisions have clear defaults chosen above, but are worth calling out:

| Decision | Chosen Default | Alternative | Trade-off |
|---|---|---|---|
| **ORM** | Drizzle | Prisma | Drizzle is lighter, better SQLite support; Prisma has better tooling but heavier |
| **DB** | Turso (`@tursodatabase/database`) | better-sqlite3 / PostgreSQL / libsql | Turso native driver is a drop-in SQLite replacement; local file for dev, Turso Cloud for production scale — same Drizzle ORM dialect |
| **HTTP framework** | Hono | Express / Fastify | Hono is lighter; Express has more middleware ecosystem |
| **Video streaming** | SABR via googlevideo + Shaka | Plain DASH via Shaka only | SABR is more efficient (single request per segment, server-driven ABR) but requires custom ShakaPlayerAdapter |
| **YouTube.js location** | Server-side only | Both server (metadata) + browser (via proxy) | Server-only is simpler but puts more load on backend |
| **Sub feed strategy** | Per-channel fetch | YouTube subscription RSS / OAuth | Per-channel is simpler but slower for many subscriptions |
| **Auth** | OIDC (Authelia) + server session cookie | Local password accounts / forward-auth headers | Delegates SSO, MFA and lockout to the IdP already running in the lab; a JWT in localStorage would expose the token to XSS |
| **Comments** | Read-only, from the anonymous session | Posting via YouTube OAuth | Reading needs no credentials, but posting would need a YouTube account per user and a write-token flow Yutooob cannot do with OIDC alone; replies stay out of the flat comment contract |

---

## 12. Key Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| YouTube changes InnerTube API | App stops working | YouTube.js is actively maintained (5k+ stars, frequent releases). Pin version, monitor releases |
| IP rate limiting from YouTube | Temporary blocks | Cache aggressively, respect rate limits, rotate user agents |
| googlevideo SABR/UMP protocol changes | Playback breaks until adapter is updated | googlevideo library maintained alongside YouTube.js (same author); pin version, monitor releases |
| Shaka Player bundle size (~1.5MB) | Slow initial load | Dynamic import on WatchPage only (`import('shaka-player')`) |
| ShakaPlayerAdapter complexity | Hard to debug UMP parsing issues | Use googlevideo's reference ShakaPlayerAdapter as a starting point; add verbose logging for UMP part types |
| SABR session/PO token expiration | Mid-playback failures | SabrStreamingAdapter handles renegotiation; `onMintPoToken` callback triggers backend refresh |

---

## 13. References

- [YouTube.js](https://github.com/LuanRT/YouTube.js) — InnerTube client library (v17.2)
- [YouTube.js Browser Guide](https://ytjs.dev/guide/browser-usage.html)
- [YouTube.js Proxy Guide](https://ytjs.dev/guide/proxies.html)
- [Kira Demo](https://github.com/LuanRT/kira) — Official YouTube.js frontend demo (MIT); source of the adapted Shaka adapter
- [googlevideo](https://github.com/LuanRT/googlevideo) — SABR/UMP streaming library (v4.1)
- [googlevideo ShakaPlayerAdapter example](https://github.com/LuanRT/googlevideo/blob/main/examples/sabr-shaka-example/src/ShakaPlayerAdapter.ts) — Reference bridge implementation
- [shadcn-vue](https://www.shadcn-vue.com) — Vue component primitives
- [Shaka Player](https://github.com/shaka-project/shaka-player) — Media playback engine
- [Hono](https://hono.dev) — Web framework
- [Drizzle ORM](https://orm.drizzle.team) — TypeScript ORM
- [VueUse](https://vueuse.org) — Vue composition utilities

---

## 14. Provenance & Licensing

Yutooob is dual-licensed under the **Unlicense** or the **MIT License**, at the
user's option ([LICENSE](LICENSE)). Permissive terms are defensible here because
nothing copyleft is linked or ported: the only source-derived code is kira's, and
that is MIT. The trade-off is that a hosted fork may stay closed; that is
acceptable for a self-hosted project and easy to revisit.

### Where the code came from

The SABR player was ported from [kira](https://github.com/LuanRT/kira) (MIT,
Copyright © 2025 LuanRT) and then substantially reworked. Derived files, all
marked in their headers:

| File | Origin |
|---|---|
| `packages/frontend/src/streaming/ShakaPlayerAdapter.ts` | kira's `src/streaming/ShakaPlayerAdapter.ts` |
| `packages/frontend/src/utils/helpers.ts` | kira's `src/utils/helpers.ts` |
| `packages/frontend/src/composables/useInnertube.ts` | kira's `Platform.shim.eval` override and `__headers` encoding |
| `packages/backend/src/routes/proxy.ts` | kira's `proxy/deno.ts` (`__host`/`__headers` protocol) |

MIT sits inside the dual license: choosing MIT covers kira's terms as well, and
the only condition MIT imposes is that its copyright and permission notice travel
with copies of the code. They do: [NOTICE.md](NOTICE.md) reproduces the MIT terms
and each derived file points at it.

No code from Invidious or Invidious Companion is used, although both were read
for protocol behaviour. A textual comparison against their current trees found no
shared source — the only overlaps were YouTube/InnerTube vocabulary and
`youtubei.js`'s own `PlatformShim` API, which those projects use too. Reading is
not copying, so neither their AGPL-3.0 terms nor any other obligation follows
from it.

### Third-party obligations in the shipped bundle

The backend ships its `node_modules`, so dependency license files travel with it.
The frontend does not: it is a static bundle built by Vite. The build therefore
derives the set of packages actually compiled in from the module graph and emits
`licenses.txt` next to the assets
(`packages/frontend/build/thirdPartyLicenses.ts`). The flake's `build` check
asserts the file exists and mentions the Apache-2.0 dependency, so a bundle can
never be produced without its notices.

`googlevideo` is patched locally (`patches/README.md`). MIT permits that, but the
notice must say so — it does, and the patch's rationale is documented separately
from this design document.
