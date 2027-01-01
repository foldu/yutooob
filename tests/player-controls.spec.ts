import { expect, test } from "@playwright/test";

/**
 * The custom player chrome: control bar, menus, and the playback defaults the
 * settings page stores. Playback is real; only the video's own data is what
 * makes these tests slow, so each one waits for the bar to switch to playing.
 */

const VIDEO_ID = "dQw4w9WgXcQ";

/** Wait until the media element exists and the custom bar is mounted. */
async function waitForBar(page: import("@playwright/test").Page): Promise<void> {
  await expect(page.locator("#player-container")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Player settings" })).toBeVisible({
    timeout: 30_000,
  });
  // The bar fades out while playing; a pointer move brings it back.
  await page.mouse.move(640, 500);
}

async function openPlayer(page: import("@playwright/test").Page): Promise<void> {
  await page.goto(`/watch?v=${VIDEO_ID}`);
  await waitForBar(page);

  const paused = await page.evaluate(() => document.querySelector("video")?.paused ?? true);
  if (paused) await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible({
    timeout: 20_000,
  });
}

/** Switch an anonymous viewer to the Dominik control layout. */
async function useDominikPlayer(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(() =>
    localStorage.setItem("yutooob.settings.v1", JSON.stringify({ player: { style: "dominik" } })),
  );
}

/** Switch an anonymous viewer to the text-heavy control layout. */
async function useTextHeavyPlayer(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(() =>
    localStorage.setItem(
      "yutooob.settings.v1",
      JSON.stringify({ player: { style: "text-heavy" } }),
    ),
  );
}

