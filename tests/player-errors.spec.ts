import { expect, test } from "@playwright/test";

/**
 * A blocked player response must name YouTube's reason instead of the generic
 * "No SABR streaming data" error. The `/player` response is stubbed because the
 * bot check depends on the network address YouTube sees.
 */
test("the player overlay shows YouTube's bot-check reason", async ({ page }) => {
  await page.route("**/api/youtube/po-token/**", (route) =>
    route.fulfill({ json: { token: "stub-token" } }),
  );

  await page.route("**/api/youtube/video/**", (route) => route.fulfill({ json: null }));
  // The stubbed player response needs no signature timestamp or live player script.
  await page.route("**/src/composables/useInnertube.ts*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      "Innertube.create({",
      "Innertube.create({ retrieve_player: false,",
    );
    await route.fulfill({ response, body });
  });

  await page.route("**/api/proxy/**", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();

    let body: { videoId?: string } | null = null;
    try {
      body = request.postDataJSON() as { videoId?: string };
    } catch {
      body = null;
    }
    if (!body?.videoId) return route.continue();

    return route.fulfill({
      json: {
        playabilityStatus: {
          status: "LOGIN_REQUIRED",
          reason: "Sign in to confirm you’re not a bot",
        },
      },
    });
  });

  await page.goto("/watch?v=J2aJlb-bmuM");

  const overlay = page.getByTestId("player-error-overlay");
  await expect(overlay.getByTestId("player-blocked-title")).toHaveText(
    "YouTube is blocking this server",
  );
  await expect(overlay).toContainText(
    'YouTube is blocking this server with a bot check: "Sign in to confirm you’re not a bot". The player is not broken. Try again later.',
  );
});
