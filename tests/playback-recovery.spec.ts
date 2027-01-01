import { expect, test, type Page } from "@playwright/test";
import { INIT, MEDIA_A, segment, setupSabr } from "./support/sabr";

/** PlaybackRecovery around a fake element, with the clock under test control. */
async function setupRecovery(page: Page) {
  await page.clock.install();
  await page.goto("/favicon.svg");
  return page.evaluateHandle(async () => {
    const modulePath = "/src/streaming/playbackRecovery.ts";
    const { PlaybackRecovery } = await import(modulePath);
    const media = { currentTime: 20, paused: false, ended: false, end: 20 };
    const element = Object.defineProperty(media, "buffered", {
      get: () => ({ length: 1, start: () => 0, end: () => media.end }),
    });
    const calls: string[] = [];
    const network = { online: true, reloadWorks: true };
    Object.defineProperty(navigator, "onLine", { get: () => network.online });
    const recovery = new PlaybackRecovery({
      element: () => element,
      retry: () => calls.push("retry"),
      reload: async () => {
        calls.push("reload");
        return network.reloadWorks;
      },
      fail: () => calls.push("fail"),
      recovered: () => calls.push("recovered"),
    });
    recovery.start();
    return { recovery, media, calls, network };
  });
}

test("a failed stream is retried while the buffer lasts and recovers with new media", async ({
  page,
}) => {
  const setup = await setupRecovery(page);
  await setup.evaluate(({ recovery }) => recovery.handleFailure("lost", true));
  await page.clock.runFor(1_500);
  await setup.evaluate(({ recovery, media }) => {
    recovery.handleFailure("lost", true);
    media.end = 30;
  });
  await page.clock.runFor(5_000);
  expect(await setup.evaluate(({ calls }) => calls)).toEqual(["retry", "recovered"]);
});

test("stuck playback reloads once, then reports the failure", async ({ page }) => {
  const setup = await setupRecovery(page);
  await page.clock.runFor(22_000);
  expect(await setup.evaluate(({ calls }) => calls)).toEqual(["reload"]);
  await page.clock.runFor(60_000);
  expect(await setup.evaluate(({ calls }) => calls)).toEqual(["reload", "fail"]);
});

test("a failed reload is repeated a few times, and again when the tab returns", async ({
  page,
}) => {
  const setup = await setupRecovery(page);
  await setup.evaluate(({ network, recovery }) => {
    network.reloadWorks = false;
    recovery.handleFailure("decoder", false);
  });
  await page.clock.runFor(300_000);
  expect(await setup.evaluate(({ calls }) => calls)).toEqual(Array(4).fill("reload"));

  await setup.evaluate(({ network }) => {
    network.reloadWorks = true;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(1_000);
  expect(await setup.evaluate(({ calls }) => calls)).toEqual(Array(5).fill("reload"));
});

test("a failure while offline waits for the network", async ({ page }) => {
  const setup = await setupRecovery(page);
  await setup.evaluate(({ network, recovery }) => {
    network.online = false;
    recovery.handleFailure("lost", true);
  });
  await page.clock.runFor(60_000);
  expect(await setup.evaluate(({ calls }) => calls)).toEqual([]);
  await setup.evaluate(({ network }) => {
    network.online = true;
    window.dispatchEvent(new Event("online"));
  });
  expect(await setup.evaluate(({ calls }) => calls)).toEqual(["retry"]);
});

test("paused playback is never treated as stuck", async ({ page }) => {
  const setup = await setupRecovery(page);
  await setup.evaluate(({ media }) => void (media.paused = true));
  await page.clock.runFor(120_000);
  expect(await setup.evaluate(({ calls }) => calls)).toEqual([]);
});

for (const hangs of ["before the headers", "in the body"]) {
  test(`a SABR request that hangs ${hangs} is sent again`, async ({ page }) => {
    await page.clock.install();
    const sabr = await setupSabr(page);
    const bytes = [...segment(1, INIT, true, 0), ...segment(2, MEDIA_A, false, INIT.length)];
    const result = sabr.evaluate(
      async ({ adapter, send }, { bytes, hangs, start, end }) => {
        adapter.responseFilter = () => {};
        let fetches = 0;
        window.fetch = (_input, init) => {
          fetches += 1;
          const headers = { "content-type": "application/vnd.yt-ump" };
          if (fetches > 1) {
            return Promise.resolve(new Response(new Uint8Array(bytes), { headers }));
          }
          const signal = init!.signal!;
          const aborted = () => new DOMException("aborted", "AbortError");
          if (hangs === "before the headers") {
            return new Promise((_, reject) =>
              signal.addEventListener("abort", () => reject(aborted())),
            );
          }
          const body = new ReadableStream({
            start: (controller) =>
              signal.addEventListener("abort", () => controller.error(aborted())),
          });
          return Promise.resolve(new Response(body, { headers }));
        };
        const { bytes: received } = await send(false, start, end, 140, true);
        return { fetches, received };
      },
      { bytes, hangs, start: INIT.length, end: INIT.length + MEDIA_A.length - 1 },
    );
    await page.clock.runFor(1_000);
    await page.clock.runFor(11_000);
    expect(await result).toEqual({ fetches: 2, received: MEDIA_A });
  });
}

test("formats an Apple device cannot decode are dropped, unless none would remain", async ({
  page,
}) => {
  await page.goto("/favicon.svg");
  const result = await page.evaluate(async () => {
    const modulePath = "/src/streaming/decodableFormats.ts";
    const { findUndecodableFormats } = await import(modulePath);
    const format = (mime_type: string, has_video = true) => ({ mime_type, has_video, bitrate: 1 });
    const av1 = format('video/mp4; codecs="av01.0.04M.08"');
    const h264 = format('video/mp4; codecs="avc1.4D401E"');
    const audio = format('audio/mp4; codecs="mp4a.40.2"', false);
    MediaCapabilities.prototype.decodingInfo = async ({ video }: any) =>
      ({ supported: !video.contentType.includes("av01") }) as any;
    // What Shaka's polyfill does on Apple devices.
    navigator.mediaCapabilities.decodingInfo = async () => ({ supported: true }) as any;

    const find = async (formats: any[]) =>
      Array.from(await findUndecodableFormats(formats), (found: any) => found.mime_type);
    const elsewhere = await find([av1, h264, audio]);
    Object.defineProperty(navigator, "vendor", { value: "Apple Computer, Inc." });
    return { elsewhere, apple: await find([av1, h264, audio]), onlyAv1: await find([av1, audio]) };
  });
  expect(result).toEqual({
    elsewhere: [],
    apple: ['video/mp4; codecs="av01.0.04M.08"'],
    onlyAv1: [],
  });
});
