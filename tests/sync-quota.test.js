import test from 'node:test';
import { fastSyncClock } from '../test-support/sync-clock.js';
import assert from 'node:assert/strict';
import { GMAIL_ACCOUNT, loadGmail, gmailHasMore, forgetGmail } from '../src/gmail.js';

function session() {
  return { email: GMAIL_ACCOUNT, token: 'test-placeholder', expiresAt: Date.now() + 3600000 };
}

function thread(id, historyId, internalDate = 1000, subject = id) {
  return Response.json({
    id, historyId, messages: [{ internalDate, labelIds: ['INBOX'], snippet: 'Hello', payload: { headers: [
      { name: 'Subject', value: subject }, { name: 'From', value: 'Test User <sender@example.com>' }
    ] } }]
  });
}

test('one manual retry resumes unfinished detail reads even when the list has no versions', async t => {
  fastSyncClock(t);
  const s = session();
  let lists = 0, limited = true, inFlight = 0, maxInFlight = 0;
  const details = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') {
      lists++;
      return Response.json({ threads: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id })) });
    }
    details.push(id);
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    await new Promise(resolve => setImmediate(resolve));
    inFlight--;
    if (id === 'd' && limited) return Response.json({ error: { code: 429 } }, { status: 429 });
    return thread(id, undefined);
  });
  const doubleClick = await Promise.allSettled([loadGmail(s), loadGmail(s)]);
  assert.ok(doubleClick.every(result => result.status === 'rejected'));
  assert.equal(lists, 1);
  assert.deepEqual(details, ['a', 'b', 'c', 'd']);
  limited = false;
  assert.equal((await loadGmail(s)).length, 5);
  assert.equal(lists, 1);
  assert.deepEqual(details, ['a', 'b', 'c', 'd', 'd', 'e']);
  await loadGmail(s);
  assert.equal(lists, 2);
  assert.deepEqual(details.slice(6), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(maxInFlight, 1);
});

test('refresh reuses unchanged thread versions, fetches mutations and evicts removed threads', async t => {
  fastSyncClock(t);
  const s = session();
  let run = 0;
  const details = [];
  const pages = [
    [{ id: 'a', historyId: '1' }, { id: 'b', historyId: '1' }, { id: 'gone', historyId: '1' }],
    [{ id: 'a', historyId: '1' }, { id: 'b', historyId: '2' }, { id: 'c', historyId: '3' }],
    [{ id: 'a' }, { id: 'b', historyId: '2' }, { id: 'gone', historyId: '1' }],
    [{ id: 'a', historyId: '3' }, { id: 'gone', historyId: '1' }]
  ];
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') {
      assert.match(url.searchParams.get('fields'), /historyId/);
      return Response.json({ threads: pages[run++] });
    }
    assert.match(url.searchParams.get('fields'), /historyId/);
    details.push(id);
    if (id === 'gone' && run === 3) return new Response(null, { status: 404 });
    const version = String(run);
    return thread(id, version, 1000 * run + (id === 'c' ? 100 : 0), id + ' version ' + version);
  });

  await loadGmail(s);
  assert.deepEqual(details.splice(0), ['a', 'b', 'gone']);
  const second = await loadGmail(s);
  assert.deepEqual(details.splice(0), ['b', 'c']);
  assert.deepEqual(second.map(x => x.title), ['c version 2', 'b version 2', 'a version 1']);
  const third = await loadGmail(s);
  assert.deepEqual(details.splice(0), ['a', 'gone']);
  assert.deepEqual(third.map(x => x.title), ['a version 3', 'b version 2']);
  await loadGmail(s);
  assert.deepEqual(details, ['gone']);
});

test('failed page requests resume at the continuation token and thread details are session scoped', async t => {
  fastSyncClock(t);
  const s = session();
  let fail = true;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') {
      const page = url.searchParams.get('pageToken');
      requests.push(page || 'first');
      if (!page) return Response.json({ threads: [{ id: 'a', historyId: '1' }], nextPageToken: 'more' });
      if (fail) return Response.json({ error: { code: 429 } }, { status: 429 });
      return Response.json({ threads: [{ id: 'b', historyId: '1' }] });
    }
    requests.push(id);
    return thread(id, '1');
  });
  await assert.rejects(loadGmail(s));
  fail = false;
  await loadGmail(s);
  assert.deepEqual(requests.splice(0), ['first', 'more', 'more', 'a', 'b']);
  forgetGmail(s);
  await loadGmail(session());
  assert.deepEqual(requests, ['first', 'more', 'a', 'b']);
});

