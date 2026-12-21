import { JSDOM } from "jsdom";
import { BotGuardClient } from "bgutils-js/botguard";
import { WebPoMinter } from "bgutils-js/webpo";
import type { WebPoSignalOutput } from "bgutils-js/shared-types";
import { getHeaders, parseLooseJSON, USER_AGENT } from "bgutils-js/utils";
import { fetchText } from "../lib/httpText.js";
import { logger } from "../lib/logger.js";

/**
 * PO tokens (Proof of Origin) for SABR playback.
 *
 * YouTube answers a SABR request without a token with a short
 * `streamProtectionStatus: 2` part and no media, so protected videos cannot
 * play at all. Minting a token means running Google's BotGuard VM and
 * exchanging its snapshot for an integrity token at the Web Anti-Abuse API,
 * then minting a token bound to the video id.
 *
 * Details that decide whether the streaming server accepts the result:
 *
 * - The challenge has to come from a YouTube *watch page*: its `window.ytAtN`
 *   payload, together with that page's `ytcfg`. A challenge fetched through
 *   `/youtubei/v1/att/get` produces tokens the server always treats as a cold
 *   start, i.e. `streamProtectionStatus` never leaves 2.
 * - BotGuard reads its `EVENT_ID` from `yt.config_`, so the page's config has
 *   to be installed on the global object before the interpreter runs.
 * - A BotGuard VM is single-use for minting. Each snapshot it takes grows an
 *   internal buffer, and a token minted from a later snapshot is longer and is
 *   refused by the streaming server. A *minter* (one snapshot) can mint any
 *   number of tokens, which is how YouTube's own player works, but a new
 *   minter needs a new VM — not another snapshot of the old one.
 * - The Web Anti-Abuse API occasionally answers with a *non-attested*
 *   integrity token (68 bytes instead of the attested 66). Tokens minted from
 *   it are refused as a cold start, so a fresh VM is tried again before such a
 *   minter is used.
 *
 * The VM needs a browser-ish global scope, so it runs against a jsdom window in
 * this process rather than in every visitor's browser: the result is
 * content-bound, not user-bound, and therefore cacheable and shareable.
 */

/** Public web key YouTube's own player uses for the Web Anti-Abuse API. */
const WAA_REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";

/** Refresh the minting machinery before the integrity token's own lifetime. */
const REFRESH_AFTER_MS = 55 * 60 * 1000;

/** Tokens are cheap to keep and bound to one video each. */
const TOKEN_TTL_MS = 30 * 60 * 1000;
const TOKEN_CACHE_LIMIT = 200;

/**
 * A watch page's challenge and `ytcfg` are reusable for many VMs; refetching
 * them for every minter would cost a full page load. They age out with the
 * page load they came from.
 */
const CHALLENGE_TTL_MS = 30 * 60 * 1000;
const CHALLENGE_CACHE_LIMIT = 8;

/**
 * Byte length of the Web Anti-Abuse API's *attested* integrity token. The
 * non-attested variant is two bytes longer and yields tokens the streaming
 * server refuses with `streamProtectionStatus: 2`.
 */
export const ATTESTED_INTEGRITY_TOKEN_BYTES = 66;

/** How often a fresh BotGuard VM is tried when the API answers non-attested. */
const MINTER_ATTEMPTS = 8;

// Retry a degraded minter only when another video needs a token.
const DEGRADED_MINTER_TTL_MS = 2 * 60 * 1000;

interface CachedToken {
  token: string;
  expiresAt: number;
  mintedBy: Minter;
}

interface Challenge {
  /** The watch page's `ytcfg`, which BotGuard reads as `yt.config_`. */
  config: Record<string, unknown>;
  /** Evaluated to install the VM as `globalThis[globalName]`. */
  interpreterSource: string;
  globalName: string;
  program: string;
  expiresAt: number;
}

