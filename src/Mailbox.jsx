import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mail, X } from 'lucide-react';
import { connectGmail, forgetGmail, GMAIL_ACCOUNT, loadGmail, prepareGmail, restoreGmailCheckpoint, suspendGmail, verifyGmailGrant } from './gmail.js';
import { beginGoogleRedirect, getGoogleRedirectUri } from './googleRedirect.js';
import { GOOGLE_CLIENT_ID } from './config.js';
import { presetWindow, validRange } from './dateWindow.js';
import WindowPicker from './WindowPicker.jsx';

const lockedState = {
  entries: [], live: false, locked: true, session: null, busy: false, error: '',
  quota: null, complete: false, paused: false, progress: null, resumeAt: null
};
const expiredMessage = 'Your Gmail session has expired. Sign in again to continue.';
const quotaInfo = error => error.code === 'GMAIL_QUOTA' ? {
  kind: error.kind, retryAt: error.retryAt, retrySource: error.retrySource,
  diagnostics: error.diagnostics, reason: error.reason, message: error.message
} : null;

function canRetrySoon(quota, session) {
  return quota?.kind === 'rate' && Number.isFinite(quota.retryAt) &&
    quota.retryAt - Date.now() <= 120000 && quota.retryAt < session.expiresAt;
}

function waitForResume(at, signal) {
  return new Promise(resolve => {
    let timer;
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve(!signal.aborted);
    }
    function check() {
      const remaining = at - Date.now();
      if (signal.aborted || remaining <= 0) finish();
      else timer = setTimeout(check, remaining);
    }
    signal.addEventListener('abort', finish, { once: true });
    check();
  });
}

