import { expect, test, type Page } from "@playwright/test";

async function navigate(page: Page, path: string) {
  await page.evaluate((url) => {
    history.pushState(
      { ...history.state, current: url, position: history.state.position + 1 },
      "",
      url,
    );
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, path);
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api/youtube/video/**", (route) => route.fulfill({ json: null }));
  await page.route("**/api/youtube/po-token/**", (route) =>
    route.fulfill({ json: { token: "test" } }),
  );
  await page.route("**/src/composables/useInnertube.ts*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        const calls = window.playerCalls = { sessions: 0, infos: 0, resets: 0, inits: 0 };
        window.pendingManifests = [];
        export async function getInnertube() {
          calls.sessions++;
          return {
            session: {},
            getBasicInfo: async () => {
              calls.infos++;
              return {
                streaming_data: {
                  server_abr_streaming_url: "https://example.test/videoplayback",
                  adaptive_formats: [],
                },
                toDash: () => new Promise((resolve, reject) => {
                  window.pendingManifests.push({ resolve, reject });
                }),
              };
            },
          };
        }
        export function resetInnertube() {
          calls.resets++;
        }
      `,
    }),
  );
});

async function openWatch(page: Page) {
  await page.goto("/popular");
  await page.getByRole("heading", { name: "Popular on this instance" }).waitFor();
  await navigate(page, "/watch?v=J2aJlb-bmuM");
}

async function openPendingManifest(page: Page) {
  await openWatch(page);
  await page.waitForFunction(() => (window as any).pendingManifests?.length === 1);
}

test("leaving during manifest generation releases the player and ignores the late result", async ({
  page,
}) => {
  await openPendingManifest(page);
  const player = await page.evaluateHandle(() => window.__yutooobPlaybackDebug!);
  const video = await page.evaluateHandle(() => document.querySelector("video")!);
  expect(await player.evaluate((hook) => hook.context().hasPlayer)).toBe(true);

  await page.goBack();
  await expect(page.locator("#player-container")).toHaveCount(0);
  await page.evaluate(() => (window as any).pendingManifests[0].resolve("stale manifest"));
  expect(await player.evaluate((hook) => hook.context())).toEqual({
    videoId: null,
    hasPlayer: false,
  });
  await expect.poll(() => video.evaluate((el) => el.src)).toBe("");
  expect(await video.evaluate((el) => el.paused)).toBe(true);
  expect(await player.evaluate((hook) => hook.report())).toBeNull();
});

test("returning to the same video ignores a failure from the first load", async ({ page }) => {
  await openPendingManifest(page);
  await navigate(page, "/watch?v=dQw4w9WgXcQ");
  await page.waitForFunction(() => (window as any).pendingManifests.length === 2);
  await navigate(page, "/watch?v=J2aJlb-bmuM");
  await page.waitForFunction(() => (window as any).pendingManifests.length === 3);
  await page.evaluate(() => (window as any).pendingManifests[0].reject(new Error("superseded")));
  expect(await page.evaluate(() => window.__yutooobPlaybackDebug?.report())).toBeNull();
  await expect(page.locator("#player-container video")).toHaveCount(1);

  await page.evaluate(() =>
    (window as any).pendingManifests[2].reject(new Error("current failure")),
  );
  await expect(page.getByTestId("player-error-overlay")).toContainText("current failure");
});

test("an overlay keeps the watch player attached", async ({ page }) => {
  await openPendingManifest(page);
  const video = await page.evaluateHandle(() => document.querySelector("video")!);
  await page.getByRole("link", { name: "About Yutooob" }).click();
  await expect(page.getByRole("dialog", { name: "About Yutooob" })).toBeVisible();
  expect(await video.evaluate((el) => el.isConnected)).toBe(true);
  expect(await page.evaluate(() => window.__yutooobPlaybackDebug?.context())).toEqual({
    videoId: "J2aJlb-bmuM",
    hasPlayer: true,
  });
});

async function holdStartup(page: Page, alwaysHold: boolean) {
  await page.route("**/src/streaming/ShakaPlayerAdapter.ts*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        export class ShakaPlayerAdapter {
          setUrlRewriter() {}
          initialize() {
            const hold = ++window.playerCalls.inits === 1 || ${alwaysHold};
            if (hold && !this.onStartupHold?.({ backoffMs: 4000, reason: "context-update" })) {
              throw new Error("startup hold not retried");
            }
            if (hold) throw new Error("SABR startup hold");
          }
          registerRequestInterceptor() {}
          registerResponseInterceptor() {}
          getStats() { return {}; }
        }
      `,
    }),
  );

  await openWatch(page);
}

test("a SABR startup hold retries the load with a fresh Innertube session", async ({ page }) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("SABR startup held")) warnings.push(message.text());
  });
  await holdStartup(page, false);
  await page.waitForFunction(() => (window as any).pendingManifests?.length === 1);

  expect(await page.evaluate(() => (window as any).playerCalls)).toEqual({
    sessions: 2,
    infos: 2,
    resets: 1,
    inits: 2,
  });
  expect(warnings).toHaveLength(1);
  await expect(page.locator("#player-container video")).toHaveCount(1);
  await expect(page.getByTestId("player-error-overlay")).toHaveCount(0);
});

test("startup hold retries stop at the limit and report the failure", async ({ page }) => {
  await holdStartup(page, true);
  await expect(page.getByTestId("player-error-overlay")).toContainText("startup hold not retried");

  expect(await page.evaluate(() => (window as any).playerCalls)).toEqual({
    sessions: 3,
    infos: 3,
    resets: 2,
    inits: 3,
  });
});

test("Try again loads the failed video again", async ({ page }) => {
  await openPendingManifest(page);
  await page.evaluate(() => (window as any).pendingManifests[0].reject(new Error("lost")));
  const overlay = page.getByTestId("player-error-overlay");
  await expect(overlay).toContainText("lost");

  await overlay.getByTestId("retry-playback").click();
  await page.waitForFunction(() => (window as any).pendingManifests.length === 2);
  await expect(overlay).toHaveCount(0);
});
