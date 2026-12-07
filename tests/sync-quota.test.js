import test from 'node:test';
import assert from 'node:assert/strict';
import { GMAIL_ACCOUNT, loadGmail, gmailHasMore, forgetGmail } from '../src/gmail.js';

function session() {
  return { email: GMAIL_ACCOUNT, token: 'test-placeholder', expiresAt: Date.now() + 60000 };
}

function thread(id, historyId, internalDate = 1000, subject = id) {
  return Response.json({
    id, historyId, messages: [{ internalDate, labelIds: ['INBOX'], snippet: 'Hello', payload: { headers: [
      { name: 'Subject', value: subject }, { name: 'From', value: 'Test User <sender@example.com>' }
    ] } }]
  });
}

test('one manual retry resumes unfinished detail reads even when the list has no versions', async t => {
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
  assert.equal(maxInFlight, 2);
});

test('refresh reuses unchanged thread versions, fetches mutations and evicts removed threads', async t => {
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
