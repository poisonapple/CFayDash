import test from 'node:test';
import { fastSyncClock } from '../test-support/sync-clock.js';
import assert from 'node:assert/strict';
import { GMAIL_ACCOUNT, connectGmail, forgetGmail, loadGmail } from '../src/gmail.js';

const range = { startMs: 0, endMs: 100000 };

const clientId = '123456-demo.apps.googleusercontent.com';
const session = () => ({ email: GMAIL_ACCOUNT, token: 'test-placeholder', expiresAt: Date.now() + 60000 });

function mockConsent(t) {
  const revoke = t.mock.fn((_token, done) => done());
  const google = { accounts: { oauth2: {
    initTokenClient: options => ({
      requestAccessToken: () => options.callback({ access_token: 'test-placeholder', expires_in: 3600 })
    }),
    revoke
  } } };
  Object.defineProperty(globalThis, 'google', { configurable: true, value: google });
  t.after(() => delete globalThis.google);
  return revoke;
}

test('wrong-account consent revokes the token before any mail is fetched', async t => {
  const revoke = mockConsent(t);
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.pathname, '/gmail/v1/users/me/profile');
    return Response.json({ emailAddress: 'someone-else@example.com' });
  });
  await assert.rejects(connectGmail(clientId), err => err.code === 'AUTH_REQUIRED' && err.message.includes(GMAIL_ACCOUNT));
  assert.equal(revoke.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 1);
});

test('verified sign-in creates an expiring session and local sign-out preserves the Google grant', async t => {
  const revoke = mockConsent(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ emailAddress: GMAIL_ACCOUNT }));
  const connected = await connectGmail(clientId);
  assert.equal(connected.email, GMAIL_ACCOUNT);
  assert.ok(connected.expiresAt > Date.now());
  forgetGmail(connected);
  assert.equal(connected.token, '');
  assert.equal(revoke.mock.callCount(), 0);
  await assert.rejects(loadGmail(connected, range), /Connect/);
});

function message(from, date, snippet, subject, labelIds) {
  return { internalDate: date, labelIds, snippet, payload: { headers: [
    { name: 'From', value: from }, { name: 'Subject', value: subject }
  ] } };
}

test('Gmail sync reads recent threads with bounded fields, tracks replies, and skips vanished threads', async t => {
  fastSyncClock(t);
  const from = '"Jamal, Alex" <alex@outpost.example>';
  const thread1 = {
    id: 't1', messages: [
      message(from, '1000', 'I reviewed the proposal. Can we discuss the brief?', 'Design project', ['INBOX']),
      message(GMAIL_ACCOUNT, '1200', 'I sent the brief &amp; schedule.', 'Re: Design project', ['SENT']),
      message(GMAIL_ACCOUNT, '2000', 'Unsent update.', 'Re: Design project', ['DRAFT'])
    ]
  };
  const thread2 = {
    id: 't2', messages: [message(from, '1500', 'Could you join our panel?', 'Speaker invitation', ['INBOX', 'UNREAD'])]
  };
  const mailing = {
    id: 'bulk', messages: [message('news@updates.example', '900', 'See this week’s opportunities!', 'Jobs digest', ['CATEGORY_PROMOTIONS'])]
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer test-placeholder');
    assert.equal(init.cache, 'no-store');
    const path = url.pathname.split('/').at(-1);
    if (path === 'threads') {
      assert.equal(url.searchParams.get('q'), 'after:-1 before:100 -is:chat');
      if (url.searchParams.get('pageToken')) return Response.json({ threads: [{ id: 'bulk' }, { id: 'gone' }] });
      assert.equal(url.searchParams.get('maxResults'), '500');
      return Response.json({ threads: [{ id: 't1' }, { id: 't2' }], nextPageToken: 'next' });
    }
    assert.equal(url.searchParams.get('fields').includes('body'), false);
    if (path === 'gone') return new Response(null, { status: 404 });
    return Response.json({ t1: thread1, t2: thread2, bulk: mailing }[path]);
  });
  const results = await loadGmail(session(), range);
  assert.deepEqual(results.map(x => x.id), ['t2','t1','bulk']);
  const [event, project, bulk] = results;
  assert.equal(event.category, 'Event');
  assert.equal(event.stage, 'Follow up');
  assert.equal(event.opportunity && event.unread && event.needsReply, true);
  assert.equal(project.stage, 'In progress');
  assert.equal(project.needsReply, false);
  assert.equal(project.contact, 'Jamal, Alex');
  assert.equal(event.summary, 'One message. Jamal, Alex wrote last, “Could you join our panel?” This message may need your reply.');
  assert.equal(project.summary, '2 messages. Jamal, Alex wrote earlier, “Can we discuss the brief?” You wrote last, “I sent the brief & schedule.”');
  assert.equal(project.timestamp, 1200);
  assert.equal(project.url, 'https://mail.google.com/mail/u/?authuser=ccrystalfay%40gmail.com#all/t1');
  assert.equal(bulk.opportunity, false);
});

test('Gmail 401 and expired sessions require reconnection', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  await assert.rejects(loadGmail({ ...session(), expiresAt: 1 }, range), err => err.code === 'AUTH_REQUIRED');
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(loadGmail(session(), range), err => err.code === 'AUTH_REQUIRED' && err.status === 401);
});


test('a transient profile failure denies the sign-in without withdrawing existing grants', async t => {
  const revoke = mockConsent(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(connectGmail(clientId), /503/);
  assert.equal(revoke.mock.callCount(), 0);
});

test('permission denial requires sign-in but quota exhaustion allows retry', async t => {
  let reason = 'insufficientPermissions';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { errors: [{ reason }] } }, { status: 403 }));
  await assert.rejects(loadGmail(session(), range), err => err.code === 'AUTH_REQUIRED');
  reason = 'userRateLimitExceeded';
  await assert.rejects(loadGmail(session(), range), err => err.code === 'GMAIL_QUOTA' && /limit/.test(err.message));
});

test('do not return threads when access expires during sync', async t => {
  const s = session();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/threads')) return Response.json({ threads: [{ id: 'mid-read' }] });
    s.expiresAt = Date.now() - 1;
    return Response.json({ id: 'mid-read', messages: [message('a@example.com', '1000', 'Private conversation.', 'A subject', ['INBOX'])] });
  });
  await assert.rejects(loadGmail(s, range), err => err.code === 'AUTH_REQUIRED');
});
