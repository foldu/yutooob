import { expect, test } from "@playwright/test";
import { createChannelRefreshQueue } from "../packages/backend/src/lib/channelRefreshQueue";

test("overlapping feed requests share queued channels until persistence finishes", async () => {
  const batches: string[][] = [];
  let finishWrite!: () => void;
  const writing = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  const refresh = createChannelRefreshQueue(2, async (channels) => {
    batches.push(channels);
    await writing;
  });

  const first = refresh(["music", "news", "music", "sport"]);
  await Promise.resolve();
  const second = refresh(["news", "sport", "travel"]);
  await Promise.resolve();
  expect(batches).toEqual([["music", "news"]]);
  finishWrite();
  await Promise.all([first, second]);
  expect(batches).toEqual([["music", "news"], ["sport"], ["travel"]]);
  await refresh(["sport"]);
  expect(batches.at(-1)).toEqual(["sport"]);
});

test("a rejected batch frees its channels and does not block the queue", async () => {
  const calls: string[] = [];
  const refresh = createChannelRefreshQueue(1, async ([channel]) => {
    calls.push(channel);
    if (calls.length === 1) throw new Error("write failed");
  });
  const failed = refresh(["news"]);
  const next = refresh(["music"]);
  await expect(failed).rejects.toThrow("write failed");
  await next;
  await refresh(["news"]);
  expect(calls).toEqual(["news", "music", "news"]);
});
