// Feed polls can overlap an import or a previous poll. Share the queued work
// through the SQLite commit, so concurrent polls never write the same batch.
export function createChannelRefreshQueue(
  batchSize: number,
  refresh: (channelIds: string[]) => Promise<void>,
) {
  const pending = new Map<string, Promise<void>>();
  let tail = Promise.resolve();

  return async (channelIds: string[]): Promise<void> => {
    const waiting = new Set<Promise<void>>();
    const missing: string[] = [];
    for (const channelId of new Set(channelIds)) {
      const existing = pending.get(channelId);
      if (existing) waiting.add(existing);
      else missing.push(channelId);
    }

    for (let offset = 0; offset < missing.length; offset += batchSize) {
      const batch = missing.slice(offset, offset + batchSize);
      const work = tail
        .then(() => refresh(batch))
        .finally(() => {
          for (const channelId of batch) pending.delete(channelId);
        });
      for (const channelId of batch) pending.set(channelId, work);
      waiting.add(work);
      tail = work.catch(() => {});
    }
    await Promise.all(waiting);
  };
}