export function useMailbox(consumeGoogleReturn) {
  const [state, setState] = useState(() => ({ ...lockedState, range: presetWindow(30) }));
  const pending = useRef(null);
  const activeSession = useRef(null);
  const checkpoint = useRef(null);
  const selectedRange = useRef(state.range);
  const lastQuota = useRef(null);
  const retryAt = state.quota?.retryAt;

  useEffect(() => {
    if (!retryAt) return;
    let timer;
    function check() {
      clearTimeout(timer);
      const remaining = retryAt - Date.now();
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2147483647));
      else if (lastQuota.current?.retryAt === retryAt) {
        const quota = { ...lastQuota.current, retryAt: null };
        lastQuota.current = quota;
        setState(previous => ({ ...previous, quota }));
      }
    }
    check();
    window.addEventListener('focus', check);
    return () => { clearTimeout(timer); window.removeEventListener('focus', check); };
  }, [retryAt]);

  const lock = useCallback((error = '', quota = null, expired = false) => {
    pending.current?.controller.abort();
    pending.current = null;
    checkpoint.current = expired && activeSession.current ? suspendGmail(activeSession.current, selectedRange.current) : null;
    forgetGmail(activeSession.current);
    activeSession.current = null;
    if (!expired) selectedRange.current = presetWindow(30);
    lastQuota.current = quota;
    setState({ ...lockedState, range: selectedRange.current, error, quota });
  }, []);

  useEffect(() => () => {
    pending.current?.controller.abort();
    forgetGmail(activeSession.current);
    pending.current = null;
    checkpoint.current = null;
    activeSession.current = null;
  }, []);

  useEffect(() => {
    const session = state.session;
    if (!session) return;
    let timer;
    function checkExpiry() {
      clearTimeout(timer);
      if (activeSession.current !== session) return;
      const remaining = session.expiresAt - Date.now();
      if (remaining <= 0) lock(expiredMessage, null, true);
      else timer = setTimeout(checkExpiry, remaining);
    }
    checkExpiry();
    document.addEventListener('visibilitychange', checkExpiry);
    window.addEventListener('focus', checkExpiry);
    window.addEventListener('pageshow', checkExpiry);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkExpiry);
      window.removeEventListener('focus', checkExpiry);
      window.removeEventListener('pageshow', checkExpiry);
    };
  }, [state.session, lock]);

  // The callback was validated and scrubbed at boot, before the Google SDK can load.
  useEffect(() => {
    const result = consumeGoogleReturn?.();
    if (result?.error) lock(result.error);
    if (result?.grant) {
      const range = result.range;
      if (range) {
        selectedRange.current = range;
        setState(previous => ({ ...previous, range }));
      }
      void sync({ signIn: true, grant: result.grant });
    }
  }, [consumeGoogleReturn, lock]);

  async function sync({ signIn = false, grant, refresh = false } = {}) {
    if (pending.current || (signIn ? activeSession.current : !activeSession.current)) return false;
    const range = selectedRange.current;
    const blocked = lastQuota.current;
    if (blocked?.retryAt > Date.now() && (signIn || !canRetrySoon(blocked, activeSession.current))) return false;
    const operation = { controller: new AbortController() };
    const signal = operation.controller.signal;
    pending.current = operation;
    let session = activeSession.current;
    setState(previous => ({ ...previous, busy: true, paused: false, complete: false, error: '' }));

    function receiveProgress({ entries, processed, total, phase, mode }) {
      if (pending.current !== operation || session !== activeSession.current) return;
      if (Date.now() >= session.expiresAt) {
        lock(expiredMessage, null, true);
        return;
      }
      setState(previous => ({
        ...previous,
        entries: Array.isArray(entries) ? entries : previous.entries,
        progress: { processed, total, phase, mode }
      }));
    }

    async function waitForQuota(quota) {
      lastQuota.current = quota;
      setState(previous => ({ ...previous, quota, resumeAt: quota.retryAt }));
      const ready = await waitForResume(quota.retryAt, signal);
      if (!ready || pending.current !== operation) return false;
      lastQuota.current = null;
      setState(previous => ({ ...previous, quota: null, resumeAt: null }));
      return true;
    }

    try {
      if (signIn) {
        session = grant ? await verifyGmailGrant(grant, { signal }) : await connectGmail(GOOGLE_CLIENT_ID, { signal });
        if (pending.current !== operation) {
          forgetGmail(session);
          return false;
        }
        if (checkpoint.current) restoreGmailCheckpoint(checkpoint.current, session);
        checkpoint.current = null;
        activeSession.current = session;
        setState(previous => ({ ...previous, session, live: true, locked: false }));
      }
      let waited = false;
      if (blocked?.retryAt > Date.now()) {
        if (!await waitForQuota(blocked)) return false;
        waited = true;
      }
      lastQuota.current = null;
      setState(previous => ({ ...previous, quota: null, resumeAt: null }));
      const options = { signal, onProgress: receiveProgress };
      let entries;
      try {
        entries = await loadGmail(session, range, { ...options, refresh });
      } catch (error) {
        const quota = quotaInfo(error);
        if (pending.current !== operation || waited || !canRetrySoon(quota, session)) throw error;
        if (!await waitForQuota(quota)) return false;
        entries = await loadGmail(session, range, options);
      }
      if (pending.current !== operation) return false;
      if (Date.now() >= session.expiresAt) {
        lock(expiredMessage, null, true);
        return false;
      }
      setState(previous => ({ ...previous, entries, busy: false, complete: true, paused: false,
        progress: null, error: '', quota: null, resumeAt: null }));
      return true;
    } catch (error) {
      if (pending.current !== operation) return false;
      const quota = quotaInfo(error);
      const message = error.message || 'Gmail could not be reached.';
      if (session && (error.sessionExpiring || session.expiresAt <= Date.now() ||
        (session === activeSession.current && error.code === 'AUTH_REQUIRED' && error.status === 401))) {
        lock(expiredMessage, null, true);
      } else if (error.code === 'AUTH_REQUIRED') {
        lock(message, quota);
      } else {
        lastQuota.current = quota;
        setState(previous => ({ ...previous, busy: false, quota, resumeAt: null, error: message }));
      }
      return false;
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  function changeWindow(range) {
    if (!validRange(range)) return false;
    if (range.startMs === selectedRange.current.startMs && range.endMs === selectedRange.current.endMs) {
      if (range.days === selectedRange.current.days) return false;
      selectedRange.current = range;
      setState(previous => ({ ...previous, range }));
      return true;
    }
    if (!activeSession.current) {
      if (pending.current) return false;
      selectedRange.current = range;
      setState(previous => ({ ...previous, range }));
      return true;
    }
    pending.current?.controller.abort();
    pending.current = null;
    selectedRange.current = range;
    const quota = lastQuota.current;
    setState(previous => ({ ...previous, range, entries: [], progress: null, complete: false,
      busy: false, paused: false, resumeAt: null, error: quota?.retryAt > Date.now() ? quota.message : '' }));
    return sync();
  }

  function refresh() {
    const range = selectedRange.current;
    if (range.days) {
      const current = presetWindow(range.days);
      if (current.startMs !== range.startMs || current.endMs !== range.endMs) return changeWindow(current);
    }
    return sync({ refresh: state.complete });
  }

  function pause() {
    if (!activeSession.current || !pending.current) return;
    pending.current.controller.abort();
    pending.current = null;
    setState(previous => ({ ...previous, busy: false, paused: true, complete: false, resumeAt: null }));
  }

  return {
    ...state,
    canRestore: Boolean(checkpoint.current),
    coolingDown: Boolean(retryAt && retryAt > Date.now()),
    connect: () => sync({ signIn: true }),
    connectInTab: () => {
      if (activeSession.current || pending.current || lastQuota.current?.retryAt > Date.now()) return;
      try { beginGoogleRedirect(GOOGLE_CLIENT_ID, selectedRange.current); }
      catch (error) { lock(error.message || 'Google sign-in could not start. Try again.'); }
    },
    cancelSignIn: () => { if (!activeSession.current && pending.current) lock('Sign-in canceled. You can try again.'); },
    changeWindow, pause, resume: () => sync(), refresh,
    disconnect: () => lock()
  };
}

function MailboxControls({ mailbox, onConnected }) {
  const { session, busy, error, quota, coolingDown } = mailbox;
  const { protocol, hostname, origin } = window.location;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  const webOrigin = window.origin !== 'null' && (protocol === 'https:' || (protocol === 'http:' && local));
  const [inTab, setInTab] = useState(() =>
    navigator.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
  const [sdk, setSdk] = useState('loading');
  const [sdkAttempt, setSdkAttempt] = useState(0);
  const [copied, setCopied] = useState('');
  async function copyValue(field) {
    try {
      await navigator.clipboard.writeText(field.value);
      setCopied(field.value);
    } catch {
      field.focus();
      field.select();
    }
  }

  useEffect(() => {
    if (session || !webOrigin || inTab) return;
    let current = true;
    setSdk('loading');
    prepareGmail().then(
      () => { if (current) setSdk('ready'); },
      () => { if (current) setSdk('failed'); }
    );
    return () => { current = false; };
  }, [session, webOrigin, inTab, sdkAttempt]);

  function submit(event) {
    event.preventDefault();
    if (inTab) mailbox.connectInTab();
    else if (sdk === 'ready') void mailbox.connect().then(connected => { if (connected) onConnected?.(); });
  }

  function configValue(label, value) {
    return <label className="oauth-config-field">{label}
      <span className="origin-row">
        <input aria-label={label} value={value} readOnly onFocus={e => e.target.select()} />
        <button type="button" className="button-secondary" onClick={e => copyValue(e.currentTarget.previousElementSibling)}>{copied === value ? 'Copied' : 'Copy'}</button>
      </span>
    </label>;
  }

  return <>
      <p className="mailbox-account"><Mail size={18} aria-hidden="true"/> {GMAIL_ACCOUNT}</p>
      <p>{session
        ? (mailbox.live ? 'Refresh to see new activity from your mailbox.' : busy ? 'Your mailbox is verified. Loading recent conversations…' : 'Your mailbox is verified. You can retry loading it here while this session is active.')
        : 'Sign in with Google to view activity and opportunities from this mailbox. Fayfolio requests read-only Gmail access.'}</p>
      <p className="mailbox-scope">Fayfolio reads conversations for your selected date range. Email summaries stay in this tab.</p>
      {!session && !busy && <div className="mailbox-date-window"><WindowPicker range={mailbox.range} onChange={mailbox.changeWindow}/></div>}
      {mailbox.canRestore && !session && <p className="mailbox-scope">Pop-up sign-in can resume the saved progress in this tab. Same-tab sign-in keeps your dates and starts a fresh sync.</p>}
      {error && <div className="error" role="alert">{error}
        {quota && <div className="quota-guidance">
          <a href="https://console.cloud.google.com/apis/api/gmail.googleapis.com/quotas?project=944869949060" target="_blank" rel="noreferrer">Check this project's Gmail API quotas</a>
        </div>}
      </div>}
      {!webOrigin ? <section className="oauth-help">
        <h3>Open Fayfolio at a web address</h3>
        <p>For the downloaded dashboard, put <code>Fayfolio.html</code> in its own folder. Open a terminal in that folder and run:</p>
        <pre>python3 -m http.server 3000 --bind 127.0.0.1</pre>
        <p>Open <code>http://localhost:3000/Fayfolio.html</code> in your browser. In Google Cloud, add <strong>http://localhost:3000</strong> under <strong>Authorized JavaScript origins</strong>.</p>
        <p>If you use a hosted HTTPS dashboard, open it in its own browser tab and use the origin shown there.</p>
      </section> : session ? <div className="dialog-actions">
        <button className="button-primary" type="button" disabled={busy || coolingDown} onClick={() => mailbox.refresh()}>{busy ? 'Loading…' : mailbox.complete ? 'Refresh mailbox' : 'Resume inbox sync'}</button>
        {busy && <button className="button-secondary" type="button" onClick={mailbox.pause}>Pause sync</button>}
        <button className="button-secondary" type="button" onClick={() => mailbox.disconnect()}>Sign out</button>
      </div> : <form onSubmit={submit}>
        <div className="dialog-actions">
          <button className="button-primary" type="submit" disabled={busy || coolingDown || (!inTab && sdk !== 'ready')}>{busy ? 'Connecting…' : 'Continue with Google'}</button>
          {busy && <button type="button" className="button-secondary" onClick={mailbox.cancelSignIn}>Cancel sign-in</button>}
        </div>
        {!busy && <>
          {!inTab && sdk === 'failed' && <p role="alert">Google sign-in could not load. <button type="button" className="signin-link" onClick={() => setSdkAttempt(n => n + 1)}>Try again</button> or use this tab.</p>}
          <button type="button" className="signin-link switch-flow" onClick={() => {setSdk('loading'); setInTab(value => !value);}}>{inTab ? 'Use pop-up sign-in instead' : 'Use same-tab sign-in instead'}</button>
        </>}
        <details className="oauth-help"><summary>Google sign-in setup</summary>
          <p>In the <a href="https://console.cloud.google.com/auth/clients?project=944869949060" target="_blank" rel="noreferrer">Google web client settings</a>, register the origin for pop-up sign-in and the full return address for same-tab sign-in.</p>
          {configValue('Authorized JavaScript origin', origin)}
          {configValue('Authorized redirect URI', getGoogleRedirectUri())}
          <p>For your phone’s Google account chooser, open Fayfolio directly in Safari or Chrome. Google shows the accounts signed in to that browser.</p>
        </details>
      </form>}
  </>;
}

export function MailboxSignIn({ mailbox }) {
  return <section className="mailbox-signin" aria-label="Sign in to your mailbox">
    <MailboxControls mailbox={mailbox}/>
  </section>;
}

export function MailboxDialog({ mailbox, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="settings-dialog" ref={ref} aria-labelledby="mailbox-heading"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="dialog-body">
      <div className="dialog-header">
        <h2 id="mailbox-heading">{mailbox.session ? 'Connected mailbox' : 'Sign in to Gmail'}</h2>
        <button className="icon-button" type="button" onClick={onClose} aria-label="Close mailbox settings"><X size={19}/></button>
      </div>
      <MailboxControls mailbox={mailbox} onConnected={() => { if (ref.current?.open) onClose(); }}/>
    </div>
  </dialog>;
}