interface Minter {
  mint(videoId: string): Promise<string>;
  expiresAt: number;
}

interface IntegrityTokenData {
  integrityToken: string;
  estimatedTtlSecs: number;
  mintRefreshThreshold: number;
  websafeFallbackToken?: string;
}

const tokens = new Map<string, CachedToken>();
const challenges = new Map<string, Challenge>();
const challengeRequests = new Map<string, Promise<Challenge>>();

let minter: Minter | null = null;
let minterPromise: Promise<Minter> | null = null;
/** Bumped when a minter is discarded, so an in-flight build cannot revive it. */
let minterGeneration = 0;
let dom: JSDOM | null = null;

/** Name the installed BotGuard interpreter publishes on the global object. */
let vmGlobalName: string | null = null;

/** BotGuard runs on globals, so only one VM may be built at a time. */
let vmQueue: Promise<unknown> = Promise.resolve();

function exclusive<T>(operation: () => Promise<T>): Promise<T> {
  const result = vmQueue.then(operation, operation);
  vmQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Byte length of a base64url integrity token. The API tags the token variant by
 * length, so this is how an attested one is told apart.
 */
export function integrityTokenByteLength(token: string): number {
  return Buffer.from(token, "base64url").length;
}

/** Whether the Web Anti-Abuse API issued an attested integrity token. */
export function isAttestedIntegrityToken(token: string): boolean {
  return integrityTokenByteLength(token) === ATTESTED_INTEGRITY_TOKEN_BYTES;
}

/**
 * BotGuard's interpreter expects a browser global scope. jsdom supplies one;
 * the globals stay assigned because the mint function closes over the VM.
 */
function ensureBrowserGlobals(): JSDOM {
  if (dom) return dom;

  dom = new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>", {
    url: "https://www.youtube.com/",
    referrer: "https://www.youtube.com/",
    resources: {
      userAgent: USER_AGENT,
    },
  });

  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    origin: dom.window.origin,
  });
  if (!Reflect.has(globalThis, "navigator")) {
    Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator });
  }

  return dom;
}

/**
 * Install a *fresh* BotGuard VM from the challenge's interpreter and return the
 * client that drives it. The previous VM is dropped first: its snapshots grow
 * an internal buffer, so reusing it would produce longer, refused tokens.
 */
async function createBotGuardVm(challenge: Challenge): Promise<BotGuardClient> {
  const page = ensureBrowserGlobals();

  if (vmGlobalName) delete (globalThis as Record<string, unknown>)[vmGlobalName];

  // The interpreter reads `yt.config_.EVENT_ID` from the page config.
  const config = { config_: challenge.config };
  Object.assign(globalThis, { yt: config });
  (page.window as Record<string, unknown>).yt = config;

  new Function(challenge.interpreterSource)();
  vmGlobalName = challenge.globalName;

  return BotGuardClient.create({
    program: challenge.program,
    globalName: challenge.globalName,
    globalObject: globalThis,
  });
}

/**
 * Read a video's watch page and pull out the attestation challenge, the
 * `ytcfg` it was issued with, and the interpreter that runs it. All three are
 * only usable together.
 */
