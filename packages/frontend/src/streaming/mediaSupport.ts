/**
 * Media playback capability checks that do not depend on Shaka Player.
 *
 * Shaka falls back to a native `<video src>` when the platform has no
 * MediaSource, which hands a DASH manifest to a browser that cannot decode it.
 * Checking first lets us pick the native progressive stream for those devices.
 */

interface MediaSourceLike {
  isTypeSupported(mimeType: string): boolean;
}

/** The MediaSource constructor the browser exposes, if it has MSE. */
export function mediaSourceConstructor(): MediaSourceLike | null {
  const win = (globalThis as any).window as
    | { MediaSource?: MediaSourceLike; ManagedMediaSource?: MediaSourceLike }
    | undefined;
  if (!win) return null;
  const ctor = win.ManagedMediaSource ?? win.MediaSource;
  return ctor && typeof ctor.isTypeSupported === "function" ? ctor : null;
}

/** True when the browser exposes Media Source Extensions. */
export function hasMediaSource(): boolean {
  return mediaSourceConstructor() !== null;
}

/** True when a `<video>` element reports it can decode this native format. */
export function canPlayNativeType(mimeType: string): boolean {
  if (!mimeType) return false;
  const doc = (globalThis as any).document as Document | undefined;
  if (!doc) return false;
  try {
    return doc.createElement("video").canPlayType(mimeType) !== "";
  } catch {
    return false;
  }
}

export interface ProgressiveFormatLike {
  itag?: number | string;
  /** YouTube.js Format uses snake_case; raw InnerTube JSON uses camelCase. */
  mime_type?: string;
  mimeType?: string;
  has_video?: boolean;
  has_audio?: boolean;
  hasVideo?: boolean;
  hasAudio?: boolean;
  height?: number;
  bitrate?: number;
  url?: string;
  signature_cipher?: string;
  signatureCipher?: string;
  cipher?: string;
  decipher?: (player?: unknown) => Promise<string> | string;
}

/** The MIME type of a progressive format, accepting both parsed and raw shapes. */
export function progressiveFormatMimeType(format: ProgressiveFormatLike): string {
  return String(format.mime_type ?? format.mimeType ?? "");
}

/** Does this format carry both video and audio (a progressive stream)? */
function isMuxedProgressiveFormat(format: ProgressiveFormatLike): boolean {
  const mime = progressiveFormatMimeType(format).toLowerCase();
  const hasVideo =
    format.has_video === true || format.hasVideo === true || mime.startsWith("video/");
  const hasAudio =
    format.has_audio === true ||
    format.hasAudio === true ||
    /(?:mp4a|opus|vorbis|ac-3|ec-3)/i.test(mime);
  const hasSource =
    typeof format.decipher === "function" ||
    Boolean(format.url || format.signature_cipher || format.signatureCipher || format.cipher);
  return hasVideo && hasAudio && hasSource;
}

/**
 * Progressive (muxed) streams ordered best first, for browsers without MSE.
 *
 * Progressive YouTube formats top out at 720p (usually only 360p), but they
 * can be handed straight to a `<video>` element with no MSE support.
 */
export function chooseProgressiveFormats<T extends ProgressiveFormatLike>(
  formats: T[] | null | undefined,
): T[] {
  return (formats ?? [])
    .filter(isMuxedProgressiveFormat)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
}
