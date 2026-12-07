import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Bookmark, ChevronDown, ChevronRight, GalleryHorizontalEnd, Inbox, LayoutGrid, Mail, Menu, MessageCircleReply, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { Overview } from './Overview.jsx';
import { ThreadList, ThreadDetail } from './Threads.jsx';
import { MailboxDialog, MailboxSignIn, useMailbox } from './Mailbox.jsx';
import { readPreferences, writePreferences } from './store.js';
import WindowPicker from './WindowPicker.jsx';

const sections = {
  Overview: {icon: LayoutGrid, title: 'Workspace overview', description: 'A snapshot of your inbox activity and opportunities.'},
  Activity: {icon: Mail, title: 'Inbox activity', description: 'Browse the conversations in your workspace.'},
  Opportunities: {icon: Sparkles, title: 'Opportunities', description: 'Track introductions, projects, and partnerships from first contact to close.'},
  'Needs a reply': {icon: MessageCircleReply, title: 'Needs a reply', description: 'Review conversations with a question or follow-up request.'},
  Saved: {icon: Bookmark, title: 'Saved threads', description: 'Return to the conversations you bookmarked.'}
};
const categories = ['Partnership', 'Project', 'Event', 'Introduction', 'Other'];
const stages = ['New', 'In progress', 'Follow up', 'Closed'];
const slug = name => name.toLowerCase().replaceAll(' ', '-');
const currentView = () => Object.keys(sections).find(key => slug(key) === location.hash.slice(1)) || 'Overview';

function BrandMark() {
  return <svg viewBox="0 0 38 38" width="34" height="34" aria-hidden="true"><path fill="#e2eccb" d="M10 3h26l-7 10H4z"/><path fill="#7fa18d" d="M4 13h13l-5 8-8 5z"/><path fill="#acc5aa" d="M12 17h17l-7 9H4z"/><path fill="#d5e3be" d="M4 26h13L7 37H4z"/></svg>;
}

function Sidebar({view, navigate, savedCount, onAccount, mobile, close}) {
  return <>
    {mobile && <button className="scrim" aria-label="Close navigation" onClick={close} />}
    <aside className={'sidebar' + (mobile ? ' is-open' : '')}>
      <a className="brand" href="#overview" onClick={() => navigate('Overview')}><BrandMark/>Fayfolio</a>
      <div className="rail-rule"/>
      <div className="nav-label">Workspace</div>
      <nav aria-label="Workspace">{Object.entries(sections).map(([label,{icon:Icon}]) =>
        <a key={label} aria-current={view === label ? 'page' : undefined} href={'#' + slug(label)} className={view === label ? 'active' : ''} onClick={event => {event.preventDefault(); navigate(label);}}>
          <Icon size={18} strokeWidth={1.65}/><span>{label}</span>{label==='Saved' && savedCount>0 && <small>{savedCount}</small>}
        </a>)}</nav>
      <div className="rail-bottom">
        <button className="source-button" onClick={onAccount}><span className="source-icon"><Inbox size={18}/></span><span>Gmail connected<small>Manage connection</small></span><ArrowUpRight size={15}/></button>
        <button className="account" onClick={onAccount}><span className="account-avatar">CF</span><span>Crystal Fay<small><i className="live"/>Live workspace</small></span><ChevronDown size={15}/></button>
      </div>
    </aside>
  </>;
}

function SyncCoverage({mailbox}) {
  const {entries, progress, complete, busy, paused, coolingDown, resumeAt} = mailbox;
  const count = entries.length.toLocaleString() + (entries.length === 1 ? ' thread' : ' threads');
  let status;
  if (resumeAt) status = 'Gmail paused these reads. Resuming at ' + new Date(resumeAt).toLocaleTimeString() + '.';
  else if (busy) status = progress?.phase === 'reading'
    ? 'Checking ' + progress.processed.toLocaleString() + ' of ' + progress.total.toLocaleString() + ' conversations…'
    : 'Looking for conversations…';
  else if (paused) status = 'Loading paused.';
  return <div className="sync-coverage">
    <span>{complete ? 'All ' + count + ' loaded' : 'Loaded ' + count}</span>
    {status && <span>{status}</span>}
    {busy && <button className="text-action" onClick={mailbox.pause}>Pause</button>}
    {!busy && !complete && <button className="text-action" disabled={coolingDown} onClick={mailbox.resume}>Resume loading</button>}
  </div>;
}

