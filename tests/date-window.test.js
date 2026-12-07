import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customWindow, dateInputValue, presetWindow } from '../src/dateWindow.js';

// The node test runner isolates this file in its own process.
process.env.TZ = 'America/Toronto';

test('a preset includes today and uses local calendar midnights across a year boundary', () => {
  const now = new Date(2026, 0, 2, 19, 30);
  assert.deepEqual(presetWindow(7, now), {
    days: 7,
    startMs: new Date(2025, 11, 27).getTime(),
    endMs: new Date(2026, 0, 3).getTime(),
  });
  assert.equal(now.getHours(), 19);
});

test('single-day windows cover a whole local day through both DST transitions', () => {
  for (const [date, hours] of [['2026-03-08', 23], ['2026-11-01', 25]]) {
    const { startMs, endMs } = customWindow(date, date);
    assert.equal(dateInputValue(startMs), date);
    assert.equal(dateInputValue(endMs - 1), date);
    assert.equal((endMs - startMs) / 3_600_000, hours);
    const preset = presetWindow(1, new Date(startMs));
    assert.equal(preset.startMs, startMs);
    assert.equal(preset.endMs, endMs);
  }
});

test('custom dates can span several years and include leap day', () => {
  const range = customWindow('2020-02-29', '2024-02-29');
  assert.equal(range.days, null);
  assert.equal(dateInputValue(range.startMs), '2020-02-29');
  assert.equal(dateInputValue(range.endMs), '2024-03-01');
});

test('invalid dates and reversed windows fail before a window is returned', () => {
  for (const [start, end] of [['', ''], ['2025-02-29', '2026-02-28'], ['2026-05-05', '2026-05-04']]) {
    assert.throws(() => customWindow(start, end), RangeError);
  }
});
