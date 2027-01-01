interface VideoFormatLike {
  mime_type: string;
  width?: number;
  height?: number;
  bitrate: number;
  fps?: number;
  has_video: boolean;
}

/**
 * Formats the device has no decoder for, as a `toDash` format filter.
 *
 * On Apple devices Shaka replaces `decodingInfo` with `isTypeSupported`, which
 * accepts AV1 on hardware that cannot decode it: the buffer fills and the
 * picture freezes. The prototype still has the browser's own answer.
 */
export async function findUndecodableFormats<T extends VideoFormatLike>(
  formats: T[],
): Promise<Set<T>> {
  const rejected = new Set<T>();
  const capabilities = navigator.mediaCapabilities;
  if (!navigator.vendor.includes("Apple") || !capabilities) return rejected;
  const decodingInfo = Object.getPrototypeOf(capabilities)
    .decodingInfo as MediaCapabilities["decodingInfo"];

  const videos = formats.filter((format) => format.has_video);
  await Promise.all(
    videos.map(async (format) => {
      try {
        const { supported } = await decodingInfo.call(capabilities, {
          type: "media-source",
          video: {
            contentType: format.mime_type,
            width: format.width || 64,
            height: format.height || 64,
            bitrate: format.bitrate || 1,
            framerate: format.fps || 30,
          },
        });
        if (!supported) rejected.add(format);
      } catch {
        // No answer is not a refusal; leave the decision to Shaka.
      }
    }),
  );

  // A manifest without video cannot play at all.
  if (rejected.size === videos.length) rejected.clear();
  return rejected;
}
