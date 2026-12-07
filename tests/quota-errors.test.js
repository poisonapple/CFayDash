import test from 'node:test';
import assert from 'node:assert/strict';
import { GMAIL_ACCOUNT, connectGmail, loadGmail } from '../src/gmail.js';

const range = { startMs: 0, endMs: 100000 };

const now = Date.UTC(2027, 0, 1);
const token = 'private-test-token';
const privateId = 'private-inferrable-thread-id';
const session = () => ({ token, email: GMAIL_ACCOUNT, expiresAt: now + 3600000 });
const rpc = (type, detail) => ({ '@type': 'type.googleapis.com/google.rpc.' + type, ...detail });
const legacy = reason => ({ errors: [{ reason }] });

async function listingError(t, status, error, headers = {}) {
  t.mock.method(Date, 'now', () => now);
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json({ error }, { status, headers }));
  const result = await loadGmail(session(), range).then(() => assert.fail('Expected a Gmail API error'), error => error);
  assert.equal(calls.mock.callCount(), 1, 'Do not retry a rejected list automatically');
  return result;
}

test('per-user rate limit honors the longest valid Google retry hint', async t => {
  const error = await listingError(t, 403, {
    ...legacy('userRateLimitExceeded'),
    message: 'Private message body',
    details: [rpc('RetryInfo', { retryDelay: '72.250s' })]
  }, { 'Retry-After': '60' });
  assert.equal(error.code, 'GMAIL_QUOTA');
  assert.equal(error.kind, 'rate');
  assert.equal(error.retryAt, now + 72250);
  assert.equal(error.retrySource, 'google');
  assert.equal(error.diagnostics.scope, 'account');
  assert.match(error.message, /Google asks you to wait/);
  assert.match(error.message, /for this account.*listing inbox activity \(userRateLimitExceeded\)/);
  assert.doesNotMatch(error.message, /Private message body|private-test-token/);
});

test('project rate limit honors Retry-After HTTP date without disclosing Google identifiers', async t => {
  const retryAt = now + 187000;
  const error = await listingError(t, 429, {
    status: 'RESOURCE_EXHAUSTED',
    details: [rpc('ErrorInfo', {
      reason: 'RATE_LIMIT_EXCEEDED',
      metadata: { consumer: 'projects/private-project-id', quota_unit: '1/min/{project}' }
    })]
  }, { 'Retry-After': new Date(retryAt).toUTCString() });
  assert.equal(error.kind, 'rate');
  assert.equal(error.retryAt, retryAt);
  assert.equal(error.retrySource, 'google');
  assert.deepEqual(error.diagnostics, { scope: 'project', window: 'minute', limitId: null, limitValue: null });
  assert.match(error.message, /project’s Gmail request rate limit/);
  assert.match(error.message, /RATE_LIMIT_EXCEEDED/);
  assert.doesNotMatch(error.message, /private-project-id/);
});

test('daily limits without a reset time do not invite immediate retries', async t => {
  const error = await listingError(t, 403, legacy('dailyLimitExceeded'));
  assert.equal(error.kind, 'daily');
  assert.equal(error.retryAt, null);
  assert.match(error.message, /daily quota resets/);
  assert.match(error.message, /dailyLimitExceeded/);
});

test('zero project quota requires a configuration change, even with a retry hint', async t => {
  const error = await listingError(t, 429, {
    status: 'RESOURCE_EXHAUSTED',
    details: [rpc('QuotaFailure', { violations: [{ quotaId: 'ReadRequestsPerMinutePerProject', quotaValue: '0' }] })]
  }, { 'Retry-After': '10' });
  assert.equal(error.kind, 'project');
  assert.equal(error.retryAt, null);
  assert.equal(error.retrySource, null);
  assert.deepEqual(error.diagnostics, { scope: 'project', window: 'minute', limitId: 'ReadRequestsPerMinutePerProject', limitValue: 0 });
  assert.match(error.message, /quota limit of zero/);
  assert.match(error.message, /project owner/);
});

