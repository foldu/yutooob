import { expect, test } from "@playwright/test";

/**
 * Firefox without Media Source Extensions used to hand the DASH manifest blob
 * to the video element, failing with "No decoders for requested formats:
 * application/dash+xml". The player must instead play YouTube's progressive
 * (muxed) stream directly.
 */
test("player falls back to a progressive stream when MediaSource is unavailable", async ({
  page,
}) => {
  test.setTimeout(60_000);

  await page.addInitScript(() => {
    (window as any).MediaSource = undefined;
    (window as any).ManagedMediaSource = undefined;
  });

  await page.goto("/watch?v=J2aJlb-bmuM");

  const container = page.locator("#player-container");
  await expect(container).toBeVisible({ timeout: 15_000 });

  const video = page.locator("video").first();
  await expect(video).toBeAttached({ timeout: 30_000 });

  const currentSrc = await video.evaluate((element: HTMLVideoElement) => element.currentSrc);
  expect(currentSrc).toContain("/api/proxy/videoplayback");
  expect(currentSrc).not.toContain("blob:");

  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), {
      timeout: 30_000,
    })
    .toBeGreaterThanOrEqual(1);

  await video.evaluate((element: HTMLVideoElement) => element.play());
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), {
      timeout: 25_000,
    })
    .toBeGreaterThan(0);

  await expect(page.getByTestId("player-error-overlay")).toHaveCount(0);
});
