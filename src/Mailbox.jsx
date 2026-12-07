import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mail, X } from 'lucide-react';
import { connectGmail, forgetGmail, GMAIL_ACCOUNT, gmailHasMore, loadGmail, prepareGmail, verifyGmailGrant } from './gmail.js';
import { beginGoogleRedirect, getGoogleRedirectUri } from './googleRedirect.js';
import { GOOGLE_CLIENT_ID } from './config.js';

const PAGE_SIZE = 20;
const lockedState = {
  entries: [], live: false, locked: true, session: null, busy: false, error: '',
  quota: null, limit: PAGE_SIZE, hasMore: false, failedLimit: null, progress: null, resumeAt: null
};
const expiredMessage = 'Your Gmail session has expired. Sign in again to view your workspace.';
const quotaInfo = error => error.code === 'GMAIL_QUOTA' ? { kind: error.kind, retryAt: error.retryAt } : null;

// A user-initiated expansion may resume once after a short, transient throttle.
// Waiting here is cancelable so closing the workspace cannot restart a sync.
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
  const [state, setState] = useState(lockedState);
  const pending = useRef(null);
  const activeSession = useRef(null);
  const retryAt = state.quota?.retryAt;

  // Restore manual controls when the quota window ends.
  useEffect(() => {
    if (!retryAt) return;
    let timer;
    function check() {
      const remaining = retryAt - Date.now();
      clearTimeout(timer);
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2147483647));
      else setState(previous => previous.quota?.retryAt === retryAt
        ? { ...previous, quota: { ...previous.quota, retryAt: null } } : previous);
    }
    check();
    window.addEventListener('focus', check);
    return () => { clearTimeout(timer); window.removeEventListener('focus', check); };
  }, [retryAt]);

  const lock = useCallback((error = '', quota = null) => {
    pending.current?.controller?.abort();
    forgetGmail(activeSession.current);
    activeSession.current = null;
    pending.current = null;
    setState({ ...lockedState, error, quota });
  }, []);

  useEffect(() => () => {
    pending.current?.controller?.abort();
    forgetGmail(activeSession.current);
    pending.current = null;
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
      if (remaining <= 0) lock(expiredMessage);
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
    if (result?.grant) void sync('return', PAGE_SIZE, result.grant);
  }, [consumeGoogleReturn, lock]);

  async function sync(signIn, limit, grant, expanding = false) {
    if (pending.current || retryAt > Date.now()) return false;
    const operation = { controller: new AbortController() };
    pending.current = operation;
    let session = activeSession.current;
    setState(previous => ({ ...previous, busy: true, error: '', quota: null, progress: null, resumeAt: null }));
    try {
      if (signIn) {
        const options = { signal: operation.controller.signal };
        session = grant
          ? await verifyGmailGrant(grant, options)
          : await connectGmail(GOOGLE_CLIENT_ID, options);
        if (pending.current !== operation) {
          forgetGmail(session);
          return false;
        }
        // connectGmail has checked the profile. A later quota error can be retried
        // with this verified session, without reopening Google's consent popup.
        activeSession.current = session;
        setState(previous => ({ ...previous, session }));
      }
      function onProgress({entries, processed, total, mode}) {
        if (pending.current !== operation) return;
        setState(previous => {
          const next = { ...previous, progress: { processed, total, mode } };
          // Keep the prior complete view while refreshing it. New pages are additive.
          if (entries?.length) Object.assign(next, { entries, live: true, locked: false });
          return next;
        });
      }
      const read = () => loadGmail(session, limit, { onProgress });
      let entries;
      try {
        entries = await read();
      } catch (error) {
        const at = error.retryAt;
        if (pending.current !== operation || !expanding || error.code !== 'GMAIL_QUOTA' || error.kind !== 'rate'
          || !Number.isFinite(at) || at - Date.now() > 120000 || at >= session.expiresAt) throw error;
        setState(previous => ({ ...previous, quota: quotaInfo(error), resumeAt: at }));
        if (!await waitForResume(at, operation.controller.signal)) throw error;
        if (pending.current !== operation) return false;
        setState(previous => ({ ...previous, quota: null, resumeAt: null }));
        entries = await read();
      }
      if (pending.current !== operation) return false;
      setState({ ...lockedState, entries, session, locked: false, live: true, limit, hasMore: gmailHasMore(session, limit) });
      return true;
    } catch (error) {
      if (pending.current !== operation) return false;
      const message = error.message || 'Gmail could not be reached.';
      if (!session || error.code === 'AUTH_REQUIRED' || session.expiresAt <= Date.now()) {
        lock(message, quotaInfo(error));
      } else {
        setState(previous => ({
          ...previous, busy: false, resumeAt: null, quota: quotaInfo(error), failedLimit: limit,
          error: message + (previous.progress?.mode === 'refresh' && previous.live ? ' Showing your last successful sync.' : '')
        }));
      }
      return false;
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  return {
    ...state,
    coolingDown: Boolean(retryAt && retryAt > Date.now()),
    connect: () => !activeSession.current && sync('popup', PAGE_SIZE),
    connectInTab: () => {
      if (activeSession.current || pending.current || retryAt > Date.now()) return;
      try { beginGoogleRedirect(GOOGLE_CLIENT_ID); }
      catch (error) { lock(error.message || 'Google sign-in could not start. Try again.'); }
      // Leave the form usable if the user presses Back before completing sign-in.
    },
    cancelSignIn: () => { if (!activeSession.current && pending.current) lock('Sign-in canceled. You can try again.'); },
    refresh: () => sync(false, state.failedLimit ?? state.limit),
    loadMore: () => sync(false, state.failedLimit ?? Math.min(100, state.limit + PAGE_SIZE), null, true),
    cancelResume: () => { if (state.resumeAt) pending.current?.controller.abort(); },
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
      <p className="mailbox-scope">Starts with the latest 20 threads from the past 90 days. You can load up to 100. Email summaries stay in this tab.</p>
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
        <button className="button-primary" type="button" disabled={busy || coolingDown} onClick={() => mailbox.refresh()}>{busy ? 'Loading…' : mailbox.live ? 'Refresh mailbox' : 'Retry inbox sync'}</button>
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
