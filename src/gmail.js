import { validRange } from './dateWindow.js';

export const GMAIL_ACCOUNT = 'ccrystalfay@gmail.com';
const READ_ONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const GIS_SCRIPT = 'https://accounts.google.com/gsi/client';
const PAGE_SIZE = 500;
const verifiedSessions = new WeakSet();
let gisLoader;

export function prepareGmail() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoader) return gisLoader;

  gisLoader = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error('Google sign-in could not load. Check your connection and allow accounts.google.com, then try again.'));
    };
    const timer = setTimeout(fail, 15000);
    script.src = GIS_SCRIPT;
    script.async = true;
    script.referrerPolicy = 'strict-origin-when-cross-origin';
    script.onload = () => {
      if (!globalThis.google?.accounts?.oauth2) return fail();
      clearTimeout(timer);
      resolve();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch(error => {
    gisLoader = undefined;
    throw error;
  });
  return gisLoader;
}

function authError(message) {
  return Object.assign(new Error(message), { code: 'AUTH_REQUIRED' });
}

// Google can return legacy Gmail reasons and structured google.rpc details together.
// Only known reason names are displayed. Messages and metadata may contain private identifiers.
const quotaReasons = new Set([
  'dailyLimitExceeded', 'dailyLimitExceededUnreg', 'userRateLimitExceeded', 'rateLimitExceeded',
  'quotaExceeded', 'RATE_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED', 'RESOURCE_EXHAUSTED'
]);

