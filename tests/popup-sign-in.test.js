import test from 'node:test';
import assert from 'node:assert/strict';
import { connectGmail, verifyGmailGrant, GMAIL_ACCOUNT } from '../src/gmail.js';

const clientId = '123-popup.apps.googleusercontent.com';
const grant = { access_token: 'temporary-test-token', expires_in: '3600' };

function popup(t) {
  const calls = [];
  const oauth2 = {
    initTokenClient(options) {
      return { requestAccessToken(params) { calls.push({ options, params }); } };
    }
  };
  Object.defineProperty(globalThis, 'google', { configurable: true, value: { accounts: { oauth2 } } });
  t.after(() => delete globalThis.google);
  return calls;
}

test('a user click opens the account picker synchronously before any fetch', async t => {
  const calls = popup(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ emailAddress: GMAIL_ACCOUNT }));
  const signIn = connectGmail(clientId);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.prompt, 'select_account');
  assert.ok(!('hint' in calls[0].options));
  assert.equal(fetch.mock.callCount(), 0);
  calls[0].options.callback(grant);
  assert.equal((await signIn).email, GMAIL_ACCOUNT);
  assert.equal(fetch.mock.callCount(), 1);
});

test('an aborted popup ignores a stale grant and a second attempt still works', async t => {
  const calls = popup(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ emailAddress: GMAIL_ACCOUNT }));
  const controller = new AbortController();
  const first = connectGmail(clientId, { signal: controller.signal });
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  const second = connectGmail(clientId);
  calls[0].options.callback(grant);
  await Promise.resolve();
  assert.equal(fetch.mock.callCount(), 0);
  calls[1].options.callback(grant);
  assert.equal((await second).email, GMAIL_ACCOUNT);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a dropped GIS callback times out and cannot later open a session', async t => {
  const calls = popup(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Stale grant must not be used'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signIn = connectGmail(clientId);
  t.mock.timers.tick(120000);
  await assert.rejects(signIn, /timed out/);
  calls[0].options.callback(grant);
  await Promise.resolve();
  assert.equal(fetch.mock.callCount(), 0);
});

test('cancellation during mailbox verification aborts the in-flight profile read', async t => {
  const controller = new AbortController();
  let fetchSignal;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(url.pathname.endsWith('/profile'));
    fetchSignal = init.signal;
    return new Promise((_, reject) => fetchSignal.addEventListener('abort', () => reject(fetchSignal.reason), { once: true }));
  });
  const result = verifyGmailGrant(grant, { signal: controller.signal });
  assert.ok(fetchSignal && !fetchSignal.aborted);
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.ok(fetchSignal.aborted);
});

test('both OAuth paths reject invalid token lifetimes before using the credential', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Invalid grant'));
  for (const expires_in of [0, -1, undefined, null, true, [3600], 'not-a-number', 'Infinity']) {
    await assert.rejects(verifyGmailGrant({ ...grant, expires_in }), { code: 'AUTH_REQUIRED' });
  }
  await assert.rejects(verifyGmailGrant({ expires_in: 300 }), { code: 'AUTH_REQUIRED' });
  assert.equal(fetch.mock.callCount(), 0);
});
