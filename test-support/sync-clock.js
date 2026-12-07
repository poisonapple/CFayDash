// Advance the wall and monotonic clocks together while leaving promise and timer ordering intact.
export function fastSyncClock(t) {
  const realTimeout = globalThis.setTimeout;
  const started = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => started + elapsed);
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms > 2000) return realTimeout(fn, ms, ...args);
    return realTimeout(() => {
      elapsed += ms;
      fn(...args);
    }, 0);
  });
}
