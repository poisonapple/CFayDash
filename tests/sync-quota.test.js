import test from 'node:test';
import { fastSyncClock } from '../test-support/sync-clock.js';
import assert from 'node:assert/strict';
import { GMAIL_ACCOUNT, loadGmail, suspendGmail, restoreGmailCheckpoint, verifyGmailGrant, forgetGmail } from '../src/gmail.js';

const range = { startMs: 0, endMs: 100000 };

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
  const doubleClick = await Promise.allSettled([loadGmail(s, range), loadGmail(s, range)]);
  assert.ok(doubleClick.every(result => result.status === 'rejected'));
  assert.equal(lists, 1);
  assert.deepEqual(details, ['a', 'b', 'c', 'd']);
  limited = false;
  assert.equal((await loadGmail(s, range)).length, 5);
  assert.equal(lists, 1);
  assert.deepEqual(details, ['a', 'b', 'c', 'd', 'd', 'e']);
  await loadGmail(s, range, { refresh: true });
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

  await loadGmail(s, range);
  assert.deepEqual(details.splice(0), ['a', 'b', 'gone']);
  const second = await loadGmail(s, range, { refresh: true });
  assert.deepEqual(details.splice(0), ['b', 'c']);
  assert.deepEqual(second.map(x => x.title), ['c version 2', 'b version 2', 'a version 1']);
  const third = await loadGmail(s, range, { refresh: true });
  assert.deepEqual(details.splice(0), ['a', 'gone']);
  assert.deepEqual(third.map(x => x.title), ['a version 3', 'b version 2']);
  await loadGmail(s, range, { refresh: true });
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
  await assert.rejects(loadGmail(s, range));
  fail = false;
  await loadGmail(s, range);
  assert.deepEqual(requests.splice(0), ['first', 'more', 'more', 'a', 'b']);
  forgetGmail(s);
  await loadGmail(session(), range);
  assert.deepEqual(requests, ['first', 'more', 'a', 'b']);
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
  const active = loadGmail(s, range, { onProgress: data => { if (data.phase === 'reading') progress.push(data.processed); } });
  await enteredWait;
  forgetGmail(s);
  await assert.rejects(active, err => err.code === 'AUTH_REQUIRED');
  assert.deepEqual(ids, ['1','2']);
  assert.deepEqual(progress, [0,1,2]);
  await assert.rejects(loadGmail(s, range), err => err.code === 'AUTH_REQUIRED');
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
  await assert.rejects(loadGmail(s, range), err => err.code === 'AUTH_REQUIRED');
  assert.equal(performance.now(), 0);
  assert.deepEqual(ids, ['1','2']);
});

test('follows every page past 100 threads and resumes a paced read after a quota error', async t => {
  fastSyncClock(t);
  const s = session();
  const ids = Array.from({ length: 213 }, (_, index) => String(index + 1));
  const detailReads = [];
  const listPages = [];
  let limit = true;
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') {
      const offset = Number(url.searchParams.get('pageToken') || 0);
      listPages.push(offset);
      const page = ids.slice(offset, offset + 80).map(id => ({ id }));
      return Response.json({ threads: page, nextPageToken: offset < 160 ? String(offset + 80) : undefined });
    }
    detailReads.push({ id, time: performance.now() });
    if (id === '102' && limit) return new Response(null, { status: 429 });
    if (id === '77') return new Response(null, { status: 404 });
    return thread(id, undefined, Number(id));
  });
  const updates = [];
  const options = { onProgress: u => updates.push(u) };
  await assert.rejects(loadGmail(s, range, options), error => error.code === 'GMAIL_QUOTA');
  assert.deepEqual(listPages, [0,80,160]);
  assert.equal(updates[0].phase, 'listing');
  assert.equal(updates[0].total, null);
  assert.equal(updates.at(-1).processed, 101);
  assert.equal(updates.at(-1).total, 213);
  limit = false;
  updates.length = 0;
  const entries = await loadGmail(s, range, options);
  assert.equal(updates[0].processed, 101);
  assert.equal(updates.at(-1).processed, 213);
  assert.equal(entries.length, 212);
  assert.equal(entries[0].id, '213');
  assert.deepEqual(detailReads.map(x => x.id), [...ids.slice(0, 102), ...ids.slice(101)]);
  for (let i = 2; i < detailReads.length; i++) assert.ok(detailReads[i].time - detailReads[i - 1].time >= 2000);
  await loadGmail(s, range);
  assert.equal(listPages.length, 3);
});

test('an interval includes its start and omits its end, even in a mixed-date conversation', async t => {
  fastSyncClock(t);
  const exact = { startMs: 1289, endMs: 3123 };
  const s = session();
  const conversation = id => ({
    id, messages: [1288,1289,3122,3123].map(d => ({
      internalDate: String(d), snippet: 'Message ' + d,
      labelIds: d === 3123 ? ['UNREAD','SENT'] : ['INBOX'],
      payload: { headers: [{ name: 'Subject', value: 'Subject ' + d }, { name: 'From', value: 'test@example.com' }] }
    }))
  });
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') {
      assert.equal(url.searchParams.get('q'), 'after:0 before:4 -is:chat');
      return Response.json({ threads: [{ id: 'mixed' }, { id: 'outside' }] });
    }
    return id === 'outside' ? thread(id, '1', 3123) : Response.json(conversation(id));
  });
  const entries = await loadGmail(s, exact);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].timestamp, 3122);
  assert.equal(entries[0].unread, false);
  assert.equal(entries[0].title, 'Subject 3122');
  assert.match(entries[0].summary, /^2 messages/);
  assert.doesNotMatch(entries[0].summary, /1288|3123/);
});

