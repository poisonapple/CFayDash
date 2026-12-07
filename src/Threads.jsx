import React, { useEffect, useId, useRef } from 'react';
import { ArrowUpRight, Bookmark, Check, CheckCheck, ChevronDown, Inbox, Mail, Plus, X } from 'lucide-react';
import './threads.css';

const stages = ['New', 'In progress', 'Follow up', 'Closed'];
const categoryStyles = {
  Partnership: 'violet',
  Project: 'green',
  Event: 'amber',
  Introduction: 'blue',
  Other: 'gray',
};
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const longDate = new Intl.DateTimeFormat(undefined, {
  month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

function Avatar({ entry }) {
  const words = (entry.org || entry.contact || '?').trim().split(/\s+/);
  const initials = words.length === 1 ? words[0].slice(0, 2) : words[0].slice(0, 1) + words.at(-1).slice(0, 1);
  return <span aria-hidden="true" className={'thread-avatar thread-tone-' + (categoryStyles[entry.category] || 'gray')}>{initials.toUpperCase()}</span>;
}

function Category({ category }) {
  return <span className={'thread-badge thread-tone-' + (categoryStyles[category] || 'gray')}><i aria-hidden="true" />{category || 'Other'}</span>;
}

function SaveButton({ entry, saved, onSave }) {
  const active = saved.has(entry.id);
  const label = (active ? 'Unsave ' : 'Save ') + entry.title;
  return <button className={'thread-tool' + (active ? ' is-saved' : '')} aria-label={label} title={label} aria-pressed={active} onClick={() => onSave(entry.id)}><Bookmark size={17} strokeWidth={1.65} fill={active ? 'currentColor' : 'none'} /></button>;
}

export function ThreadList({ entries, saved, onSave, onOpen, compact = false, showStage = false, emptyTitle = 'No threads found', emptyText }) {
  if (!entries.length) {
    return <div className="thread-empty"><Inbox size={25} strokeWidth={1.6} /><strong>{emptyTitle}</strong>{emptyText && <p>{emptyText}</p>}</div>;
  }
  return <ul className="thread-list">{(compact ? entries.slice(0, 5) : entries).map(entry =>
    <li key={entry.id} className="thread-row">
      <button className={showStage ? 'thread-open with-stage' : 'thread-open'} onClick={() => onOpen(entry)}>
        <Avatar entry={entry} />
        <span className="thread-identity"><strong>{entry.title}</strong><span className="thread-subtitle"><span>{entry.org || entry.contact}</span>{showStage && <span className="thread-mobile-stage"><span aria-hidden="true"> · </span><span className="thread-sr">Stage </span>{entry.stage}</span>}</span></span>
        <Category category={entry.category} />
        {showStage && <span className="thread-stage-col"><span className="thread-sr">Stage </span>{entry.stage}</span>}
        <time dateTime={new Date(entry.timestamp).toISOString()}>{shortDate.format(entry.timestamp)}</time>
      </button>
      <SaveButton entry={entry} saved={saved} onSave={onSave} />
    </li>
  )}</ul>;
}

export function ThreadDetail({ entry, saved, onSave, onClose, onStage, onOpportunity, onReplyReviewed }) {
  const ref = useRef(null);
  const titleId = useId();
  const open = Boolean(entry);
  useEffect(() => {
    const dialog = ref.current;
    if (open) dialog.showModal();
    return () => dialog?.close();
  }, [open]);
  if (!entry) return null;
  return <dialog ref={ref} className="thread-detail" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="thread-detail-inner">
      <header className="thread-detail-head">
        <span><Mail size={17} /> Thread details</span>
        <div><SaveButton entry={entry} saved={saved} onSave={onSave} /><button className="thread-tool" aria-label="Close thread" onClick={onClose}><X size={19} /></button></div>
      </header>
      <div className="thread-detail-body">
        <Category category={entry.category} />
        <h2 id={titleId}>{entry.title}</h2>
        <div className="thread-sender"><Avatar entry={entry} /><div><strong>{entry.contact || entry.org}</strong><small>{[entry.org !== entry.contact && entry.org, entry.email].filter(Boolean).join(' · ')}</small></div></div>
        <time className="thread-detail-date" dateTime={new Date(entry.timestamp).toISOString()}>{longDate.format(entry.timestamp)}</time>
        <section className="thread-summary"><h3>Summary</h3><p>{entry.summary || 'This thread has no preview text.'}</p></section>
        {entry.needsReply && onReplyReviewed && <div className="thread-review"><span>Needs a reply</span><button className="thread-outline" onClick={() => onReplyReviewed(entry.id)}><CheckCheck size={16} /> Mark reviewed</button></div>}
        <div className="thread-tracking"><h3>Opportunity</h3>
          {entry.opportunity ? <>
            <label className="thread-stage">Stage <span><select value={entry.stage} onChange={e => onStage(entry.id, e.target.value)}>{stages.map(stage => <option key={stage}>{stage}</option>)}</select><ChevronDown aria-hidden="true" size={15} /></span></label>
            <button className="thread-tracking-action" onClick={() => onOpportunity(entry.id, false)}>Remove from opportunities</button>
          </> : <button className="thread-outline" onClick={() => onOpportunity(entry.id, true)}><Plus size={16} /> Add to opportunities</button>}
        </div>
      </div>
      <footer className="thread-detail-footer">
        {entry.url && <a href={entry.url} target="_blank" rel="noopener noreferrer">Open in Gmail <ArrowUpRight size={16} /></a>}
        <button className="thread-outline" onClick={onClose}><Check size={16} /> Done</button>
      </footer>
    </div>
  </dialog>;
}