function quotaError(response, googleError, path) {
  const details = Array.isArray(googleError.details) ? googleError.details : [];
  const info = details.find(d => d?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo');
  const limit = info?.metadata || {};
  const failure = details.find(d => d?.['@type'] === 'type.googleapis.com/google.rpc.QuotaFailure');
  const violations = Array.isArray(failure?.violations) ? failure.violations : [];
  const errors = Array.isArray(googleError.errors) ? googleError.errors : [];
  const reasons = [info?.reason, ...errors.map(e => e?.reason), googleError.status].filter(reason => quotaReasons.has(reason));
  if (response.status !== 429 && !reasons.length && !failure) return null;

  const operation = path === 'profile' ? 'verifying your Gmail account'
    : path.includes('/') ? 'reading a conversation' : 'listing inbox activity';
  const reason = reasons[0] || (failure ? 'QuotaFailure' : 'HTTP 429');
  // Keep limit ID, value and scope together when Google reports several violations.
  // Only standard quota names are safe to display. A quotaId may otherwise contain a project ID.
  const isZero = value => value === 0 || value === '0';
  const violation = violations.find(v => isZero(v?.quotaValue)) || violations.find(v => v?.quotaId || v?.quotaValue != null);
  const useViolation = violation && !isZero(limit.quota_limit_value) &&
    (isZero(violation.quotaValue) || !(limit.quota_limit || limit.quota_unit || limit.quota_limit_value != null));
  const id = useViolation ? violation.quotaId : limit.quota_limit;
  const value = useViolation ? violation.quotaValue : limit.quota_limit_value;
  const unit = useViolation ? '' : limit.quota_unit || '';
  const standardId = /^(?:default|(?:gmail(?:api)?)?(?:read|write)?(?:requests|queries|quotaunits|quota))per(?:second|100seconds|minute|hour|day)(?:per(?:project|user)){0,2}$/i;
  const limitId = typeof id === 'string' && standardId.test(id) ? id : null;
  const period = [limitId, unit].join(' ');
  const windows = [
    ['100 seconds', /Per100Seconds|\/100s(?:\/|$)/i],
    ['second', /PerSecond|\/s(?:\/|$)/i], ['minute', /PerMinute|\/min(?:\/|$)/i],
    ['hour', /PerHour|\/h(?:\/|$)/i], ['day', /PerDay|\/d(?:ay)?(?:\/|$)/i]
  ];
  const window = windows.find(([, pattern]) => pattern.test(period))?.[0]
    || (reasons.some(r => r.startsWith('dailyLimit')) ? 'day' : null);
  const perUser = reasons.includes('userRateLimitExceeded') || /peruser|\{user\}/i.test(period);
  const perProject = /perproject|\{project\}/i.test(period);
  const scope = perUser ? 'account' : perProject ? 'project' : 'unknown';
  const numericValue = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN;
  const limitValue = Number.isSafeInteger(numericValue) && numericValue >= 0 ? numericValue : null;
  let kind, explanation, action;
  if (limitValue === 0) {
    kind = 'project';
    explanation = 'The Google Cloud project has a Gmail quota limit of zero';
    action = 'Ask the project owner to review its Gmail API quotas.';
  } else if (window === 'day') {
    kind = 'daily';
    explanation = 'The daily Gmail request limit was reached';
    action = 'Try again after the daily quota resets, or ask the project owner to review its Gmail API quotas.';
  } else if (response.status === 429 || reasons.some(r => /rate.?limit/i.test(r)) || window) {
    kind = 'rate';
    explanation = perUser ? 'The Gmail request rate limit for this account was reached'
      : perProject ? 'The Google Cloud project’s Gmail request rate limit was reached' : 'The Gmail request rate limit was reached';
  } else {
    kind = 'other';
    explanation = 'A Gmail quota limit was reached';
    action = 'Check the Gmail API quotas in Google Cloud for the affected limit and its reset period.';
  }

  const now = Date.now();
  const header = response.headers.get('Retry-After')?.trim() || '';
  // HTTP permits a whole number of seconds or an HTTP date. Reject malformed dates/overflow.
  const headerTime = /^\d+$/.test(header) ? now + Number(header) * 1000
    : /GMT$/i.test(header) ? Date.parse(header) : NaN;
  const retryInfo = details.find(d => d?.['@type'] === 'type.googleapis.com/google.rpc.RetryInfo');
  const delay = /^(\d+(?:\.\d{1,9})?)s$/.exec(retryInfo?.retryDelay || '');
  const rpcTime = delay ? now + Math.ceil(Number(delay[1]) * 1000) : NaN;
  const hints = [headerTime, rpcTime].filter(t => t >= now && Number.isFinite(new Date(t).getTime()));
  const retrySource = kind === 'project' ? null : hints.length ? 'google' : kind === 'rate' ? 'local' : null;
  const retryAt = retrySource === 'google' ? Math.max(...hints) : retrySource === 'local' ? now + 60000 : null;
  if (retrySource === 'google') action = 'Google asks you to wait until ' + new Date(retryAt).toLocaleString() + ' before trying again.';
  if (retrySource === 'local') action = 'Google supplied no future retry time. Wait at least one minute before trying again.';

  let description = '';
  if (limitValue > 0) description += ' Google reports a limit of ' + limitValue.toLocaleString() + (window ? ' per ' + window : '') + '.';
  else if (window && kind === 'rate') description += ' Google measures this limit per ' + window + '.';
  if (limitId) description += ' Google Cloud limit: ' + limitId + '.';
  const message = explanation + ' while ' + operation + ' (' + reason + ').' + description + ' ' + action;
  return Object.assign(new Error(message), {
    code: 'GMAIL_QUOTA', kind, retryAt, retrySource, status: response.status, reason, operation,
    diagnostics: { limitId, scope, window, limitValue }
  });
}

function signInCancelled() {
  return new DOMException('Google sign-in was cancelled.', 'AbortError');
}

async function gmailGet(token, path, params = {}, signal) {
  if (signal?.aborted) throw signInCancelled();
  const url = new URL(path, GMAIL_API);
  url.search = new URLSearchParams(params);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 20000);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    let response;
    try {
      response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + token },
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal
      });
    } catch {
      if (signal?.aborted) throw signInCancelled();
      throw new Error('Gmail could not be reached. Check your connection and try again.');
    }
    if (response.status === 401) throw Object.assign(authError('Your Gmail session has expired. Connect again to refresh the dashboard.'), { status: 401 });
    if (response.status === 403 || response.status === 429) {
      const body = await response.json().catch(() => null);
      const quota = quotaError(response, body?.error || {}, path);
      if (quota) throw quota;
      throw authError('Google denied Gmail access. Check the app permissions and sign in again.');
    }
    if (!response.ok) {
      throw Object.assign(new Error('Gmail returned error ' + response.status + '. Try refreshing the dashboard.'), { status: response.status });
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function connectGmail(clientId, { signal } = {}) {
  if (signal?.aborted) throw signInCancelled();
  clientId = String(clientId ?? '').trim();
  if (!/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new Error('Enter a Google OAuth web client ID ending in .apps.googleusercontent.com.');
  }
  if (!globalThis.google?.accounts?.oauth2) {
    // A popup must be opened during the initiating click. Preload and allow another click.
    void prepareGmail().catch(() => {});
    throw new Error('Google sign-in is loading. Select Continue with Google again in a moment.');
  }
  let timer, onAbort;
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      onAbort = () => reject(signInCancelled());
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => reject(new Error('Google sign-in timed out. Close the old sign-in window and try again.')), 120000);
      const client = globalThis.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: READ_ONLY_SCOPE,
        include_granted_scopes: false,
        callback: resolve,
        error_callback: error => reject(new Error(error?.type === 'popup_failed_to_open'
          ? 'Google sign-in was blocked. Allow pop-ups for this dashboard and try again.'
          : 'Google sign-in was interrupted. Connect again when you are ready.'))
      });
      client.requestAccessToken({ prompt: 'select_account' });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  return verifyGmailGrant(result, { signal });
}