test('range change cancels the old read and only publishes summaries relevant to the selected range', async t => {
  fastSyncClock(t);
  const s = session();
  const b = { startMs: 100000, endMs: 200000 };
  const calls = [];
  let reading, block = true;
  const started = new Promise(resolve => { reading = resolve; });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') {
      const old = url.searchParams.get('q').includes('before:100 ');
      calls.push(old ? 'listA' : 'listB');
      return Response.json({ threads: old ? [{ id: 'first' }, { id: 'wait' }] : [{ id: 'selected' }] });
    }
    calls.push(id);
    if (id === 'wait' && block) {
      reading();
      await new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    }
    return thread(id, '1', id === 'selected' ? 120000 : 1000);
  });
  const oldProgress = [];
  const oldRead = loadGmail(s, range, { onProgress: u => oldProgress.push(u) });
  await started;
  const switchRead = loadGmail(s, b);
  await assert.rejects(oldRead, { name: 'AbortError' });
  assert.deepEqual((await switchRead).map(e => e.id), ['selected']);
  assert.equal(oldProgress.at(-1).processed, 1);
  block = false;
  assert.equal((await loadGmail(s, range)).length, 2);
  assert.deepEqual(calls, ['listA', 'first', 'wait', 'listB', 'selected', 'wait']);
});

test('verified in-tab sign-in resumes only after another verified grant and never persists a token in the handle', async t => {
  fastSyncClock(t);
  const details = [];
  let lists = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'profile') return Response.json({ emailAddress: GMAIL_ACCOUNT });
    if (id === 'threads') {
      lists++;
      return Response.json({ threads: ['a','b','c'].map(id => ({ id })) });
    }
    details.push(id);
    return thread(id, undefined);
  });
  const old = await verifyGmailGrant({ access_token:'test-old', expires_in: 1 });
  await assert.rejects(loadGmail(old, range), error => error.code === 'AUTH_REQUIRED');
  const handle = suspendGmail(old, range);
  assert.equal(old.token, '');
  assert.equal(JSON.stringify(handle), '{}');
  assert.equal(restoreGmailCheckpoint(handle, session()), false);
  const fresh = await verifyGmailGrant({ access_token:'test-new', expires_in: 3600 });
  assert.equal(restoreGmailCheckpoint(handle, fresh), true);
  assert.equal(restoreGmailCheckpoint(handle, fresh), false);
  assert.equal((await loadGmail(fresh, range)).length, 3);
  assert.equal(lists, 1);
  assert.deepEqual(details, ['a','b','c']);
  assert.equal(suspendGmail(fresh, range), null);
  assert.equal(fresh.token, '');
});

test('overlapping ranges reuse complete versioned conversations and re-read ones crossing a boundary', async t => {
  fastSyncClock(t);
  const s = session();
  const reads = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const id = url.pathname.split('/').at(-1);
    if (id === 'threads') return Response.json({ threads: ['inside','crossing'].map(id => ({ id, historyId: '1' })) });
    reads.push(id);
    if (id === 'inside') return thread(id, '1', 10000);
    const timestamps = [8000,150000];
    return Response.json({ id, historyId: '1', messages: timestamps.map(time => ({
      internalDate: time, labelIds: ['INBOX'], snippet: String(time), payload:{ headers:[] }
    })) });
  });
  const narrow = await loadGmail(s, range);
  assert.match(narrow.find(e => e.id === 'crossing').summary, /One message/);
  const wider = await loadGmail(s, { startMs: 0, endMs: 200000 });
  assert.match(wider.find(e => e.id === 'crossing').summary, /2 messages/);
  assert.deepEqual(reads, ['inside','crossing','crossing']);
});

test('a repeated or invalid continuation never reports completion and a retry relists', async t => {
  fastSyncClock(t);
  const s = session();
  let failure = 'repeated';
  const pages = [];
  t.mock.method(globalThis, 'fetch', async url => {
    if (!url.pathname.endsWith('/threads')) return thread('a', '1');
    const token = url.searchParams.get('pageToken');
    pages.push(token);
    if (token && failure === 'invalid') return new Response(null, { status: 400 });
    return Response.json({ threads: [{ id: 'a' }], nextPageToken: !token || failure === 'repeated' ? 'more' : undefined });
  });
  await assert.rejects(loadGmail(s, range), err => err.code === 'REPEATED_PAGE');
  failure = 'invalid';
  await assert.rejects(loadGmail(s, range), err => err.status === 400);
  failure = null;
  assert.equal((await loadGmail(s, range)).length, 1);
  assert.deepEqual(pages, [null,'more',null,'more',null,'more']);
});
