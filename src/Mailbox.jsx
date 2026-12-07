import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mail, X } from 'lucide-react';
import { connectGmail, forgetGmail, GMAIL_ACCOUNT, gmailHasMore, loadGmail, prepareGmail } from './gmail.js';
import { GOOGLE_CLIENT_ID } from './config.js';

const PAGE_SIZE = 20;
const lockedState = {
  entries: [], live: false, locked: true, session: null, busy: false, error: '',
  quota: null, limit: PAGE_SIZE, hasMore: false, failedLimit: null
};
const expiredMessage = 'Your Gmail session has expired. Sign in again to view your workspace.';
const quotaInfo = error => error.code === 'GMAIL_QUOTA' ? { kind: error.kind, retryAt: error.retryAt } : null;

export function useMailbox() {
  const [state, setState] = useState(lockedState);
  const pending = useRef(null);
  const activeSession = useRef(null);
  const retryAt = state.quota?.retryAt;

  // Only enable a manual retry after the cooldown. The timer never requests mail.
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
    forgetGmail(activeSession.current);
    activeSession.current = null;
    pending.current = null;
    setState({ ...lockedState, error, quota });
  }, []);

  useEffect(() => () => {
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

  async function sync(signIn, limit) {
    if (pending.current || retryAt > Date.now()) return false;
    const operation = {};
    pending.current = operation;
    let session = activeSession.current;
    setState(previous => ({ ...previous, busy: true, error: '', quota: null }));
    try {
      if (signIn) {
        session = await connectGmail(GOOGLE_CLIENT_ID);
        if (pending.current !== operation) {
          forgetGmail(session);
          return false;
        }
        // connectGmail has checked the profile. A later quota error can be retried
        // with this verified session, without reopening Google's consent popup.
        activeSession.current = session;
        setState(previous => ({ ...previous, session }));
      }
      const entries = await loadGmail(session, limit);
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
          ...previous, busy: false, quota: quotaInfo(error), failedLimit: limit,
          error: message + (previous.live ? ' Showing your last successful sync.' : '')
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
    connect: () => !activeSession.current && sync(true, PAGE_SIZE),
    refresh: () => sync(false, state.failedLimit ?? state.limit),
    loadMore: () => sync(false, Math.min(100, state.limit + PAGE_SIZE)),
    disconnect: () => lock()
  };
}

function MailboxControls({ mailbox, onConnected }) {
  const { session, busy, error, quota, coolingDown } = mailbox;
  const { protocol, hostname, origin } = window.location;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  const webOrigin = window.origin !== 'null' && (protocol === 'https:' || (protocol === 'http:' && local));
  const [copied, setCopied] = useState(false);
  const originInput = useRef(null);

  async function copyOrigin() {
    try {
      await navigator.clipboard.writeText(origin);
      setCopied(true);
    } catch {
      originInput.current?.select();
    }
  }

  useEffect(() => {
    if (!session && webOrigin) {
      // Preload on opening the connection form so the next click can open a popup.
      prepareGmail().catch(() => {});
    }
  }, [session, webOrigin]);

  async function submit(event) {
    event.preventDefault();
    const connected = await mailbox.connect();
    if (connected) onConnected?.();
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
          <button className="button-primary" type="submit" disabled={busy || coolingDown}>{busy ? 'Connecting…' : 'Continue with Google'}</button>
        </div>
        <details className="oauth-help"><summary>Google sign-in setup</summary>
          <p>If Google reports an origin mismatch, open the <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Web application OAuth client</a> in Google Cloud, add this exact address to <strong>Authorized JavaScript origins</strong> and save. Popup sign-in requires no redirect URI.</p>
          <div className="origin-row">
            <input ref={originInput} aria-label="Authorized JavaScript origin" value={origin} readOnly onFocus={e => e.target.select()} />
            <button type="button" className="button-secondary" onClick={copyOrigin}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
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
