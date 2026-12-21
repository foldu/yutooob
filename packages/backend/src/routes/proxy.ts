import { type IncomingHttpHeaders } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

import { Hono } from "hono";
import { config } from "../config.js";
import { DEFAULT_MAX_RESPONSE_HEADERS } from "../lib/httpText.js";
import { proxyHeaders } from "../lib/proxyHeaders.js";
import { logger } from "../lib/logger.js";

/**
 * Same-origin CORS proxy for YouTube CDNs.
 *
 * The browser cannot fetch `googlevideo.com` segments or some InnerTube
 * endpoints directly because they don't send CORS headers. Requests arrive
 * here as `/api/proxy/<path>?__host=<target host>` so the browser sees a
 * same-origin URL; we rebuild the upstream request and stream it back.
 *
 * Header handling follows kira's companion proxy
 * (https://github.com/LuanRT/kira — MIT, Copyright (c) 2025 LuanRT; see
 * docs/NOTICE.md): YouTube.js serialises the headers it wants into `__headers` (the
 * browser cannot send some of them). These take precedence over browser defaults.
 *
 * Request bodies are buffered rather than streamed. Chromium only supports
 * streamed request uploads over HTTP/2, so forwarding a ReadableStream here
 * makes it fail with net::ERR_ALPN_NEGOTIATION_FAILED.
 *
 * The upstream is a plain `https.request` rather than `fetch`. YouTube sends
 * roughly 17 KiB of response headers for a browser user agent — report-only
 * CSP and connection-allowlist policies — and Node's parser, undici, and Bun's
 * Node-compatible client all start at a 16 KiB limit. `fetch` surfaced that as
 * a thrown request, so the proxy answered 502 and player creation failed with
 * "Failed to get player id". The `http` module takes the limit per request,
 * which keeps this working under both runtimes.
 */

const proxy = new Hono();

const PREFIX = `${config.basePath}api/proxy`;

const MAX_REDIRECTS = 5;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

/** Small pool; the proxy talks to the same handful of hosts on every request. */
const upstreamAgent = new Agent({ keepAlive: true });

/** Query params that control the proxy itself, not the upstream request. */
const CONTROL_PARAMS = new Set(["__host", "__headers"]);

/**
 * Only a small whitelist of response headers is forwarded. `content-length`
 * and `content-encoding` are deliberately omitted: fetch() transparently
 * decompresses the upstream body, so the upstream values would be wrong.
 */
const PASS_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "accept-ranges",
  "content-range",
];

proxy.all("*", async (context) => {
  const requestUrl = new URL(context.req.url);
  const host = requestUrl.searchParams.get("__host");

  if (!host) {
    return context.text(
      "Request is formatted incorrectly. Please include __host in the query string.",
      400,
    );
  }

  const path = requestUrl.pathname.slice(PREFIX.length) || "/";
  const upstreamUrl = new URL(`https://${host}${path}`);

  requestUrl.searchParams.forEach((value, key) => {
    if (!CONTROL_PARAMS.has(key)) upstreamUrl.searchParams.set(key, value);
  });

  let headers: Headers;
  try {
    headers = proxyHeaders(context.req.raw.headers, requestUrl.searchParams.get("__headers"));
  } catch {
    return context.text("Invalid proxy headers", 400);
  }

  if (host.includes("youtube")) {
    headers.set("origin", "https://www.youtube.com");
    headers.set("referer", "https://www.youtube.com/");
  }

  let body: Buffer | undefined;
  if (context.req.method !== "GET" && context.req.method !== "HEAD") {
    body = Buffer.from(await context.req.arrayBuffer());
  }

  try {
    const upstream = await requestUpstream(
      upstreamUrl,
      context.req.method,
      Object.fromEntries(headers),
      body,
    );

    const responseHeaders = new Headers();
    for (const name of PASS_RESPONSE_HEADERS) {
      const value = upstream.headers[name];
      if (typeof value === "string") responseHeaders.set(name, value);
    }

    return new Response(Readable.toWeb(upstream.stream) as ReadableStream, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (err) {
    logger.error({ err, url: upstreamUrl.toString() }, "proxy request failed");
    return context.text("Proxy request failed", 502);
  }
});

interface UpstreamResponse {
  status: number;
  headers: IncomingHttpHeaders;
  stream: Readable;
}

/**
 * Send one upstream request, following redirects the way `fetch` would.
 *
 * The response body is handed back unread so the caller can stream it out
 * without buffering a video segment in memory.
 */
function requestUpstream(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  redirects = 0,
): Promise<UpstreamResponse> {
  return new Promise((resolve, reject) => {
    const outgoing = { ...headers };
    if (body === undefined) delete outgoing["content-length"];
    else outgoing["content-length"] = String(body.length);

    const req = httpsRequest(
      url,
      {
        method,
        headers: outgoing,
        agent: upstreamAgent,
        maxHeaderSize: DEFAULT_MAX_RESPONSE_HEADERS,
      },
      (res) => {
        const status = res.statusCode ?? 502;
        const location = res.headers.location;

        if (REDIRECT_CODES.has(status) && location && redirects < MAX_REDIRECTS) {
          res.resume();
          // 303 always drops the body; 301 and 302 do the same for POST, which
          // only the InnerTube calls use.
          const toGet =
            status === 303 ||
            ((status === 301 || status === 302) && method !== "GET" && method !== "HEAD");
          resolve(
            requestUpstream(
              new URL(location, url),
              toGet ? "GET" : method,
              outgoing,
              toGet ? undefined : body,
              redirects + 1,
            ),
          );
          return;
        }

        resolve({ status, headers: res.headers, stream: res });
      },
    );

    req.on("error", reject);

    if (body) req.write(body);
    req.end();
  });
}

export { proxy };