async function fetchChallenge(videoId: string): Promise<Challenge> {
  // `fetch` cannot be used here: YouTube answers a browser user agent with
  // roughly 17–19 KiB of response headers and Node's parser (and undici) stops
  // at 16 KiB, which surfaced as `Headers Overflow Error` and left the whole
  // SABR session unattested. See `lib/httpText.ts`.
  const response = await fetchText(
    `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
    {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
        "user-agent": USER_AGENT,
      },
    },
  );

  if (!response.ok) {
    throw new Error(`YouTube watch page answered ${response.status}`);
  }
  const html = response.text;

  const configText = html.match(/ytcfg\.set\(({.+?})\);/s)?.[1];
  if (!configText) throw new Error("YouTube watch page carries no ytcfg");

  // The page hands BotGuard its challenge as `window.ytAtN({'R': '<json>'})`.
  const attestationText = html.match(/window\.ytAtN\(\s*({[\s\S]*?})\s*\)/)?.[1];
  if (!attestationText) throw new Error("YouTube watch page carries no attestation challenge");

  const attestation = parseLooseJSON(attestationText) as any;
  const challenge = attestation?.R?.bgChallenge;
  const interpreterUrl =
    challenge?.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
  if (!challenge?.program || !challenge?.globalName || !interpreterUrl) {
    throw new Error("YouTube watch page's attestation challenge is incomplete");
  }

  const interpreter = await fetchText(
    interpreterUrl.startsWith("//") ? `https:${interpreterUrl}` : interpreterUrl,
  );
  if (!interpreter.ok) {
    throw new Error(`Could not load the BotGuard interpreter (${interpreter.status})`);
  }

  return {
    config: JSON.parse(configText),
    interpreterSource: interpreter.text,
    globalName: String(challenge.globalName),
    program: String(challenge.program),
    expiresAt: Date.now() + CHALLENGE_TTL_MS,
  };
}

async function getChallenge(videoId: string): Promise<Challenge> {
  const cached = challenges.get(videoId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const pending = challengeRequests.get(videoId);
  if (pending) return pending;

  const request = fetchChallenge(videoId)
    .then((challenge) => {
      while (challenges.size >= CHALLENGE_CACHE_LIMIT) {
        const oldest = challenges.keys().next().value;
        if (oldest === undefined) break;
        challenges.delete(oldest);
      }
      challenges.set(videoId, challenge);
      return challenge;
    })
    .finally(() => challengeRequests.delete(videoId));

  challengeRequests.set(videoId, request);
  return request;
}

async function generateIntegrityToken(botguardResponse: string): Promise<IntegrityTokenData> {
  const response = await fetchText("https://www.youtube.com/api/jnn/v1/GenerateIT", {
    method: "POST",
    headers: getHeaders() as Record<string, string>,
    body: JSON.stringify([WAA_REQUEST_KEY, botguardResponse]),
    maxBytes: 256 * 1024,
  });

  if (!response.ok) {
    throw new Error(`Web Anti-Abuse API answered ${response.status}`);
  }

  const [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] = JSON.parse(
    response.text,
  ) as [string, number, number, string | undefined];
  if (!integrityToken) {
    throw new Error("Web Anti-Abuse API returned no integrity token");
  }

  return { integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken };
}

function mintingTtlMs(estimatedTtlSecs: number): number {
  return Number.isFinite(estimatedTtlSecs) && estimatedTtlSecs > 0
    ? Math.min(estimatedTtlSecs * 1000, REFRESH_AFTER_MS)
    : REFRESH_AFTER_MS;
}

function makeMinter(webPoMinter: WebPoMinter, estimatedTtlSecs: number, attested: boolean): Minter {
  const lifetime = mintingTtlMs(estimatedTtlSecs);
  return {
    mint: (contentId: string) => webPoMinter.mintAsWebsafeString(contentId),
    expiresAt: Date.now() + (attested ? lifetime : Math.min(lifetime, DEGRADED_MINTER_TTL_MS)),
  };
}

/**
 * Build a minter from a freshly installed BotGuard VM.
 *
 * The Web Anti-Abuse API occasionally issues a non-attested integrity token;
 * tokens minted from it are refused by the streaming server. When that happens
 * the VM is rebuilt and the snapshot taken again, which is the only thing that
 * changes the outcome.
 */
async function createMinter(videoId: string): Promise<Minter> {
  return exclusive(async () => {
    const started = Date.now();
    let lastMinter: Minter | null = null;

    for (let attempt = 1; attempt <= MINTER_ATTEMPTS; attempt += 1) {
      const challenge = await getChallenge(videoId);
      const botGuard = await createBotGuardVm(challenge);

      // BotGuard fills this array with a function that produces the minter.
      const webPoSignalOutput: WebPoSignalOutput = [];
      const botguardResponse = await botGuard.snapshot({ webPoSignalOutput });
      const integrity = await generateIntegrityToken(botguardResponse);
      const attested = isAttestedIntegrityToken(integrity.integrityToken);

      const webPoMinter = await WebPoMinter.create(integrity, webPoSignalOutput);
      const created = makeMinter(webPoMinter, integrity.estimatedTtlSecs, attested);
      if (attested) {
        logger.info({ videoId, attempt, ms: Date.now() - started }, "PO token minter ready");
        return created;
      }

      lastMinter = created;
      logger.warn(
        {
          videoId,
          attempt,
          integrityTokenBytes: integrityTokenByteLength(integrity.integrityToken),
        },
        "PO token minter is not attested; retrying with a fresh BotGuard VM",
      );
    }

    // Every attempt came back non-attested: keep the last minter (unprotected
    // videos do not need a token, and protected ones will ask for a renewal),
    // and drop the challenge so the next call starts from a fresh page load.
    challenges.delete(videoId);
    logger.error(
      { videoId, attempts: MINTER_ATTEMPTS },
      "PO token minter stayed non-attested; serving its tokens anyway",
    );
    if (!lastMinter) throw new Error("Could not create a PO token minter");
    return lastMinter;
  });
}

async function getMinter(videoId: string): Promise<Minter> {
  if (minter && minter.expiresAt > Date.now()) return minter;
  if (minterPromise) return minterPromise;

  const generation = minterGeneration;
  const request = createMinter(videoId)
    .then((created) => {
      if (generation === minterGeneration) minter = created;
      return created;
    })
    .finally(() => {
      // A discarded build must not clear the promise of the build that
      // replaced it.
      if (minterPromise === request) minterPromise = null;
    });
  minterPromise = request;
  return request;
}

/**
 * Drop the cached minter. Called when the streaming server refused freshly
 * minted tokens: at that point the minter's BotGuard snapshot is suspect, and
 * rebuilding it (a new VM) is the only way to mint a token the server accepts.
 */
function discardMinter(): void {
  minter = null;
  minterPromise = null;
  minterGeneration += 1;
}

function pruneTokens(now: number): void {
  for (const [videoId, cached] of tokens) {
    if (cached.expiresAt <= now) tokens.delete(videoId);
  }
  while (tokens.size >= TOKEN_CACHE_LIMIT) {
    const oldest = tokens.keys().next().value;
    if (oldest === undefined) break;
    tokens.delete(oldest);
  }
}

/**
 * Mint (or reuse) the content-bound PO token for one video. Returns null when
 * minting is unavailable; playback of unprotected videos still works then.
 *
 * `refresh` drops the cached token first. The player asks for that when the
 * streaming server rejects the attestation: reusing the same token would keep
 * being rejected, and only a newly minted one can recover the session. The
 * minter that minted the refused token is dropped too, because a minter whose
 * tokens are all refused cannot be fixed by minting another token from it.
 */
export async function getPoToken(
  videoId: string,
  options: { refresh?: boolean } = {},
): Promise<string | null> {
  const now = Date.now();
  if (options.refresh) {
    const refused = tokens.get(videoId);
    tokens.delete(videoId);
    // A replacement minter is not the one that failed.
    if (!refused || refused.mintedBy === minter) discardMinter();
  }
  const cached = tokens.get(videoId);
  if (cached && cached.expiresAt > now) return cached.token;

  try {
    const minting = await getMinter(videoId);
    const token = await minting.mint(videoId);

    pruneTokens(now);
    tokens.set(videoId, { token, expiresAt: now + TOKEN_TTL_MS, mintedBy: minting });
    return token;
  } catch (err) {
    logger.warn({ err, videoId }, "PO token minting failed");
    return null;
  }
}
