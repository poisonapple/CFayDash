export const GMAIL_ACCOUNT = 'ccrystalfay@gmail.com';
const READ_ONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const GIS_SCRIPT = 'https://accounts.google.com/gsi/client';
const THREAD_LIMIT = 100;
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

async function gmailGet(token, path, params = {}) {
  const url = new URL(path, GMAIL_API);
  url.search = new URLSearchParams(params);
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new Error('Gmail could not be reached. Check your connection and try again.');
  }
  if (response.status === 401) throw authError('Your Gmail session has expired. Connect again to refresh the dashboard.');
  if (response.status === 403) {
    const detail = await response.json().catch(() => ({}));
    const quota = detail.error?.errors?.some(item => ['rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded', 'quotaExceeded'].includes(item.reason));
    if (quota) throw new Error('The Gmail request limit has been reached. Try again later.');
    throw authError('Google denied Gmail access. Check the app permissions and sign in again.');
  }
  if (response.status === 429) throw new Error('Gmail is receiving too many requests. Wait a minute and try again.');
  if (!response.ok) {
    throw Object.assign(new Error('Gmail returned error ' + response.status + '. Try refreshing the dashboard.'), { status: response.status });
  }
  return response.json();
}

export async function connectGmail(clientId) {
  clientId = String(clientId ?? '').trim();
  if (!/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new Error('Enter a Google OAuth web client ID ending in .apps.googleusercontent.com.');
  }
  if (!globalThis.google?.accounts?.oauth2) await prepareGmail();
  const oauth = globalThis.google.accounts.oauth2;
  const result = await new Promise((resolve, reject) => {
    const client = oauth.initTokenClient({
      client_id: clientId,
      scope: READ_ONLY_SCOPE,
      include_granted_scopes: false,
      hint: GMAIL_ACCOUNT,
      callback: response => {
        if (response.error || !response.access_token) {
          reject(new Error('Google did not grant access. Use the requested Gmail account and allow read access to continue.'));
        } else {
          resolve(response);
        }
      },
      error_callback: error => reject(new Error(error.type === 'popup_failed_to_open'
        ? 'Google sign-in was blocked. Allow pop-ups for this dashboard and try again.'
        : 'Google sign-in was interrupted. Connect again when you are ready.'))
    });
    client.requestAccessToken({ prompt: 'select_account' });
  });
  const session = {
    token: result.access_token,
    email: GMAIL_ACCOUNT,
    expiresAt: Date.now() + Number(result.expires_in) * 1000
  };
  try {
    requireGmailSession(session);
    const profile = await gmailGet(session.token, 'profile', { fields: 'emailAddress' });
    if (profile.emailAddress?.toLowerCase() !== GMAIL_ACCOUNT) {
      await revokeGmail(session);
      throw authError('Choose ' + GMAIL_ACCOUNT + ' in Google sign-in. This dashboard is limited to that mailbox.');
    }
    requireGmailSession(session);
    return session;
  } catch (error) {
    forgetGmail(session);
    throw error;
  }
}

// Signing out on this device should leave other signed-in devices connected.
export function forgetGmail(session) {
  if (!session) return;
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

function summarizeThread(thread) {
  const messages = (thread.messages || []).filter(msg =>
    !msg.labelIds?.some(label => ['SPAM','TRASH','DRAFT'].includes(label))
  ).sort((a, b) => Number(a.internalDate) - Number(b.internalDate));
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

// Scan up to the first 100 threads active in the last 90 days. Retrieve only
// excerpts, headers, labels and dates; Gmail bodies and attachments stay in Gmail.
export async function loadGmail(session) {
  requireGmailSession(session);
  const threads = [];
  let pageToken;
  do {
    requireGmailSession(session);
    const result = await gmailGet(session.token, 'threads', {
      q: 'newer_than:90d -is:chat',
      maxResults: String(THREAD_LIMIT - threads.length),
      fields: 'threads(id),nextPageToken',
      ...(pageToken ? { pageToken } : {})
    });
    threads.push(...(result.threads || []));
    pageToken = result.nextPageToken;
  } while (pageToken && threads.length < THREAD_LIMIT);
  const entries = [];
  for (let i = 0; i < threads.length; i += 5) {
    requireGmailSession(session);
    const batch = await Promise.all(threads.slice(i, i + 5).map(async ({id}) => {
      try {
        const thread = await gmailGet(session.token, 'threads/' + encodeURIComponent(id), {
          format: 'full',
          fields: 'id,messages(internalDate,labelIds,snippet,payload/headers)'
        });
        return summarizeThread(thread);
      } catch (error) {
        // If a thread disappeared between listing and reading, continue the sync.
        if (error.status === 404) return null;
        throw error;
      }
    }));
    entries.push(...batch.filter(Boolean));
  }
  requireGmailSession(session);
  return entries.sort((a, b) => b.timestamp - a.timestamp);
}