test('generic resource exhaustion identifies the operation without guessing a reset', async t => {
  const error = await listingError(t, 403, { status: 'RESOURCE_EXHAUSTED' });
  assert.equal(error.kind, 'other');
  assert.equal(error.retryAt, null);
  assert.match(error.message, /listing inbox activity \(RESOURCE_EXHAUSTED\)/);
});

test('429 during account verification with an unreadable payload gets a short cooldown', async t => {
  t.mock.method(Date, 'now', () => now);
  Object.defineProperty(globalThis, 'google', { configurable: true, value: { accounts: { oauth2: {
    initTokenClient: options => ({ requestAccessToken: () => options.callback({ access_token: token, expires_in: 3600 }) })
  } } } });
  t.after(() => delete globalThis.google);
  t.mock.method(globalThis, 'fetch', async () => new Response('private non-JSON error', { status: 429, headers: { 'Retry-After': 'invalid' } }));
  await assert.rejects(connectGmail('123-test.apps.googleusercontent.com'), error => {
    assert.equal(error.kind, 'rate');
    assert.equal(error.retryAt, now + 60000);
    assert.equal(error.retrySource, 'local');
    assert.match(error.message, /Google supplied no future retry time/);
    assert.match(error.message, /verifying your Gmail account \(HTTP 429\)/);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
});

test('a quota rejection during a detail fetch omits thread IDs and unsafe reason text', async t => {
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async url => url.pathname.endsWith('/' + privateId)
    ? Response.json({ error: legacy(privateId) }, { status: 429 })
    : Response.json({ threads: [{ id: privateId }] }));
  await assert.rejects(loadGmail(session(), range), error => {
    assert.equal(error.code, 'GMAIL_QUOTA');
    assert.match(error.message, /reading a conversation \(HTTP 429\)/);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
});


test('safe structured diagnostics identify the exact Gmail account limit and its window', async t => {
  const error = await listingError(t, 429, { details: [rpc('ErrorInfo', {
    reason: 'RATE_LIMIT_EXCEEDED', metadata: {
      quota_unit: '1/min/{project}/{user}', quota_limit: 'defaultPerMinutePerUser',
      quota_limit_value: '6000', consumer: 'projects/private-project-id'
    }
  })] });
  assert.deepEqual(error.diagnostics, { limitId: 'defaultPerMinutePerUser', scope: 'account', window: 'minute', limitValue: 6000 });
  assert.equal(error.reason, 'RATE_LIMIT_EXCEEDED');
  assert.equal(error.operation, 'listing inbox activity');
  assert.match(error.message, /6,000 per minute/);
  assert.match(error.message, /defaultPerMinutePerUser/);
  assert.doesNotMatch(error.message + JSON.stringify(error), /private-project-id/);
});

test('opaque identifiers and malformed limit values never enter the diagnostic output', async t => {
  const error = await listingError(t, 429, { details: [rpc('ErrorInfo', {
    reason: 'RATE_LIMIT_EXCEEDED', metadata: {
      quota_limit: 'defaultPerMinutePerUser/private-project-id', quota_limit_value: 'private-id-6000',
      quota_unit: '1/100s/{project}/{user}'
    }
  })] });
  assert.deepEqual(error.diagnostics, { limitId: null, scope: 'account', window: '100 seconds', limitValue: null });
  assert.doesNotMatch(error.message + JSON.stringify(error), /private/);
});

test('HTTP 429 without Google quota details leaves the affected scope and window unknown', async t => {
  const error = await listingError(t, 429, { status: 'RESOURCE_EXHAUSTED', message: 'Untrusted prose about account details' });
  assert.deepEqual(error.diagnostics, { limitId: null, scope: 'unknown', window: null, limitValue: null });
  assert.equal(error.retryAt, now + 60000);
  assert.equal(error.retrySource, 'local');
  assert.doesNotMatch(error.message, /will reset|Untrusted/);
});