test.describe("Player controls", () => {
  test("the text-heavy bar carries separate quality, speed and subtitle controls", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await useTextHeavyPlayer(page);
    await openPlayer(page);

    // A video opened on its own has nowhere to step, so neither button is drawn.
    await expect(page.getByRole("button", { name: "Previous video" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Next video" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Quality: / })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Speed: / })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Subtitles: / })).toBeVisible();
    await expect(page.getByRole("button", { name: "Volume" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Theater mode" })).toBeVisible();
    await expect(page.locator("span.font-mono").first()).toHaveText(/\d+:\d{2} \/ \d+:\d{2}/);

    // Speed quick entry opens the list; picking 1.5× changes the element.
    await page.getByRole("button", { name: /^Speed: / }).click();
    const dialog = page.getByRole("dialog", { name: "Playback settings" });
    await expect(dialog.getByRole("button", { name: "2.0×", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "1.5×", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.playbackRate))
      .toBe(1.5);

    // Quality pins a rendition and keeps playing.
    await page.getByRole("button", { name: /^Quality: / }).click();
    await dialog.getByRole("button", { name: "360p", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.__yutooobPlaybackDebug?.tracks?.().autoQuality))
      .toBe(false);

    const before = await page.evaluate(() => document.querySelector("video")?.currentTime ?? 0);
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(before + 1);
  });

  test("the default Dominik player keeps speed in the gear menu and subtitles as an icon", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    await expect(page.getByRole("button", { name: /^Speed: / })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Subtitles: / })).toBeVisible();

    await page.getByRole("button", { name: "Player settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Player settings" });
    await dialog.getByRole("button", { name: "1.5×", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.playbackRate))
      .toBe(1.5);
  });

  test("the Dominik style uses a touch layout on a phone-sized player", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 412, height: 860 });
    await useDominikPlayer(page);
    await openPlayer(page);

    const video = page.locator("video").first();
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);
    await expect(page.getByRole("button", { name: "Theater mode" })).toHaveCount(0);

    // Quality moves into the gear menu and opens in its place.
    await expect(page.getByRole("button", { name: /^Quality: / })).toHaveCount(0);
    await page.getByRole("button", { name: "Player settings" }).click();
    await page.getByRole("dialog", { name: "Player settings" }).getByText("Quality").click();
    const qualityMenu = page.getByRole("dialog", { name: "Playback settings" });
    await expect(qualityMenu.getByRole("button", { name: "360p", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(qualityMenu).toHaveCount(0);

    // The gear menu closes from its own corner, too.
    await page.getByRole("button", { name: "Player settings" }).click();
    await page.getByRole("button", { name: "Close player settings" }).click();
    await expect(page.getByRole("dialog", { name: "Player settings" })).toHaveCount(0);

    // A tap on the video hides the controls rather than playing.
    const box = (await page.locator("#player-container").boundingBox())!;
    const bar = page.getByTestId("player-seek").locator("..");
    await page.mouse.click(box.x + 30, box.y + box.height / 2);
    await expect(bar).toHaveCSS("opacity", "0");
    expect(await video.evaluate((element) => element.paused)).toBe(true);

    // A double tap on the right half skips ahead.
    await video.evaluate((element: HTMLVideoElement) => {
      element.currentTime = 30;
    });
    await page.mouse.dblclick(box.x + box.width - 30, box.y + box.height / 2);
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(39);
    expect(await video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeLessThan(
      41,
    );
  });

  test("seeking scrubs the video", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    // Bring the bar back before measuring it: it fades after three seconds.
    await page.mouse.move(640, 500);
    await expect(page.getByTestId("player-seek")).toBeVisible();

    const track = page.getByTestId("player-seek");
    const box = await track.boundingBox();
    expect(box).not.toBeNull();
    await track.click({ position: { x: (box?.width ?? 0) * 0.5, y: 10 } });
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(60);
  });

  test("the fullscreen button enters and exits fullscreen", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    await page.getByRole("button", { name: "Fullscreen" }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    await expect(page.getByRole("button", { name: "Exit fullscreen" })).toBeVisible();

    await page.getByRole("button", { name: "Exit fullscreen" }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(false);
    await expect(page.getByRole("button", { name: "Fullscreen" })).toBeVisible();
  });

  test("the touch fullscreen button falls back to native video fullscreen", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 412, height: 860 });
    await useDominikPlayer(page);
    await openPlayer(page);

    // iPhones have no element fullscreen; only the video can go fullscreen.
    await page.evaluate(() => {
      Object.defineProperty(document, "fullscreenEnabled", { configurable: true, value: false });
      (window as any).__nativeFullscreenCalls = 0;
      const video = document.querySelector("video")!;
      video.webkitEnterFullscreen = () => {
        (window as any).__nativeFullscreenCalls += 1;
      };
    });

    await page.getByRole("button", { name: "Fullscreen" }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__nativeFullscreenCalls)).toBe(1);
  });

  test("the gear applies and remembers mirror, loop and autoplay", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    await page.getByRole("button", { name: "Player settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Player settings" });
    await expect(dialog.getByRole("switch", { name: "Mirror video" })).toBeVisible();

    await dialog.getByRole("switch", { name: "Mirror video" }).click();
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.style.transform))
      .toBe("scaleX(-1)");

    await dialog.getByRole("switch", { name: "Loop video" }).click();
    await expect.poll(() => page.evaluate(() => document.querySelector("video")?.loop)).toBe(true);

    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("yutooob.settings.v1") ?? "null"),
    );
    expect(stored.player.mirror).toBe(true);
    expect(stored.player.loop).toBe(true);
    expect(stored.player.autoplay).toBe(true);
  });

  test("clicking outside a player menu closes it", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    const settings = page.getByRole("button", { name: "Player settings" });
    await settings.click();
    const dialog = page.getByRole("dialog", { name: "Player settings" });
    await expect(dialog).toBeVisible();

    // A click on the page outside the player dismisses the panel.
    await page.locator("h1").click();
    await expect(dialog).toHaveCount(0);

    // So does a click elsewhere on the control bar.
    await settings.click();
    await expect(dialog).toBeVisible();
    await page.locator("span.font-mono").first().click();
    await expect(dialog).toHaveCount(0);
  });

  test("subtitles can be turned on and off from the menu", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    const showing = () =>
      page.evaluate(() =>
        Array.from(document.querySelector("video")?.textTracks ?? []).some(
          (track) => track.mode === "showing",
        ),
      );

    // The bar has a subtitle shortcut of its own.
    await page.getByRole("button", { name: /^Subtitles: / }).click();
    const dialog = page.getByRole("dialog", { name: "Playback settings" });

    const options = await dialog.getByRole("button").allInnerTexts();
    const language = options.map((text) => text.trim()).find((text) => text === "English");
    expect(language).toBeTruthy();

    await dialog.getByRole("button", { name: "English", exact: true }).click();
    await expect.poll(showing, { timeout: 20_000 }).toBe(true);
    expect(await page.evaluate(() => document.querySelector("video")?.playbackRate)).toBe(1);

    // Off again, from the same shortcut.
    await page.getByRole("button", { name: /^Subtitles: / }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Off", exact: true }).click();
    await expect.poll(showing).toBe(false);
  });

  test("playback defaults from the settings page apply to the next video", async ({ page }) => {
    test.setTimeout(150_000);

    await page.goto("/settings");
    await page.selectOption("#player-speed", "1.5");
    await page.selectOption("#player-quality", "720p");
    await page.selectOption("#player-subtitles", "en");

    await openPlayer(page);

    // The settings are read per video load: speed, the ABR ceiling, and the
    // English track shown when the video has one.
    await expect
      .poll(() => page.evaluate(() => window.__yutooobPlaybackDebug?.tracks?.().qualityCap), {
        timeout: 30_000,
      })
      .toBe(720);
    await expect
      .poll(() => page.evaluate(() => window.__yutooobPlaybackDebug?.tracks?.().playbackRate))
      .toBe(1.5);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Array.from(document.querySelector("video")?.textTracks ?? []).some(
            (track) => track.mode === "showing" && track.language?.startsWith("en"),
          ),
        ),
      )
      .toBe(true);
  });

  test("volume opens a vertical fader above the bar", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    await page.getByRole("button", { name: "Volume" }).click();
    const panel = page.getByTestId("volume-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("100%");

    // The fader is taller than it is wide: the one control that reads vertically.
    const slider = page.getByRole("slider", { name: "Volume" });
    const box = await slider.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThan(box?.width ?? 0);

    await slider.press("ArrowDown");
    await expect(panel).toContainText("95%");

    await panel.getByRole("button", { name: "Mute" }).click();
    await expect(panel).toContainText("0%");
    await panel.getByRole("button", { name: "Unmute" }).click();
    await expect(panel).toContainText("95%");
  });

  test("scrolling over the volume control changes the volume", async ({ page }) => {
    test.setTimeout(120_000);
    await useDominikPlayer(page);
    await openPlayer(page);

    await page.getByRole("button", { name: "Volume" }).hover();
    await page.mouse.wheel(0, 100);
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.volume))
      .toBeCloseTo(0.95);
    const panel = page.getByTestId("volume-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("95%");
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("yutooob.volume")))
      .toBe("0.95");

    await page.mouse.wheel(0, -100);
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.volume))
      .toBeCloseTo(1);
    await expect(panel).toContainText("100%");
  });

  test("a stored volume is applied to the next video", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/popular");
    await page.evaluate(() => localStorage.setItem("yutooob.volume", "0.4"));
    await openPlayer(page);

    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.volume))
      .toBeCloseTo(0.4);
  });

  test("previous/next walk the playlist the video was opened from", async ({ page }) => {
    test.setTimeout(120_000);

    const item = (id: string, title: string) => ({
      id,
      title,
      description: null,
      thumbnails: [],
      channel: { id: "UCTest", name: "Test", handle: null, thumbnails: [] },
      duration: 100,
      viewCount: 1,
      publishedAt: null,
      isLive: false,
    });

    // The queue is the only thing stubbed: the videos themselves are real, but
    // the playlist fixture makes which one comes next deterministic.
    await page.route("**/api/youtube/playlist/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          playlist: {
            id: "PLTEST123",
            title: "Test playlist",
            thumbnails: [],
            videoCount: 2,
            channel: { id: "UCTest", name: "Test", handle: null, thumbnails: [] },
            description: null,
            viewCount: null,
            lastUpdated: null,
          },
          items: [item("J2aJlb-bmuM", "First"), item(VIDEO_ID, "Second")],
          continuation: null,
          estimatedResults: 2,
        }),
      }),
    );

    await page.goto("/watch?v=J2aJlb-bmuM&list=PLTEST123");
    await waitForBar(page);

    const previous = page.getByRole("button", { name: "Previous video" });
    const next = page.getByRole("button", { name: "Next video" });
    // First entry: no step back, so only "next" is drawn.
    await expect(previous).toHaveCount(0);
    await expect(next).toBeVisible();

    await next.click();
    await expect(page).toHaveURL(/v=dQw4w9WgXcQ/, { timeout: 20_000 });
    await expect(page).toHaveURL(/list=PLTEST123/);

    await waitForBar(page);
    // Last entry: the other button disappears in turn.
    await expect(page.getByRole("button", { name: "Previous video" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: "Next video" })).toHaveCount(0);

    // Hovering a shortcut button shows its key, in the menus' own style.
    await page.getByRole("button", { name: "Previous video" }).hover();
    await expect(page.getByText("Previous ([)")).toBeVisible();
    await page.mouse.move(640, 400);
    await expect(page.getByText("Previous ([)")).toHaveCount(0);
  });

  test("hovering the transport shows its shortcut", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    await page.getByRole("button", { name: "Pause", exact: true }).hover();
    await expect(page.getByText("Pause (Space)")).toBeVisible();

    await page.mouse.move(640, 400);
    await expect(page.getByText("Pause (Space)")).toHaveCount(0);
  });

  test("space toggles playback from anywhere except the search field", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    const video = page.locator("video").first();
    const paused = () => video.evaluate((element) => element.paused);

    // Nothing focused.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await expect.poll(paused).toBe(true);
    await page.keyboard.press("Space");
    await expect.poll(paused).toBe(false);

    // A button focused: space must toggle playback, not click the button again.
    await page.getByRole("button", { name: "Pause" }).click();
    await expect.poll(paused).toBe(true);
    await page.keyboard.press("Space");
    await expect.poll(paused).toBe(false);

    // Typing in search is typing, not playback control.
    const search = page.getByRole("textbox", { name: "Search" });
    await search.click();
    const before = await paused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Space");
    expect(await paused()).toBe(before);
  });

  test("brackets step through the playlist", async ({ page }) => {
    test.setTimeout(120_000);

    const item = (id: string, title: string) => ({
      id,
      title,
      description: null,
      thumbnails: [],
      channel: { id: "UCTest", name: "Test", handle: null, thumbnails: [] },
      duration: 100,
      viewCount: 1,
      publishedAt: null,
      isLive: false,
    });

    await page.route("**/api/youtube/playlist/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          playlist: {
            id: "PLTEST123",
            title: "Test playlist",
            thumbnails: [],
            videoCount: 2,
            channel: { id: "UCTest", name: "Test", handle: null, thumbnails: [] },
            description: null,
            viewCount: null,
            lastUpdated: null,
          },
          items: [item("J2aJlb-bmuM", "First"), item(VIDEO_ID, "Second")],
          continuation: null,
          estimatedResults: 2,
        }),
      }),
    );

    await page.goto("/watch?v=J2aJlb-bmuM&list=PLTEST123");
    await waitForBar(page);

    await page.keyboard.press("]");
    await expect(page).toHaveURL(/v=dQw4w9WgXcQ/, { timeout: 20_000 });
    await expect(page).toHaveURL(/list=PLTEST123/);

    await waitForBar(page);
    await page.keyboard.press("[");
    await expect(page).toHaveURL(/v=J2aJlb-bmuM/, { timeout: 20_000 });

    // The same keys typed into search must not navigate.
    const before = page.url();
    await page.getByRole("textbox", { name: "Search" }).click();
    await page.keyboard.press("[");
    await page.keyboard.press("]");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    expect(page.url()).toBe(before);
  });

  test("arrow keys move a few seconds within the video", async ({ page }) => {
    test.setTimeout(120_000);
    await openPlayer(page);

    const video = page.locator("video").first();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);

    await video.evaluate((element: HTMLVideoElement) => {
      element.currentTime = 30;
    });
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(29);

    const beforeUrl = page.url();
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(34);
    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeLessThan(31);
    expect(page.url()).toBe(beforeUrl);
  });

  test("description and comment timestamps seek the video", async ({ page }) => {
    test.setTimeout(120_000);
    await page.route(`**/api/youtube/video/${VIDEO_ID}`, (route) =>
      route.fulfill({
        json: {
          id: VIDEO_ID,
          title: "Never Gonna Give You Up",
          description: "Tracklist:\n00:30 First song\n1:05 Second song https://example.com/00:45",
          thumbnails: [],
          channel: {
            id: "UCuAXFkgsw1L7xaCfnd5JJOw",
            name: "Rick Astley",
            handle: null,
            thumbnails: [],
          },
          duration: 213,
          viewCount: 1000,
          publishedAt: "2009-10-25T00:00:00.000Z",
          isLive: false,
          keywords: [],
          category: null,
          allowRatings: true,
        },
      }),
    );
    await page.route("**/api/youtube/comments/**", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "comment-1",
              author: {
                id: null,
                name: "Viewer",
                handle: null,
                thumbnails: [],
                isChannelOwner: false,
                isMember: false,
              },
              content: "Jump to 1:30 for the chorus",
              likeCount: 1,
              replyCount: 0,
              publishedAt: "2026-01-01T00:00:00.000Z",
              isPinned: false,
              isHearted: false,
            },
          ],
          continuation: null,
          estimatedResults: 1,
        },
      }),
    );

    await openPlayer(page);
    const video = page.locator("video").first();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);
    await video.evaluate((element: HTMLVideoElement) => {
      element.currentTime = 0;
    });

    const description = page.getByTestId("video-description");
    await expect(
      description.getByRole("link", { name: "https://example.com/00:45" }),
    ).toBeVisible();
    await description.getByRole("button", { name: "00:30", exact: true }).click();
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(29);

    await page.getByTestId("comments").getByRole("button", { name: "1:30", exact: true }).click();
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(89);
  });

  test("chapters segment the timeline and seek from a thumbnail list", async ({ page }) => {
    test.setTimeout(120_000);
    const thumb =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='336' height='188'%3E%3Crect width='336' height='188' fill='%23666'/%3E%3C/svg%3E";
    await page.route(`**/api/youtube/video/${VIDEO_ID}`, (route) =>
      route.fulfill({
        json: {
          id: VIDEO_ID,
          title: "Chaptered video",
          description: null,
          thumbnails: [],
          channel: { id: "UCTest", name: "Test", handle: null, thumbnails: [] },
          duration: 213,
          viewCount: 1,
          publishedAt: "2026-01-01T00:00:00.000Z",
          isLive: false,
          keywords: [],
          category: null,
          allowRatings: true,
          chapters: [
            {
              title: "Opening",
              start: 0,
              end: 90,
              thumbnail: { url: thumb, width: 336, height: 188 },
            },
            {
              title: "The middle",
              start: 90,
              end: 150,
              thumbnail: { url: thumb, width: 336, height: 188 },
            },
            {
              title: "The end",
              start: 150,
              end: 213,
              thumbnail: { url: thumb, width: 336, height: 188 },
            },
          ],
        },
      }),
    );

    await openPlayer(page);
    const video = page.locator("video").first();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);
    await video.evaluate((element: HTMLVideoElement) => {
      element.currentTime = 0;
    });

    const label = page.getByTestId("player-chapter");
    await expect(label).toContainText("Chapter 1 of 3");
    await expect(label).toContainText("Opening");

    // The boundaries are painted between the progress and playhead layers.
    await expect(page.getByTestId("chapter-marker")).toHaveCount(2);

    // Hovering the timeline labels the chapter under the cursor.
    const track = page.getByTestId("player-seek");
    const trackBox = (await track.boundingBox())!;
    const hoverAt = (ratio: number) =>
      track.hover({ position: { x: trackBox.width * ratio, y: trackBox.height / 2 } });
    const tooltip = page.getByTestId("chapter-tooltip");
    await hoverAt(0.5);
    await expect(tooltip).toContainText("The middle");
    await hoverAt(0.9);
    await expect(tooltip).toContainText("The end");
    await hoverAt(0.1);
    await expect(tooltip).toContainText("Opening");
    await page.mouse.move(10, 10);
    await expect(tooltip).toHaveCount(0);

    await label.click();
    const dialog = page.getByRole("dialog", { name: "Chapters" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("3 chapters");
    await expect(dialog.locator("img")).toHaveCount(3);

    await dialog.getByRole("button", { name: "The middle at 1:30" }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(89);
    await expect(label).toContainText("Chapter 2 of 3");
  });

  test("the controls hide after the delay from the settings", async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() =>
      localStorage.setItem(
        "yutooob.settings.v1",
        JSON.stringify({ player: { controlsHideDelayMs: 8_000 } }),
      ),
    );
    await openPlayer(page);
    const bar = page.getByTestId("player-seek").locator("..");

    await page.mouse.move(600, 480);
    await page.waitForTimeout(4_000);
    await expect(bar).toHaveCSS("opacity", "1");
    await expect(bar).toHaveCSS("opacity", "0", { timeout: 8_000 });
  });
});