function Filters({category,setCategory,stage,setStage,view,unread,setUnread}) {
  return <div className="filter-bar">
    <label>Category <select value={category} onChange={e=>setCategory(e.target.value)}><option value="">All categories</option>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
    {view==='Opportunities' && <label>Stage <select value={stage} onChange={e=>setStage(e.target.value)}><option value="">All stages</option>{stages.map(s=><option key={s}>{s}</option>)}</select></label>}
    <label className="check-filter"><input type="checkbox" checked={unread} onChange={e=>setUnread(e.target.checked)}/> Unread only</label>
  </div>;
}

export function App({ consumeGoogleReturn }) {
  const mailbox = useMailbox(consumeGoogleReturn);
  useEffect(() => {
    if (mailbox.locked) document.title = 'Sign in · Fayfolio';
  }, [mailbox.locked]);
  if (mailbox.locked) {
    return <main className="access-page">
      <div className="access-card">
        <div className="access-brand"><BrandMark/>Fayfolio</div>
        <div className="sign-in-body">
          <h1>Sign in to your workspace</h1>
          <MailboxSignIn mailbox={mailbox}/>
        </div>
      </div>
    </main>;
  }
  return <Workspace mailbox={mailbox}/>;
}

// Mount private UI state only after Google has verified the mailbox.
function Workspace({mailbox}) {
  const [view,setView] = useState(currentView);
  const [query,setQuery] = useState('');
  const [category,setCategory] = useState('');
  const [stage,setStage] = useState('');
  const [unread,setUnread] = useState(false);
  const [detailId,setDetailId] = useState(null);
  const [account,setAccount] = useState(false);
  const [mobile,setMobile] = useState(false);
  const [prefs,setPreferences] = useState(() => readPreferences('gmail'));
  const searchRef = useRef(null);
  const entries = useMemo(() => mailbox.entries.map(entry => {
    const edit = prefs[entry.id];
    if (!edit) return entry;
    const reviewed = edit.reviewedThrough != null && edit.reviewedThrough >= entry.timestamp;
    return {...entry, ...edit, needsReply: entry.needsReply && !reviewed};
  }), [mailbox.entries, prefs]);
  const saved = useMemo(() => new Set(entries.filter(entry => entry.saved).map(entry=>entry.id)), [entries]);
  const detail = entries.find(entry=>entry.id === detailId);
  const lower = query.trim().toLowerCase();
  const visible = entries.filter(entry =>
    (view !== 'Opportunities' || entry.opportunity) && (view !== 'Saved' || saved.has(entry.id)) && (view !== 'Needs a reply' || entry.needsReply)
    && (!unread || entry.unread) && (!category || entry.category === category) && (!stage || entry.stage===stage)
    && (!lower || [entry.contact,entry.email,entry.title,entry.org,entry.summary,entry.category].join(' ').toLowerCase().includes(lower)));
  const navigate = (next,filter) => {
    if (filter === 'Needs a reply') next = filter;
    if (!sections[next]) next='Activity';
    location.hash=slug(next); setView(next); setQuery(''); setCategory(''); setStage(''); setUnread(false); setDetailId(null); setMobile(false); window.scrollTo(0,0);
  };
  useEffect(() => {
    const hash = () => setView(currentView());
    const keys = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k' && !document.querySelector('dialog[open]')) {event.preventDefault(); searchRef.current?.focus();}
      if (event.key==='Escape') setMobile(false);
    };
    window.addEventListener('hashchange',hash); window.addEventListener('keydown',keys);
    return () => {window.removeEventListener('hashchange',hash);window.removeEventListener('keydown',keys);};
  },[]);
  useEffect(() => { document.title = view+' · Fayfolio'; },[view]);
  function patch(id,values) {
    setPreferences(prev => {
      const updated = {...prev, [id]: {...prev[id], ...values}};
      writePreferences('gmail', updated);
      return updated;
    });
  }
  const onSave = id=>patch(id,{saved:!saved.has(id)});
  const listProps = {saved,onSave,onOpen:entry=>setDetailId(entry.id)};
  const onCategory = name => { navigate('Opportunities'); setCategory(name); };
  const onSearch = value => {if (view !== 'Activity') navigate('Activity');setQuery(value);};
  const changeWindow = range => { setDetailId(null); mailbox.changeWindow(range); };
  const registerKey = JSON.stringify([mailbox.range.startMs, mailbox.range.endMs, view, lower, category, stage, unread]);
  return <div className="app-shell">
    <Sidebar view={view} navigate={navigate} savedCount={saved.size} onAccount={()=>{setAccount(true);setMobile(false);}} mobile={mobile} close={()=>setMobile(false)} />
    <div className="workspace">
      <header className="topbar">
        <button className="mobile-toggle icon-button" aria-label="Open navigation" aria-expanded={mobile} onClick={()=>setMobile(true)}><Menu size={20}/></button>
        <div className="crumb"><GalleryHorizontalEnd size={15}/><span>Workspace</span><ChevronRight size={13}/><strong>{view}</strong></div>
        <button className="mode-chip live" onClick={()=>setAccount(true)}><i/>Gmail</button>
        <label className="search"><Search size={16}/><input ref={searchRef} aria-label="Search inbox" placeholder="Search inbox…" value={query} onChange={e=>onSearch(e.target.value)}/>{query ? <button aria-label="Clear search" onClick={()=>setQuery('')}><X size={14}/></button> : <kbd>⌘ K</kbd>}</label>
      </header>
      <main>
        <div className="page-head"><div><h1>{sections[view].title}</h1><p>{sections[view].description}</p></div>
          <div className="heading-actions"><button className="icon-button refresh" title="Refresh Gmail" aria-label="Refresh Gmail" disabled={mailbox.busy || mailbox.coolingDown} onClick={mailbox.refresh}><RefreshCw size={16}/></button><WindowPicker range={mailbox.range} onChange={changeWindow}/></div>
        </div>
        <SyncCoverage mailbox={mailbox}/>
        {mailbox.error && !account && <button className="connection-notice" onClick={()=>setAccount(true)}>{mailbox.error} · Manage connection</button>}
        {view==='Overview' ? <>
          <Overview entries={entries} range={mailbox.range} onNavigate={navigate} onCategory={onCategory}/>
          <section className="list-panel"><div className="panel-heading"><h2>Recent activity</h2><button className="text-action" onClick={()=>navigate('Activity')}>View all <ArrowRight size={15}/></button></div>
            <ThreadList entries={entries} compact {...listProps} emptyTitle={mailbox.complete ? 'No activity in this date range' : 'No threads loaded yet'} emptyText={mailbox.complete ? 'Choose another date range to see more activity.' : undefined}/></section>
        </> : <section className="list-panel register"><div className="panel-heading"><h2>{view==='Opportunities' ? 'Opportunity register' : query ? 'Search results' : view==='Saved' ? 'Bookmarks' : 'Conversations'}</h2><span className="total">{visible.length} {visible.length===1?'thread':'threads'}</span></div>
          <Filters {...{category,setCategory,stage,setStage,view,unread,setUnread}} />
          <ThreadList key={registerKey} entries={visible} showStage={view === 'Opportunities'} {...listProps} emptyTitle={!mailbox.complete ? 'No matching threads loaded yet' : view === 'Saved' && !saved.size?'No saved threads in this range':'No matching threads'} emptyText={mailbox.complete ? (view === 'Saved' && !saved.size?'Use the bookmark beside a conversation to save it here.':'Try another date range or update your filters.') : undefined}/>
        </section>}
      </main>
    </div>
    <ThreadDetail entry={detail} saved={saved} onReplyReviewed={id=>patch(id,{reviewedThrough:detail.timestamp})} onClose={()=>setDetailId(null)} onSave={onSave} onStage={(id,value)=>patch(id,{stage:value})} onOpportunity={(id,opportunity)=>patch(id,opportunity?{opportunity,stage:'New'}:{opportunity})}/>
    {account && <MailboxDialog mailbox={mailbox} onClose={()=>setAccount(false)}/>}
  </div>;
}
