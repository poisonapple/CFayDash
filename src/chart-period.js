// Count calendar days independent of the length of a day in the viewer's time zone.
function calendarDay(date) {
  const utc = new Date(0);
  utc.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
  return utc.getTime() / 86_400_000;
}

// The range includes startMs and excludes endMs. First/last days may be partial.
export function summarizePeriod(entries, startMs, endMs) {
  const start = new Date(startMs);
  const startDay = calendarDay(start);
  const days = calendarDay(new Date(endMs - 1)) - startDay + 1;
  if (!Number.isFinite(days) || !(endMs > startMs)) throw new RangeError('Invalid chart period');
  const groupDays = Math.ceil(days / 12);
  const bins = [];
  function boundary(offset) {
    if (offset === 0) return start;
    if (offset >= days) return new Date(endMs);
    const day = new Date(start);
    day.setDate(day.getDate() + offset);
    day.setHours(0, 0, 0, 0);
    return day;
  }
  for (let offset = 0; offset < days; offset += groupDays) {
    bins.push({ begin: boundary(offset), end: boundary(offset + groupDays), activity: 0, opportunities: 0, replies: 0 });
  }
  let activity = 0;
  let replies = 0;
  const opportunities = [];
  for (const entry of entries) {
    if (!(entry.timestamp >= startMs && entry.timestamp < endMs)) continue;
    const offset = calendarDay(new Date(entry.timestamp)) - startDay;
    const bin = bins[Math.floor(offset / groupDays)];
    bin.activity++;
    activity++;
    if (entry.opportunity) {
      bin.opportunities++;
      opportunities.push(entry);
    }
    if (entry.needsReply) {
      bin.replies++;
      replies++;
    }
  }
  return { bins, groupDays, activity, opportunities, replies };
}