test('expansion hydrates only additional IDs from the listing, including versionless rows', async t => {
  fastSyncClock(t);
  const s = session();
  const requests = [];
  const ids = Array.from({ length: 49 }, (_, i) => String(i));
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    requests.push(id);
    if (id === 'threads') return Response.json({ threads: ids.map(id => ({ id })) });
    if (id === '17') return new Response(null, { status: 404 });
    return thread(id, undefined, Number(id));
  });
  const initial = await loadGmail(s, 20);
  assert.equal(initial.length, 19);
  assert.equal(gmailHasMore(s, 20), true);
  assert.deepEqual(requests.splice(0), ['threads', ...ids.slice(0, 20)]);
  const expanded = await loadGmail(s, 40);
  assert.equal(expanded.length, 39);
  assert.equal(expanded[0].id, '39');
  assert.deepEqual(requests.splice(0), ids.slice(20, 40));
  assert.equal(gmailHasMore(s, 40), true);
  await loadGmail(s, 60);
  assert.equal(gmailHasMore(s, 60), false);
  assert.deepEqual(requests.splice(0), ids.slice(40));
  await loadGmail(s, 60);
  assert.deepEqual(requests.splice(0), ['threads', ...ids]);
  forgetGmail(s);
  assert.equal(gmailHasMore(s, 20), false);
});

test('the per-session detail budget spans 20→40→60, retries, and subsequent refreshes', async t => {
  fastSyncClock(t);
  const s = session();
  const ids = Array.from({ length: 60 }, (_, i) => String(i + 1));
  const calls = [];
  let limited = true;
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') return Response.json({ threads: ids.map(id => ({ id })) });
    calls.push({ id, at: performance.now() });
    if (id === '45' && limited) return new Response(null, { status: 429 });
    if (id === '15') return new Response(null, { status: 404 });
    return thread(id, undefined, Number(id));
  });
  const updates = [];
  const options = { onProgress: update => updates.push(update) };
  await loadGmail(s, 20, options);
  assert.deepEqual(updates.map(u => u.processed), Array.from({ length: 21 }, (_, i) => i));
  assert.equal(updates[0].mode, 'initial');
  assert.equal(updates[0].total, 20);
  assert.deepEqual(updates[16].entries.map(e => e.id), ids.slice(0, 16).filter(id => id !== '15').reverse());
  updates.length = 0;
  await loadGmail(s, 40, options);
  assert.equal(updates[0].processed, 20);
  assert.equal(updates[0].mode, 'expand');
  assert.equal(updates.at(-1).entries.length, 39);
  await assert.rejects(loadGmail(s, 60, options), error => error.code === 'GMAIL_QUOTA');
  assert.equal(updates.at(-1).processed, 44);
  limited = false;
  updates.length = 0;
  await loadGmail(s, 60, options);
  assert.equal(updates[0].processed, 44);
  assert.deepEqual(calls.map(request => request.id), [...ids.slice(0, 45), ...ids.slice(44)]);
  assert.deepEqual(calls.slice(0, 3).map(r => r.at), [0, 0, 2000]);
  for (let i = 2; i < calls.length; i++) assert.ok(calls[i].at - calls[i - 1].at >= 2000);
  const previous = calls.at(-1).at;
  updates.length = 0;
  await loadGmail(s, 60, options);
  assert.equal(calls.at(-60).at - previous, 2000);
  assert.ok(updates.every(u => u.mode === 'refresh' && u.entries === null));
});

test('sign-out cancels the scheduled wait before the next network call or progress update', async t => {
  const s = session();
  const ids = [];
  const progress = [];
  let waiting;
  const enteredWait = new Promise(resolve => { waiting = resolve; });
  const realTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => {
    if (delay <= 2000) waiting();
    return realTimeout(fn, delay, ...args);
  });
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') return Response.json({ threads: ['1','2','3'].map(id => ({ id })) });
    ids.push(id);
    return thread(id, '1');
  });
  const active = loadGmail(s, 20, { onProgress: data => progress.push(data.processed) });
  await enteredWait;
  forgetGmail(s);
  await assert.rejects(active, err => err.code === 'AUTH_REQUIRED');
  assert.deepEqual(ids, ['1','2']);
  assert.deepEqual(progress, [0,1,2]);
  await assert.rejects(loadGmail(s, 20), err => err.code === 'AUTH_REQUIRED');
});

test('an expiring session never enters a wait it cannot complete', async t => {
  fastSyncClock(t);
  const s = { ...session(), expiresAt: Date.now() + 1000 };
  const ids = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') return Response.json({ threads: ['1','2','3'].map(id => ({ id })) });
    ids.push(id);
    return thread(id, '1');
  });
  await assert.rejects(loadGmail(s, 20), err => err.code === 'AUTH_REQUIRED');
  assert.equal(performance.now(), 0);
  assert.deepEqual(ids, ['1','2']);
});
