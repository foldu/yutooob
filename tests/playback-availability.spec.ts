import { expect, test } from "@playwright/test";

import { playbackUnavailableMessage } from "../packages/frontend/src/lib/playbackAvailability";

test("a YouTube bot check is reported with its real reason", () => {
  expect(
    playbackUnavailableMessage({
      status: "LOGIN_REQUIRED",
      reason: "Sign in to confirm you’re not a bot",
    }),
  ).toBe(
    'YouTube is blocking this server with a bot check: "Sign in to confirm you’re not a bot". The player is not broken. Try again later.',
  );
});

test("other non-playable responses keep their status and reason", () => {
  expect(
    playbackUnavailableMessage({
      status: "LOGIN_REQUIRED",
      reason: "Sign in to confirm your age.",
    }),
  ).toBe("YouTube refused playback (LOGIN_REQUIRED): Sign in to confirm your age.");
  expect(playbackUnavailableMessage({ status: "UNPLAYABLE" })).toBe(
    "YouTube refused playback (UNPLAYABLE).",
  );
});

test("a playable response has no refusal message", () => {
  expect(playbackUnavailableMessage({ status: "OK", reason: "" })).toBeNull();
  expect(playbackUnavailableMessage(undefined)).toBeNull();
});

test("the German bot check identifies the server challenge", () => {
  const reason = "Melde dich an, damit wir sehen, dass du kein Bot bist";
  const message = playbackUnavailableMessage({ status: "LOGIN_REQUIRED", reason });
  expect(message).toContain(reason);
  expect(message).toContain("this server");
  expect(message).toContain("not broken");
});
