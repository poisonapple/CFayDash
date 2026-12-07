// Google OAuth's JavaScript token flow returns its short-lived grant in the URL fragment.
// The selected dates travel with the one-time consent state in this tab.
import { validRange } from './dateWindow.js';
const PENDING_KEY = 'fayfolio.google.redirect.v1';
const TTL_MS = 15 * 60 * 1000;
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const RESPONSE_KEYS = [
  'state', 'access_token', 'token_type', 'expires_in', 'scope', 'error',
  'error_description', 'error_uri', 'code', 'id_token', 'refresh_token', 'response_type'
];

export function getGoogleRedirectUri() {
  const url = new URL(window.location.href);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('Open the dashboard over HTTPS or localhost to connect Gmail.');
  }
  return url.origin + url.pathname;
}

export function beginGoogleRedirect(clientId, range) {
  const id = String(clientId ?? '').trim();
  if (!/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new Error('Enter a valid Google OAuth web client ID before connecting Gmail.');
  }
  const uri = getGoogleRedirectUri();
  const bytes = window.crypto.getRandomValues(new Uint8Array(32));
  const state = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  try {
    const pending = { state, uri, createdAt: Date.now() };
    if (validRange(range)) pending.range = { startMs: range.startMs, endMs: range.endMs, days: range.days };
    window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    throw new Error('Allow session storage in this tab so the dashboard can verify Google sign-in.');
  }
  const target = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  target.search = new URLSearchParams({
    client_id: id, redirect_uri: uri, response_type: 'token', scope: SCOPE,
    include_granted_scopes: 'false', prompt: 'select_account', state
  });
  window.location.assign(target.href);
}

function hasResponse(params) {
  return RESPONSE_KEYS.some(key => params.has(key));
}

function invalidGrant() {
  return { error: 'Google returned an incomplete or unsupported sign-in response. Connect Gmail again.' };
}

function googleError(code) {
  if (code === 'access_denied') return 'Google sign-in was canceled or access was declined. You can connect again.';
  if (code === 'interaction_required' || code === 'login_required') return 'Google needs you to sign in again. Choose Connect Gmail to continue.';
  if (code === 'invalid_client' || code === 'redirect_uri_mismatch') return 'Check the web client ID and authorized redirect URI in Google Cloud, then connect again.';
  return 'Google could not complete sign-in. Connect Gmail again.';
}

export function takeGoogleRedirect() {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const hasFragment = hasResponse(fragment);
  const hasQuery = hasResponse(url.searchParams);
  if (!hasFragment && !hasQuery) return null;

  // Strip even rejected/unrecognized grants before returning control to the app.
  const clean = url.origin + url.pathname;
  try {
    window.history.replaceState(null, '', clean);
  } catch {
    window.location.replace(clean);
    return { error: 'Google sign-in could not finish in this tab. Open the dashboard and connect again.' };
  }
  if (hasFragment && hasQuery) return invalidGrant();
  const params = hasFragment ? fragment : url.searchParams;
  if (RESPONSE_KEYS.some(key => params.getAll(key).length > 1)) return invalidGrant();

  let pending;
  try {
    pending = JSON.parse(window.sessionStorage.getItem(PENDING_KEY));
  } catch {
    return { error: 'This tab could not verify Google sign-in. Allow session storage and connect again.' };
  }
  // Unsolicited or mismatched callbacks must not cancel another pending authorization.
  if (!pending || !/^[a-f0-9]{64}$/.test(pending.state) || pending.state !== params.get('state') || pending.uri !== clean) {
    return { error: 'This sign-in does not match the request from this tab. Connect Gmail again here.' };
  }
  try {
    window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    return { error: 'This tab could not finish verifying Google sign-in. Allow session storage and connect again.' };
  }
  const age = Date.now() - pending.createdAt;
  if (!Number.isFinite(pending.createdAt) || age < 0 || age >= TTL_MS) {
    return { error: 'This sign-in request has expired. Connect Gmail again.' };
  }
  if (params.has('error')) return { error: googleError(params.get('error')) };
  if (!hasFragment || ['code', 'id_token', 'refresh_token'].some(key => params.has(key))
    || (params.has('response_type') && params.get('response_type') !== 'token')) return invalidGrant();

  const token = params.get('access_token') || '';
  const scope = (params.get('scope') || '').trim();
  const expiry = params.get('expires_in') || '';
  const seconds = Number(expiry);
  if (params.get('token_type')?.toLowerCase() !== 'bearer' || !/^[A-Za-z0-9._~+\/-]+=*$/.test(token)
    || !/^\d+$/.test(expiry) || seconds <= 0 || !Number.isSafeInteger(seconds * 1000 + Date.now())) return invalidGrant();
  if (scope !== SCOPE) return { error: 'Google must grant the requested Gmail read-only permission. Connect Gmail again.' };
  const result = { grant: { access_token: token, expires_in: seconds, token_type: 'Bearer', scope } };
  if (validRange(pending.range)) {
    const { startMs, endMs, days } = pending.range;
    result.range = { startMs, endMs, days: [7, 30, 90].includes(days) ? days : null };
  }
  return result;
}
