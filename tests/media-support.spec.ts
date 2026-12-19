import { afterEach, expect, test } from "@playwright/test";

import {
  canPlayNativeType,
  chooseProgressiveFormats,
  hasMediaSource,
  mediaSourceConstructor,
  progressiveFormatMimeType,
} from "../packages/frontend/src/streaming/mediaSupport";

const scope = globalThis as any;
const originalWindow = scope.window;
const originalDocument = scope.document;

afterEach(() => {
  if (originalWindow === undefined) delete scope.window;
  else scope.window = originalWindow;
  if (originalDocument === undefined) delete scope.document;
  else scope.document = originalDocument;
});

test("progressive formats keep only muxed streams and sort them best first", () => {
  const formats = [
    {
      itag: 18,
      mime_type: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
      has_video: true,
      has_audio: true,
      height: 360,
      bitrate: 500_000,
      signature_cipher: "s=...",
      decipher: () => "https://example.test/18",
    },
    {
      itag: 22,
      mime_type: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
      has_video: true,
      has_audio: true,
      height: 720,
      bitrate: 2_000_000,
      url: "https://example.test/22",
    },
    {
      itag: 137,
      mime_type: 'video/mp4; codecs="avc1.640028"',
      has_video: true,
      has_audio: false,
      height: 1080,
      bitrate: 5_000_000,
      url: "https://example.test/137",
    },
    {
      itag: 140,
      mime_type: 'audio/mp4; codecs="mp4a.40.2"',
      has_video: false,
      has_audio: true,
      bitrate: 128_000,
      url: "https://example.test/140",
    },
    {
      itag: 19,
      mime_type: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
      has_video: true,
      has_audio: true,
      height: 360,
      bitrate: 900_000,
      url: "https://example.test/19",
    },
    {
      itag: 20,
      mime_type: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
      has_video: true,
      has_audio: true,
      height: 360,
      bitrate: 950_000,
    },
  ];

  expect(chooseProgressiveFormats(formats).map((format) => format.itag)).toEqual([22, 19, 18]);
});

test("progressive format detection accepts raw camelCase InnerTube formats", () => {
  const formats = [
    {
      itag: 18,
      mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
      hasVideo: true,
      hasAudio: true,
      height: 360,
      bitrate: 444_226,
      url: "https://example.test/18",
    },
  ];

  expect(progressiveFormatMimeType(formats[0])).toBe('video/mp4; codecs="avc1.42001E, mp4a.40.2"');
  expect(chooseProgressiveFormats(formats)).toEqual(formats);
  expect(chooseProgressiveFormats(null)).toEqual([]);
});

test("mediaSourceConstructor prefers ManagedMediaSource and rejects malformed constructors", () => {
  delete scope.window;
  expect(hasMediaSource()).toBe(false);
  expect(mediaSourceConstructor()).toBeNull();

  const mediaSource = { isTypeSupported: () => true };
  scope.window = { MediaSource: mediaSource };
  expect(hasMediaSource()).toBe(true);
  expect(mediaSourceConstructor()).toBe(mediaSource);

  const managedMediaSource = { isTypeSupported: () => false };
  scope.window = { MediaSource: mediaSource, ManagedMediaSource: managedMediaSource };
  expect(mediaSourceConstructor()).toBe(managedMediaSource);

  scope.window = { MediaSource: {} };
  expect(mediaSourceConstructor()).toBeNull();
});

test("native codec probes use the video element canPlayType result", () => {
  delete scope.document;
  expect(canPlayNativeType('video/mp4; codecs="avc1.42001E"')).toBe(false);

  scope.document = {
    createElement: () => ({
      canPlayType: (mimeType: string) => (mimeType.includes("avc1") ? "probably" : ""),
    }),
  };
  expect(canPlayNativeType('video/mp4; codecs="avc1.42001E, mp4a.40.2"')).toBe(true);
  expect(canPlayNativeType('video/mp4; codecs="hev1.1.6.L93.90"')).toBe(false);
  expect(canPlayNativeType("")).toBe(false);

  scope.document = {
    createElement: () => {
      throw new Error("video element unavailable");
    },
  };
  expect(canPlayNativeType("video/mp4")).toBe(false);
});
