import { expect, test } from "@playwright/test";
import { callApi, signIn } from "./helpers";

const API_BASE = "http://localhost:3001/api";

const DEFAULT_SETTINGS = {
  sponsorBlock: {
    enabled: true,
    categories: ["sponsor", "selfpromo", "interaction", "intro", "outro"],
  },
  player: {
    quality: "auto",
    subtitles: "off",
    audio: "original",
    playbackRate: 1,
    mirror: false,
    loop: false,
    autoplay: true,
    autoPlaylist: false,
    relatedVideos: true,
    style: "dominik",
    controlsHideDelayMs: 3000,
  },
  comments: {
    danmaku: false,
  },
};

test.describe("Settings API", () => {
  test("rejects unauthenticated requests", async ({ request }) => {
    expect((await request.get(`${API_BASE}/settings`)).status()).toBe(401);

    const put = await request.put(`${API_BASE}/settings`, {
      data: { sponsorBlock: { enabled: false } },
    });
    expect(put.status()).toBe(401);
  });

  test("returns the defaults for an account that never saved", async ({ page }) => {
    await signIn(page);

    // Reset first: this test database persists between runs.
    await callApi(page, "/settings", { method: "PUT", body: {} });
    const defaults = await callApi(page, "/settings");
    expect(defaults.status).toBe(200);
    expect((defaults.body as any).settings).toEqual(DEFAULT_SETTINGS);
  });

  test("stores sponsor block and playback preferences for the account", async ({ page }) => {
    await signIn(page);

    const saved = await callApi(page, "/settings", {
      method: "PUT",
      body: {
        sponsorBlock: { enabled: false, categories: ["intro", "sponsor", "sponsor"] },
        player: {
          quality: "720p",
          subtitles: "en",
          audio: "de",
          playbackRate: 1.25,
          mirror: true,
          loop: true,
          autoplay: false,
          autoPlaylist: true,
        },
        comments: { danmaku: true },
      },
    });
    expect(saved.status).toBe(200);
    // Canonical order and deduplicated, whatever order the client sent.
    expect((saved.body as any).settings).toEqual({
      sponsorBlock: { enabled: false, categories: ["sponsor", "intro"] },
      player: {
        quality: "720p",
        subtitles: "en",
        audio: "de",
        playbackRate: 1.25,
        mirror: true,
        loop: true,
        autoplay: false,
        autoPlaylist: true,
        relatedVideos: true,
        style: "dominik",
        controlsHideDelayMs: 3000,
      },
      comments: { danmaku: true },
    });

    // The document lives in the database, not in the page: a reload still sees it.
    await page.reload();
    const reread = await callApi(page, "/settings");
    expect((reread.body as any).settings).toEqual((saved.body as any).settings);
  });

  test("rejects categories outside the supported set", async ({ page }) => {
    await signIn(page);

    const invalid = await callApi(page, "/settings", {
      method: "PUT",
      body: { sponsorBlock: { categories: ["merch"] } },
    });
    expect(invalid.status).toBe(400);
  });

  test("rejects playback defaults the player cannot represent", async ({ page }) => {
    await signIn(page);

    // Not a 0.25 step.
    const badSpeed = await callApi(page, "/settings", {
      method: "PUT",
      body: { player: { playbackRate: 1.1 } },
    });
    expect(badSpeed.status).toBe(400);

    // Not a height the menu offers.
    const badQuality = await callApi(page, "/settings", {
      method: "PUT",
      body: { player: { quality: "4k" } },
    });
    expect(badQuality.status).toBe(400);

    // Not a language tag.
    const badLanguage = await callApi(page, "/settings", {
      method: "PUT",
      body: { player: { subtitles: "English, please" } },
    });
    expect(badLanguage.status).toBe(400);

    for (const controlsHideDelayMs of [100, 30_001, 1500.5]) {
      const badDelay = await callApi(page, "/settings", {
        method: "PUT",
        body: { player: { controlsHideDelayMs } },
      });
      expect(badDelay.status).toBe(400);
    }
  });

  test("maps the legacy standard style to text-heavy", async ({ page }) => {
    await signIn(page);

    const saved = await callApi(page, "/settings", {
      method: "PUT",
      body: { player: { style: "standard" } },
    });
    expect(saved.status).toBe(200);
    expect((saved.body as any).settings.player.style).toBe("text-heavy");

    await callApi(page, "/settings", { method: "PUT", body: {} });
  });

  test("an empty body restores the defaults", async ({ page }) => {
    await signIn(page);

    const restored = await callApi(page, "/settings", { method: "PUT", body: {} });
    expect(restored.status).toBe(200);
    // Also leaves the account at defaults for the rest of the suite.
    expect((restored.body as any).settings).toEqual(DEFAULT_SETTINGS);
  });
});
