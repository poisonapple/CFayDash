import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { beginGoogleRedirect, getGoogleRedirectUri, takeGoogleRedirect } from '../src/googleRedirect.js';

const client = '123-web.apps.googleusercontent.com';
const uri = 'https://example.test/dashboard/';
const scope = 'https://www.googleapis.com/auth/gmail.readonly';

function tab(t) {
  const storage = new Map();
  const location = { href: uri, assign: t.mock.fn(), replace: t.mock.fn() };
  const sessionStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  };
  const history = { replaceState: (_state, _title, href) => { location.href = href; } };
  globalThis.window = { location, crypto: webcrypto, sessionStorage, history };
  t.after(() => delete globalThis.window);
  const start = range => {
    beginGoogleRedirect(client, range);
    return new URL(location.assign.mock.calls.at(-1).arguments[0]);
  };
  const callback = (state, overrides = {}) => new URLSearchParams({
    state, access_token: 'fixture.only-test', token_type: 'bearer', expires_in: '3599', scope, ...overrides
  }).toString();
  return { storage, location, history, sessionStorage, start, callback };
}

test('consent uses strong unique state, current exact app path, one scope and an account chooser', t => {
  const { location, storage, start } = tab(t);
  location.href = uri + '?next=https://other.example/#activity';
  assert.equal(getGoogleRedirectUri(), uri);
  const target = start();
  assert.equal(target.origin + target.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = target.searchParams;
  for (const [name, value] of Object.entries({
    redirect_uri: uri, client_id: client, scope, include_granted_scopes: 'false', prompt: 'select_account', response_type: 'token'
  })) assert.equal(p.get(name), value);
  assert.equal(p.has('login_hint'), false);
  assert.match(p.get('state'), /^[a-f0-9]{64}$/);
  const stored = JSON.parse([...storage.values()][0]);
  assert.deepEqual(Object.keys(stored).sort(), ['createdAt', 'state', 'uri']);
  assert.equal(stored.state, p.get('state'));
  assert.notEqual(start().searchParams.get('state'), stored.state);
});

test('valid grant is returned once and scrubbed from history before the app receives it', t => {
  const { location, callback, storage, start } = tab(t);
  const range = { startMs: Date.UTC(2025, 0, 4), endMs: Date.UTC(2025, 0, 5), days: null };
  const request = start(range);
  const href = uri + '#' + callback(request.searchParams.get('state'));
  location.href = href;
  const result = takeGoogleRedirect();
  assert.deepEqual(result.range, range);
  assert.deepEqual(result.grant, { access_token: 'fixture.only-test', token_type: 'Bearer', expires_in: 3599, scope });
  assert.equal(location.href, uri);
  assert.equal(storage.size, 0);
  assert.equal(takeGoogleRedirect(), null);
  location.href = href;
  assert.match(takeGoogleRedirect().error, /does not match/);
});

test('back navigation, incorrect state and a different callback path preserve a pending request', t => {
  const { location, callback, start, storage } = tab(t);
  const state = start().searchParams.get('state');
  location.href = uri + '?tab=activity#today';
  assert.equal(takeGoogleRedirect(), null);
  assert.equal(storage.size, 1);
  location.href = uri + '#' + callback('bad-state');
  assert.match(takeGoogleRedirect().error, /does not match/);
  location.href = uri + 'other#' + callback(state);
  assert.match(takeGoogleRedirect().error, /does not match/);
  assert.equal(storage.size, 1);
  location.href = uri + '#' + callback(state);
  assert.ok(takeGoogleRedirect().grant);
});

test('expired callbacks and canceled consent are handled without reflecting Google error details', t => {
  const { location, start, storage, callback } = tab(t);
  const stale = start();
  const [key, value] = [...storage.entries()][0];
  const record = JSON.parse(value);
  record.createdAt -= 16 * 60000;
  storage.set(key, JSON.stringify(record));
  location.href = uri + '#' + callback(stale.searchParams.get('state'));
  assert.match(takeGoogleRedirect().error, /expired/);
  assert.equal(location.href, uri);
  assert.equal(storage.size, 0);
  const state = start().searchParams.get('state');
  location.href = uri + '?' + new URLSearchParams({ state, error: 'access_denied', error_description: 'PRIVATE_DETAILS' });
  const message = takeGoogleRedirect().error;
  assert.match(message, /canceled/);
  assert.doesNotMatch(message, /PRIVATE_DETAILS/);
  assert.equal(location.href, uri);
  assert.equal(storage.size, 0);
});

test('rejects malformed transport, grant types, scopes and values, and strips callback credentials', t => {
  const { location, start, callback } = tab(t);
  for (const overrides of [
    { expires_in: '0' }, { expires_in: '-1' }, { expires_in: 'Infinity' }, { expires_in: '1.5' },
    { token_type: 'MAC' }, { access_token: '' }, { access_token: 'Bad\nData' },
    { scope: '' }, { scope: scope + ' other' }, { response_type: 'code' },
    { code: 'no-code-exchange' }, { id_token: 'unsupported' }, { refresh_token: 'unsupported' }
  ]) {
    const state = start().searchParams.get('state');
    location.href = uri + '#' + callback(state, overrides);
    assert.ok(takeGoogleRedirect().error, JSON.stringify(overrides));
    assert.equal(location.href, uri);
  }
  for (const href of [qs => '?' + qs, qs => '?code=unexpected#' + qs, qs => '#' + qs + '&access_token=duplicate']) {
    const state = start().searchParams.get('state');
    location.href = uri + href(callback(state));
    assert.ok(takeGoogleRedirect().error);
    assert.equal(location.href, uri);
  }
});

test('requires a usable origin, valid web client and session storage before leaving the dashboard', t => {
  const { location, sessionStorage } = tab(t);
  assert.throws(() => beginGoogleRedirect('invalid'), /client ID/);
  location.href = 'http://example.test/inbox';
  assert.throws(() => beginGoogleRedirect(client), /HTTPS/);
  location.href = 'http://localhost:3000/';
  assert.equal(getGoogleRedirectUri(), 'http://localhost:3000/');
  sessionStorage.setItem = () => { throw new Error('blocked'); };
  assert.throws(() => beginGoogleRedirect(client), /session storage/);
  assert.equal(location.assign.mock.callCount(), 0);
});
