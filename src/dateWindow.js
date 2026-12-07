function dayBoundary(date, offset = 0) {
  const result = new Date(date);
  result.setDate(result.getDate() + offset);
  result.setHours(0, 0, 0, 0);
  return result.getTime();
}

export function validRange(range) {
  return Number.isSafeInteger(range?.startMs) && Number.isSafeInteger(range?.endMs) &&
    Number.isFinite(new Date(range.startMs).getTime()) && Number.isFinite(new Date(range.endMs).getTime()) &&
    range.startMs < range.endMs;
}

// All windows include the start and exclude the midnight following the last selected date.
export function presetWindow(days, now = new Date()) {
  if (!Number.isInteger(days) || days < 1) throw new RangeError('Choose a positive number of days.');
  return { days, startMs: dayBoundary(now, 1 - days), endMs: dayBoundary(now, 1) };
}

export function dateInputValue(timestamp) {
  const date = new Date(timestamp);
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function parseDate(value) {
  if (!/^\d{4,}-\d{2}-\d{2}$/.test(value)) return NaN;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  // Date silently rolls invalid input such as February 30 into the next month.
  return year > 0 && dateInputValue(date) === value ? date.getTime() : NaN;
}

export function customWindow(start, end) {
  const startMs = parseDate(start);
  const lastDay = parseDate(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(lastDay)) {
    throw new RangeError('Enter a valid start date and end date.');
  }
  if (lastDay < startMs) throw new RangeError('End date must be on or after start date.');
  const endMs = dayBoundary(lastDay, 1);
  if (!Number.isFinite(endMs)) throw new RangeError('End date is outside the supported calendar.');
  return { days: null, startMs, endMs };
}
