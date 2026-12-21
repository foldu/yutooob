/** The subset of YouTube's playability status needed to explain a refusal. */
export interface PlayabilityStatus {
  status?: string | null;
  reason?: string | null;
}

function withFullStop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * YouTube refused the network the backend proxy uses, not this video or the
 * player. Only the network can change that, so the overlay says so.
 */
export class YouTubeBlockedError extends Error {
  override name = "YouTubeBlockedError";
}

/** YouTube's "Sign in to confirm you're not a bot", in any of its languages seen so far. */
export function isYouTubeBotCheck(playability?: PlayabilityStatus | null): boolean {
  const reason = playability?.reason?.trim();
  return (
    playability?.status?.trim() === "LOGIN_REQUIRED" &&
    Boolean(reason) &&
    /not a bot|kein Bot/i.test(reason ?? "")
  );
}

/**
 * Turn a non-playable player response into an actionable message.
 *
 * YouTube's `LOGIN_REQUIRED` is commonly a bot check on the network address the
 * backend proxy uses. Reporting that as "No SABR streaming data" hides the real
 * cause, so the reason belongs in the player overlay.
 */
export function playbackUnavailableMessage(playability?: PlayabilityStatus | null): string | null {
  const status = playability?.status?.trim();
  const reason = playability?.reason?.trim();
  if (!status || status === "OK") return null;

  if (isYouTubeBotCheck(playability)) {
    return `YouTube is blocking this server with a bot check: "${reason}". The player is not broken. Try again later.`;
  }

  if (reason) {
    return `YouTube refused playback (${status}): ${withFullStop(reason)}`;
  }
  return `YouTube refused playback (${status}).`;
}

/** The error to fail playback with, or null when the response is playable. */
export function playbackRefusal(playability?: PlayabilityStatus | null): Error | null {
  const message = playbackUnavailableMessage(playability);
  if (!message) return null;
  return isYouTubeBotCheck(playability) ? new YouTubeBlockedError(message) : new Error(message);
}
