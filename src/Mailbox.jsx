import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mail, X } from 'lucide-react';
import { connectGmail, forgetGmail, GMAIL_ACCOUNT, loadGmail, prepareGmail } from './gmail.js';
import { GOOGLE_CLIENT_ID } from './config.js';

const lockedState = { entries: [], live: false, locked: true, session: null, busy: false, error: '' };
const expiredMessage = 'Your Gmail session has expired. Sign in again to view your workspace.';

export function useMailbox() {
  const [state, setState] = useState(lockedState);
  const pending = useRef(null);
  const activeSession = useRef(null);

  const lock = useCallback((error = '') => {
    forgetGmail(activeSession.current);
    forgetGmail(pending.current?.candidate);
    activeSession.current = null;
    pending.current = null;
    setState({ ...lockedState, error });
  }, []);

  useEffect(() => () => {
    forgetGmail(activeSession.current);
    forgetGmail(pending.current?.candidate);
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
      if (remaining <= 0) void lock(expiredMessage);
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

  async function connect() {
    if (pending.current || activeSession.current) return false;
    const operation = {};
    pending.current = operation;
    setState({ ...lockedState, busy: true });
    let candidate;
    try {
      candidate = await connectGmail(GOOGLE_CLIENT_ID);
      if (pending.current !== operation) {
        forgetGmail(candidate);
        return false;
      }
      operation.candidate = candidate;
      const entries = await loadGmail(candidate);
      if (pending.current !== operation) return false;
      activeSession.current = candidate;
      setState({ entries, session: candidate, locked: false, live: true, busy: false, error: '' });
      return true;
    } catch (error) {
      if (pending.current !== operation) return false;
      lock(error.message || 'Gmail could not be connected.');
      return false;
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  async function refresh() {
    const session = activeSession.current;
    if (!session || pending.current) return false;
    if (session.expiresAt <= Date.now()) {
      lock(expiredMessage);
      return false;
    }
    const operation = {};
    pending.current = operation;
    setState(previous => ({ ...previous, busy: true, error: '' }));
    try {
      const entries = await loadGmail(session);
      if (pending.current !== operation) return false;
      setState(previous => ({ ...previous, entries, busy: false, error: '' }));
      return true;
    } catch (error) {
      if (pending.current !== operation) return false;
      if (error.code === 'AUTH_REQUIRED' || session.expiresAt <= Date.now()) {
        lock(error.message || expiredMessage);
      } else {
        setState(previous => ({ ...previous, busy: false, error: (error.message || 'Gmail could not refresh.') + ' Showing your last successful sync.' }));
      }
      return false;
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  return { ...state, connect, refresh, disconnect: () => lock(),
    clearError: () => setState(previous => ({ ...previous, error: '' })) };
}

function MailboxControls({ mailbox, onConnected }) {
  const { session, busy, error } = mailbox;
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
        ? 'Refresh to see new activity from your mailbox.'
        : 'Sign in with Google to view activity and opportunities from this mailbox. Fayfolio requests read-only Gmail access.'}</p>
      <p className="mailbox-scope">Includes up to 100 threads active in the past 90 days. Email summaries stay in this tab.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {!webOrigin ? <section className="oauth-help">
        <h3>Open Fayfolio at a web address</h3>
        <p>For the downloaded dashboard, put <code>Fayfolio.html</code> in its own folder. Open a terminal in that folder and run:</p>
        <pre>python3 -m http.server 3000 --bind 127.0.0.1</pre>
        <p>Open <code>http://localhost:3000/Fayfolio.html</code> in your browser. In Google Cloud, add <strong>http://localhost:3000</strong> under <strong>Authorized JavaScript origins</strong>.</p>
        <p>If you use a hosted HTTPS dashboard, open it in its own browser tab and use the origin shown there.</p>
      </section> : session ? <div className="dialog-actions">
        <button className="button-primary" type="button" disabled={busy} onClick={() => mailbox.refresh()}>{busy ? 'Refreshing…' : 'Refresh mailbox'}</button>
        <button className="button-secondary" type="button" onClick={() => mailbox.disconnect()}>Sign out</button>
      </div> : <form onSubmit={submit}>
        <div className="dialog-actions">
          <button className="button-primary" type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Continue with Google'}</button>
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
