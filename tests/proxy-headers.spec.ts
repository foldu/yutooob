import { expect, test } from "@playwright/test";
import { proxyHeaders } from "../packages/backend/src/lib/proxyHeaders";

test("player requests preserve YouTube.js headers and omit local credentials", () => {
  const headers = proxyHeaders(
    new Headers({
      "content-type": "text/plain;charset=UTF-8",
      cookie: "session=private",
      authorization: "Bearer private",
      "x-forwarded-for": "192.0.2.1",
    }),
    JSON.stringify([
      ["Content-Type", "application/json"],
      ["X-Goog-Visitor-Id", "visitor"],
    ]),
  );
  expect(Object.fromEntries(headers)).toEqual({
    "content-type": "application/json",
    "x-goog-visitor-id": "visitor",
  });
});

test("media requests keep browser range and SABR headers", () => {
  const media = {
    range: "bytes=0-100",
    accept: "application/vnd.yt-ump",
    "content-type": "application/x-protobuf",
  };
  expect(Object.fromEntries(proxyHeaders(new Headers(media), null))).toEqual(media);
});
