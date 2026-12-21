import { maxHeaderSize } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { config } from "./config.js";
import { auth } from "./routes/auth.js";
import { youtube } from "./routes/youtube.js";
import { proxy } from "./routes/proxy.js";
import { subscriptions } from "./routes/subscriptions.js";
import { sponsorblock } from "./routes/sponsorblock.js";
import { settings } from "./routes/settings.js";
import { progress } from "./routes/progress.js";
import { history } from "./routes/history.js";
import { popular } from "./routes/popular.js";
import { migrateToLatest } from "./db/index.js";
import { getInnertube } from "./services/youtube.js";
import { warmChannelUploads } from "./services/channelUploads.js";
import { listAllSubscribedChannelIds } from "./services/subscriptions.js";
import { ensureLocalUser } from "./services/users.js";
import { DEFAULT_MAX_RESPONSE_HEADERS } from "./lib/httpText.js";
import { logger } from "./lib/logger.js";
import { HttpError } from "./lib/errors.js";
import { injectBaseHref } from "./lib/basePath.js";
import { isValidLandingUrl } from "./lib/landingUrl.js";
import { rateLimit } from "./middleware/rateLimit.js";

// YouTube answers with 17–19 KiB of response headers (report-only CSP,
// `reporting-endpoints`, origin trials) and Node's parser, undici, and Bun's
// Node-compatible HTTP client all start at 16 KiB, which surfaces as
// `Headers Overflow Error` on every Innertube and BotGuard request. Every
// launcher therefore passes `--max-http-header-size=65536`; this warns when a
// new one forgets, because the symptom (unattested playback, metadata 500s)
// does not name the cause.
if (maxHeaderSize < DEFAULT_MAX_RESPONSE_HEADERS) {
  logger.warn(
    { maxHeaderSize },
    "HTTP response header limit is below YouTube's; start the backend with --max-http-header-size=65536",
  );
}

const root = new Hono();
// Every route below is registered under BASE_PATH.
const app = config.basePath === "/" ? root : root.basePath(config.basePath.slice(0, -1));

if (config.basePath !== "/") {
  root.get(config.basePath.slice(0, -1), (c) => c.redirect(config.basePath, 301));
}

// Global CORS for API routes
app.use(
  "/api/*",
  cors({
    origin: config.corsOrigin,
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["*"],
  }),
);

// Per-client request budgets. The proxy is exempt: one video is many segment
// requests, and a limiter there would break playback rather than protect it.
const limit = (max = config.rateLimit.max) =>
  rateLimit({ windowMs: config.rateLimit.windowMs, max, trustProxy: config.trustProxy });

// Separate buckets: a burst of sign-ins must not eat the YouTube budget.
app.use("/api/youtube/*", limit());
app.use("/api/subscriptions/*", limit());
app.use("/api/sponsorblock/*", limit());
app.use("/api/settings/*", limit());
// Saving every ten seconds of playback is normal here, not abuse.
app.use("/api/progress/*", limit());
app.use("/api/popular", limit());
app.use("/api/auth/*", limit(Math.max(10, Math.floor(config.rateLimit.max / 4))));

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.code, message: err.message }, err.status);
  }
  logger.error({ err }, "unhandled request error");
  return c.json({ error: "Internal Server Error", message: "Something went wrong" }, 500);
});

// Mount auth (Authelia OIDC relying party)
app.route("/api/auth", auth);

// Mount YouTube data routes
app.route("/api/youtube", youtube);

// Mount subscription routes (session cookie required)
app.route("/api/subscriptions", subscriptions);

// SponsorBlock segments, served from a server-side cache shared by all viewers
app.route("/api/sponsorblock", sponsorblock);

// Per-user preferences (session cookie required)
app.route("/api/settings", settings);

// Per-user playback positions (session cookie required)
app.route("/api/progress", progress);
app.route("/api/history", history);
app.route("/api/popular", popular);

// Same-origin CORS proxy for YouTube CDNs (googlevideo, ytimg, youtubei)
app.route("/api/proxy", proxy);

// Public client configuration. Fetched before sign-in, so it must stay
// unauthenticated; it only exposes values the browser renders anyway.
app.get("/api/config", (c) =>
  c.json({
    landingUrl: config.landingUrl,
    // The client skips the segment fetch entirely when this is off.
    sponsorBlock: { enabled: config.sponsorBlock.enabled },
  }),
);

// Health check
app.get("/api/health", (c) => c.json({ status: "ok" }));

// The desktop shell serves the already-built SPA from the local backend, making
// every API and proxied segment request same-origin. Only navigations fall back
// to index.html; a missing asset or API path stays a 404.
const frontendDir = config.frontendDir;
if (frontendDir) {
  const indexHtml = injectBaseHref(
    readFileSync(join(frontendDir, "index.html"), "utf8"),
    config.basePath,
  );
  const toFilePath = (path: string) => `/${path.slice(config.basePath.length)}`;
  const isFile = (filePath: string) => {
    const candidate = join(frontendDir, filePath);
    return existsSync(candidate) && statSync(candidate).isFile();
  };
  const staticFiles = serveStatic({ root: frontendDir, rewriteRequestPath: toFilePath });

  app.get("*", async (c, next) => {
    const filePath = toFilePath(c.req.path);
    if (filePath === "/api" || filePath.startsWith("/api/")) return next();
    if (filePath !== "/index.html" && isFile(filePath)) return staticFiles(c, next);
    if (extname(filePath) && filePath !== "/index.html") return next();
    // index.html is served from memory with the configured <base href>.
    return c.html(indexHtml, 200, { "Cache-Control": "no-cache" });
  });
}

// Start server
async function start(): Promise<void> {
  logger.info(
    {
      host: config.host,
      port: config.port,
      basePath: config.basePath,
      oidcIssuer: config.oidc.issuer,
    },
    "starting backend",
  );

  if (!config.local && !config.oidc.clientSecret) {
    logger.warn("OIDC_CLIENT_SECRET is not set; sign-in will fail until the client is configured");
  }

  const configuredLanding = process.env.LANDING_URL?.trim();
  if (configuredLanding && !isValidLandingUrl(configuredLanding)) {
    logger.warn(
      { landingUrl: configuredLanding, fallback: config.landingUrl },
      "LANDING_URL must be an in-app path; using the default instead",
    );
  }

  if (config.runMigrations) {
    await migrateToLatest();
    logger.info("database migrations applied");
  }

  if (config.local) {
    await ensureLocalUser();
  }

  // Pre-warm the YouTube.js session
  getInnertube().then(
    () => logger.info("YouTube.js session ready"),
    (err) => logger.error({ err }, "YouTube.js session init failed"),
  );

  // Pre-warm the subscription feed cache. Without this the first visit after a
  // restart fetches every subscribed channel before the page can render; with
  // it, the restart itself absorbs the work.
  void warmFeedCache();

  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    logger.info({ host: config.host, port: info.port }, "listening");
  });
}

/** Cap on channels warmed at boot, so a big instance does not stampede YouTube. */
const WARM_LIMIT = 500;

async function warmFeedCache(): Promise<void> {
  try {
    const channelIds = await listAllSubscribedChannelIds();
    if (channelIds.length === 0) return;
    await warmChannelUploads(channelIds.slice(0, WARM_LIMIT));
  } catch (err) {
    logger.warn({ err }, "subscription feed: cache warm failed");
  }
}

void start().catch((err) => {
  logger.error({ err }, "startup failed");
  console.error("[startup] failed:", err);
  process.exit(1);
});
