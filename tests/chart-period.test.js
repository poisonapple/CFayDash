import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizePeriod } from '../src/chart-period.js';

process.env.TZ = 'America/Toronto';
function local(year, month, day, hour = 0) {
  return new Date(year, month - 1, day, hour).getTime();
}
function entry(timestamp, fields) {
  return { timestamp, ...fields };
}

test('historical calendar-day bins include both repeated fall-back hours and exclude the endpoint', () => {
  const start = local(2023, 11, 4);
  const end = local(2023, 11, 7);
  const repeatedHour = [Date.parse('2023-11-05T01:30:00-04:00'), Date.parse('2023-11-05T01:30:00-05:00')];
  const period = summarizePeriod([
    entry(start - 1), entry(start), entry(repeatedHour[0], { opportunity: true }),
    entry(repeatedHour[1], { needsReply: true }), entry(end - 1), entry(end)
  ], start, end);
  assert.equal(period.groupDays, 1);
  assert.deepEqual(period.bins.map(bin => bin.activity), [1, 2, 1]);
  assert.deepEqual(period.bins.map(bin => (bin.end - bin.begin) / 3_600_000), [24, 25, 24]);
  assert.equal(period.activity, 4);
  assert.equal(period.opportunities.length, 1);
  assert.equal(period.replies, 1);
});

test('spring-forward and partial endpoints preserve the selected local dates', () => {
  const start = local(2024, 3, 9, 15);
  const end = local(2024, 3, 11, 10);
  const { bins } = summarizePeriod([entry(start - 1), entry(local(2024, 3, 11)), entry(end)], start, end);
  assert.equal(+bins[0].begin, start);
  assert.equal(+bins.at(-1).end, end);
  assert.equal((bins[1].end - bins[1].begin) / 3_600_000, 23);
  assert.deepEqual(bins.map(bin => bin.activity), [0, 0, 1]);
});

test('multi-year ranges stay bounded and include leap day and the final date', () => {
  const start = local(2016, 1, 1);
  const end = local(2026, 7, 1);
  const records = [entry(start), entry(local(2020, 2, 29)), entry(end - 1)];
  const { bins, activity } = summarizePeriod(records, start, end);
  assert.ok(bins.length <= 12);
  assert.equal(+bins[0].begin, start);
  assert.equal(+bins.at(-1).end, end);
  assert.equal(activity, 3);
  for (const bin of bins) {
    assert.equal(bin.activity, records.filter(e => e.timestamp >= bin.begin && e.timestamp < bin.end).length);
  }
});