// Both Google flows must verify the mailbox before exposing a session or reading any thread.
export async function verifyGmailGrant(result, { signal } = {}) {
  if (signal?.aborted) throw signInCancelled();
  const ttl = result?.expires_in;
  const lifetime = typeof ttl === 'number' || (typeof ttl === 'string' && /^\d+(?:\.\d+)?$/.test(ttl)) ? Number(ttl) : NaN;
  if (result?.error || typeof result?.access_token !== 'string' || !result.access_token.trim()) {
    throw authError('Google did not grant access. Choose the requested Gmail account and allow read access to continue.');
  }
  if (!Number.isFinite(lifetime) || lifetime <= 0) {
    throw authError('Google returned an expired or invalid session. Please sign in again.');
  }
  const session = {
    token: result.access_token,
    email: GMAIL_ACCOUNT,
    expiresAt: Date.now() + Math.min(lifetime, 3600) * 1000
  };
  try {
    const profile = await gmailGet(session.token, 'profile', { fields: 'emailAddress' }, signal);
    if (signal?.aborted) throw signInCancelled();
    if (profile.emailAddress?.toLowerCase() !== GMAIL_ACCOUNT) {
      await revokeGmail(session);
      throw authError('Choose ' + GMAIL_ACCOUNT + ' in Google sign-in. This dashboard is limited to that mailbox.');
    }
    requireGmailSession(session);
    verifiedSessions.add(session);
    return session;
  } catch (error) {
    forgetGmail(session);
    if (signal?.aborted) throw signInCancelled();
    throw error;
  }
}

// Signing out on this device should leave other signed-in devices connected.
export function forgetGmail(session) {
  if (!session) return;
  discardSyncSession(session);
  verifiedSessions.delete(session);
  session.token = '';
  session.expiresAt = 0;
}

// Revoke temporary credentials when a sign-in attempt is abandoned or rejected.
export async function revokeGmail(session) {
  if (!session?.token) return;
  const token = session.token;
  forgetGmail(session);
  if (!globalThis.google?.accounts?.oauth2) return;
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 3500);
    const finish = () => { clearTimeout(timer); resolve(); };
    try { globalThis.google.accounts.oauth2.revoke(token, finish); }
    catch { finish(); }
  });
}

function plainSnippet(text) {
  // Decode character references as text. No email HTML is parsed or inserted.
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return (text || '').replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (original, value) => {
    if (value[0] !== '#') return entities[value.toLowerCase()];
    const numeric = value[1].toLowerCase() === 'x' ? parseInt(value.slice(2), 16) : Number(value.slice(1));
    return numeric > 0 && numeric <= 0x10ffff ? String.fromCodePoint(numeric) : original;
  }).replace(/\s+/g, ' ').trim();
}

function header(message, name) {
  return message.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value || '';
}

function address(value) {
  const match = value.match(/(?:"([^"]+)"|([^,<]*?))\s*<([^<>]+@[^<>]+)>/);
  const bare = value.match(/[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+/);
  const email = (match?.[3] || bare?.[0] || '').trim().toLowerCase();
  const name = (match?.[1] || match?.[2] || '').trim();
  return { email, name: name || email.split('@')[0] || 'Unknown contact' };
}

const categories = [
  ['Partnership', /\b(partnerships?|partner with|collaborat(?:e|ing|ion)|sponsor(?:ed|ship)?|brand deal|co-host)\b/i],
  ['Introduction', /\b(introduc(?:e|ing|tion)|intro(?:ductions?)?|connect you)\b/i],
  ['Event', /\b(event|invitation|invite|inviting|speaker|speaking|keynote|workshop|panel|conference|webinar)\b/i],
  ['Project', /\b(project|commission|brief|proposal|proposal request|grant|funding|pitch|job opening|freelance|contract|opportunity|opportunities|investment|investor|residency|application)\b/i]
];

// Extract one request from the visible excerpt without guessing its answer or deadline.
function requestIn(excerpt) {
  const original = excerpt.split(/\s+(?:On .{1,180} wrote:|-----Original Message-----)/i)[0];
  return original.split(/(?<=[.!?])\s+/).find(sentence =>
    sentence.endsWith('?') || /\b(please (?:confirm|reply|respond|send)|let me know|are you available|could you|would you|can you)\b/i.test(sentence)
  );
}

function threadDigest(count, senderName, latestIsOwn, excerpt, previousRequest, needsReply) {
  const parts = [count === 1 ? 'One message.' : count + ' messages.'];
  if (latestIsOwn && previousRequest && !excerpt.includes(previousRequest)) {
    parts.push(senderName + ' wrote earlier, “' + previousRequest + '”');
  }
  const author = latestIsOwn ? 'You' : senderName;
  parts.push(excerpt ? author + ' wrote last, “' + excerpt + '”' : author + ' wrote last.');
  if (needsReply) parts.push('This message may need your reply.');
  return parts.join(' ');
}

function eligibleMessages(thread) {
  return (thread.messages || []).filter(msg => msg.internalDate != null && Number.isFinite(Number(msg.internalDate))
    && !msg.labelIds?.some(label => ['SPAM','TRASH','DRAFT'].includes(label)))
    .sort((a, b) => Number(a.internalDate) - Number(b.internalDate));
}

function summarizeThread(thread, messages) {
  if (!messages.length) return null;
  const latest = messages.at(-1);
  const isOwn = msg => msg.labelIds?.includes('SENT') || address(header(msg, 'from')).email === GMAIL_ACCOUNT;
  const latestIsOwn = isOwn(latest);
  const external = messages.filter(msg => !isOwn(msg)).at(-1);
  const sender = external ? address(header(external, 'from')) : address(header(latest, 'to'));
  const domain = sender.email.split('@')[1] || '';
  const org = ['gmail.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'yahoo.com', 'aol.com', 'proton.me'].includes(domain) ? '' : domain;
  const title = header(latest, 'subject').trim() || '(No subject)';
  const excerpt = plainSnippet(latest.snippet);
  const incomingExcerpt = plainSnippet(external?.snippet);
  const signals = title + ' ' + incomingExcerpt + ' ' + excerpt;
  const category = categories.find(([, pattern]) => pattern.test(signals))?.[0] || 'Other';
  const automated = /\b(no-?reply|do-?not-?reply)@/i.test(sender.email)
    || external?.labelIds?.some(label => ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL'].includes(label))
    || Boolean(external && header(external, 'list-unsubscribe'));
  const opportunity = category !== 'Other' && !automated;
  const closed = /\b(no longer available|position (?:has been |is )?filled|applications? (?:are )?closed|won't be moving forward|not moving forward|opportunity has closed)\b/i.test(title + ' ' + excerpt);
  const explicitFollowup = /\b(follow(?:ing)?[ -]?up|checking in|circling back|reminder|touching base)\b/i.test(title + ' ' + excerpt);
  const request = requestIn(incomingExcerpt);
  const replyDeclined = /\b(no (?:reply|response) (?:needed|required)|(?:do not|don't) reply)\b/i.test(incomingExcerpt);
  const needsReply = Boolean(external && !latestIsOwn && !automated && !closed && !replyDeclined && (explicitFollowup || request));
  const stage = closed ? 'Closed' : explicitFollowup || needsReply ? 'Follow up' : messages.some(isOwn) ? 'In progress' : 'New';
  const time = Number(latest.internalDate);
  if (!Number.isFinite(time)) return null;
  return {
    id: thread.id, title,
    summary: threadDigest(messages.length, sender.name, latestIsOwn, excerpt, automated ? null : request, needsReply),
    contact: sender.name, email: sender.email, org, category, stage,
    unread: messages.some(msg => msg.labelIds?.includes('UNREAD')),
    timestamp: time,
    url: 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(GMAIL_ACCOUNT) + '#all/' + encodeURIComponent(thread.id),
    opportunity: Boolean(opportunity), needsReply
  };
}

function requireGmailSession(session) {
  if (session?.email !== GMAIL_ACCOUNT || !session.token || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) {
    throw authError('Connect ' + GMAIL_ACCOUNT + ' to load recent activity.');
  }
}

const syncSessions = new WeakMap();
const checkpoints = new WeakMap();
const DETAIL_INTERVAL_MS = 2000;

function discardSyncSession(session) {
  const state = syncSessions.get(session);
  syncSessions.delete(session);
  state?.active?.controller.abort();
}

// Keep only in-tab date-range work when OAuth expires. A verified replacement grant is mandatory.
export function suspendGmail(session, range) {
  const state = syncSessions.get(session);
  const key = range.startMs + ':' + range.endMs;
  const record = state?.ranges.get(key);
  const handle = verifiedSessions.has(session) && state?.token === session?.token && record?.pending ? {} : null;
  if (handle) checkpoints.set(handle, { ranges: new Map([[key, record]]), budget: state.budget, wholeThreads: new Map() });
  forgetGmail(session);
  return handle;
}

export function restoreGmailCheckpoint(handle, session) {
  const snapshot = checkpoints.get(handle);
  if (!snapshot || !verifiedSessions.has(session) || syncSessions.has(session)) return false;
  requireGmailSession(session);
  checkpoints.delete(handle);
  syncSessions.set(session, { ...snapshot, token: session.token, active: null });
  return true;
}

function requireJob(session, state, job) {
  requireGmailSession(session);
  if (syncSessions.get(session) !== state || state.token !== session.token) {
    throw authError('Your Gmail session changed. Connect Gmail again.');
  }
  job.controller.signal.throwIfAborted();
}

function sortedEntries(snapshot) {
  return Array.from(snapshot.results.values(), row => row.entry).filter(Boolean).sort((a, b) => b.timestamp - a.timestamp);
}

function newSnapshot() {
  return { threads: new Map(), results: new Map(), pageToken: '', receivedPages: new Set(), listed: false };
}

async function listSnapshot(session, state, job, snapshot, range) {
  const after = Math.floor(range.startMs / 1000) - 1;
  const before = Math.ceil(range.endMs / 1000);
  while (!snapshot.listed) {
    requireJob(session, state, job);
    // Gmail's search works in seconds; widen the exclusive start, then apply exact ms bounds per message.
    const page = await gmailGet(state.token, 'threads', {
      q: 'after:' + after + ' before:' + before + ' -is:chat',
      maxResults: String(PAGE_SIZE), fields: 'threads(id,historyId),nextPageToken',
      ...(snapshot.pageToken ? { pageToken: snapshot.pageToken } : {})
    }, job.controller.signal);
    requireJob(session, state, job);
    if (page.nextPageToken && snapshot.receivedPages.has(page.nextPageToken)) {
      throw Object.assign(new Error('Gmail repeated a page of results. Retry this date range to start a new listing.'), { code: 'REPEATED_PAGE' });
    }
    for (const { id, historyId } of page.threads || []) {
      if (id) snapshot.threads.set(id, historyId);
    }
    snapshot.pageToken = page.nextPageToken;
    snapshot.listed = !page.nextPageToken;
    if (page.nextPageToken) snapshot.receivedPages.add(page.nextPageToken);
  }
}

async function takeDetailSlot(session, state, job) {
  requireJob(session, state, job);
  const { budget } = state;
  const delay = Math.max(0, Math.ceil(budget.nextAt - performance.now()));
  if (delay > 0) {
    if (Date.now() + delay >= session.expiresAt) {
      throw Object.assign(authError('Your Gmail session is expiring. Connect again to continue.'), { sessionExpiring: true });
    }
    const signal = job.controller.signal;
    await new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, delay);
      signal.addEventListener('abort', done, { once: true });
    });
    requireJob(session, state, job);
  }
  if (budget.allowance > 0) budget.allowance--;
  if (budget.allowance === 0) budget.nextAt = performance.now() + DETAIL_INTERVAL_MS;
}

async function readThread(session, state, job, id, version, range, previous) {
  if (version && previous?.historyId === version) return previous;
  const whole = state.wholeThreads.get(id);
  if (version && whole?.historyId === version && range.startMs <= whole.first && whole.last < range.endMs) return whole;
  await takeDetailSlot(session, state, job);
  requireJob(session, state, job);
  try {
    const thread = await gmailGet(state.token, 'threads/' + encodeURIComponent(id), {
      format: 'full', fields: 'id,historyId,messages(internalDate,labelIds,snippet,payload/headers)'
    }, job.controller.signal);
    requireJob(session, state, job);
    const eligible = eligibleMessages(thread);
    const selected = eligible.filter(msg => Number(msg.internalDate) >= range.startMs && Number(msg.internalDate) < range.endMs);
    const row = { historyId: thread.historyId || version, entry: summarizeThread(thread, selected) };
    // Only complete, versioned conversations can be reused across different date ranges.
    if (row.historyId && eligible.length && selected.length === eligible.length) {
      row.first = Number(eligible[0].internalDate);
      row.last = Number(eligible.at(-1).internalDate);
      state.wholeThreads.set(id, row);
    } else if (whole?.historyId !== row.historyId) {
      state.wholeThreads.delete(id);
    }
    return row;
  } catch (error) {
    if (error.status === 404) {
      requireJob(session, state, job);
      state.wholeThreads.delete(id);
      return { entry: null };
    }
    throw error;
  }
}

async function syncRange(session, state, job, record, range, refresh) {
  requireJob(session, state, job);
  if (record.complete && !record.pending && !refresh) return sortedEntries(record.complete);
  const snapshot = record.pending ??= newSnapshot();
  const mode = record.complete ? 'refresh' : 'initial';
  let lastUpdate = -Infinity;
  function publish(phase, force = false) {
    requireJob(session, state, job);
    if (!job.listeners.size) return;
    // Cache hits can complete thousands of reads in one turn. Publish those changes in batches.
    const time = performance.now();
    if (!force && snapshot.results.size > 2 && time - lastUpdate < 150) return;
    lastUpdate = time;
    job.progress = {
      entries: mode === 'refresh' ? null : sortedEntries(snapshot),
      processed: snapshot.results.size, total: snapshot.listed ? snapshot.threads.size : null, phase, mode
    };
    for (const callback of job.listeners) {
      requireJob(session, state, job);
      callback(job.progress);
    }
  }
  if (!snapshot.listed) {
    publish('listing', true);
    try { await listSnapshot(session, state, job, snapshot, range); }
    catch (error) {
      requireJob(session, state, job);
      if (error.status === 400 || error.code === 'REPEATED_PAGE') record.pending = null;
      throw error;
    }
  }
  publish('reading', true);
  for (const [id, version] of snapshot.threads) {
    if (snapshot.results.has(id)) continue;
    const row = await readThread(session, state, job, id, version, range, record.complete?.results.get(id));
    requireJob(session, state, job);
    snapshot.results.set(id, row);
    publish('reading', snapshot.results.size === snapshot.threads.size);
  }
  requireJob(session, state, job);
  if (record.complete) {
    for (const id of record.complete.threads.keys()) {
      if (!snapshot.threads.has(id)) state.wholeThreads.delete(id);
    }
  }
  record.pending = null;
  record.complete = snapshot;
  return sortedEntries(snapshot);
}

// Fully list the interval before reading each unique thread. Only an exhausted page cursor is complete.
export async function loadGmail(session, range, { onProgress, signal, refresh = false } = {}) {
  requireGmailSession(session);
  signal?.throwIfAborted();
  if (!validRange(range)) throw new RangeError('Choose a valid start and end date for Gmail activity.');
  range = { startMs: range.startMs, endMs: range.endMs };
  const key = range.startMs + ':' + range.endMs;
  let state = syncSessions.get(session);
  if (!state || state.token !== session.token) {
    discardSyncSession(session);
    state = { token: session.token, ranges: new Map(), wholeThreads: new Map(), budget: { allowance: 2, nextAt: 0 }, active: null };
    syncSessions.set(session, state);
  }
  let job = state.active;
  if (job && (job.key !== key || job.controller.signal.aborted)) {
    job.controller.abort();
    job = null;
  }
  if (!job) {
    job = { key, controller: new AbortController(), listeners: new Set(), progress: null };
    state.active = job;
    if (!state.ranges.has(key)) state.ranges.set(key, { pending: null, complete: null });
    job.promise = Promise.resolve().then(() => syncRange(session, state, job, state.ranges.get(key), range, refresh))
      .catch(error => {
        requireJob(session, state, job);
        throw error;
      }).finally(() => {
        if (state.active === job) state.active = null;
      });
  }
  const abort = () => job.controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (onProgress) {
      job.listeners.add(onProgress);
      if (job.progress) onProgress(job.progress);
    }
    return await job.promise;
  } finally {
    job.listeners.delete(onProgress);
    signal?.removeEventListener('abort', abort);
  }
}
