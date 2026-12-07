import React, { useId, useState } from 'react';
import { Mail, MessageCircle, Sparkle } from 'lucide-react';
import './overview.css';

const categories = [
  ['Partnership', '#285f48'],
  ['Project', '#8fb99f'],
  ['Event', '#d9ac62'],
  ['Introduction', '#b5a4c6'],
  ['Other', '#a1a6b5'],
];

const dateLabel = (date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function makeBins(entries, days) {
  // Use local calendar boundaries so a daylight-saving change doesn't shift a thread to another day.
  const groupDays = Math.max(1, Math.ceil(days / 12));
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  const bins = [];
  for (let offset = 0; offset < days; offset += groupDays) {
    const begin = new Date(start);
    begin.setDate(begin.getDate() + offset);
    const end = new Date(start);
    end.setDate(end.getDate() + Math.min(offset + groupDays, days));
    bins.push({ begin, end, activity: 0, opportunities: 0, replies: 0 });
  }
  for (const entry of entries) {
    const bin = bins.find(({ begin, end }) => entry.timestamp >= begin && entry.timestamp < end);
    if (!bin) continue;
    bin.activity++;
    if (entry.opportunity) bin.opportunities++;
    if (entry.needsReply) bin.replies++;
  }
  return { bins, groupDays };
}

// Horizontal control handles keep the curve within the range of each pair of observed values.
function linePath(points) {
  let path = 'M' + points[0].join(' ');
  for (let index = 1; index < points.length; index++) {
    const [x0, y0] = points[index - 1];
    const [x1, y1] = points[index];
    const middle = (x0 + x1) / 2;
    path += ' C' + [middle, y0, middle, y1, x1, y1].join(' ');
  }
  return path;
}

function MiniChart({ values, bars }) {
  const gradient = useId();
  const peak = Math.max(1, ...values);
  const points = values.map((value, index) => [4 + index / Math.max(1, values.length - 1) * 136, 41 - (value / peak) * 34]);
  const path = linePath(points);
  const last = points[points.length - 1];
  return <svg className="ov-mini" viewBox="0 0 144 46" aria-hidden="true" preserveAspectRatio="none">
    <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
      <stop stopColor="currentColor" stopOpacity=".19" /><stop offset="1" stopColor="currentColor" stopOpacity=".025" />
    </linearGradient></defs>
    {bars ? values.map((value, index) => {
      const step = 144 / values.length;
      const height = (value / peak) * 34 + 2;
      return <rect key={index} x={index * step + 1} y={43 - height} width={step - 3} height={height} rx="1.6" fill="currentColor" opacity={value ? '.65' : '.25'} />;
    }) : <>
      <path d={path + ' L140 44 L4 44 Z'} fill={'url(#' + gradient + ')'} />
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
      <circle cx={last[0]} cy={last[1]} r="2.6" fill="white" stroke="currentColor" strokeWidth="1.8" />
    </>}
  </svg>;
}

function Metric({ label, value, Icon, kind, series, onClick }) {
  return <button type="button" className={'ov-card ov-metric ov-' + kind} onClick={onClick}>
    <span className="ov-metric-title"><span className="ov-icon"><Icon size={18} strokeWidth={1.8} /></span>{label}</span>
    <span className="ov-metric-value">{value.toLocaleString()}</span>
    <MiniChart values={series} bars={kind === 'reply'} />
  </button>;
}

function binLabel({ begin, end }) {
  const last = new Date(end);
  last.setDate(last.getDate() - 1);
  return begin.getTime() === last.getTime() ? dateLabel(begin) : dateLabel(begin) + ' – ' + dateLabel(last);
}

function ActivityPulse({ bins, groupDays }) {
  const [selected, setSelected] = useState(null);
  const gradient = useId();
  const peak = Math.max(1, ...bins.map((bin) => bin.activity));
  const step = Math.max(1, Math.ceil(peak / 4));
  const ceiling = Math.max(step * 3, Math.ceil(peak / step) * step);
  const ticks = Array.from({ length: ceiling / step + 1 }, (_, index) => ceiling - index * step);
  const points = bins.map((bin, i) => [3 + i / Math.max(1, bins.length - 1) * 594, 148 - bin.activity / ceiling * 144]);
  const path = linePath(points);
  const index = selected === null ? bins.length - 1 : Math.min(selected, bins.length - 1);
  const [pointX, pointY] = points[index];
  const labels = [...new Set(Array.from({ length: Math.min(5, bins.length) }, (_, i) => Math.round(i * (bins.length - 1) / Math.max(1, Math.min(5, bins.length) - 1))))];
  const readout = binLabel(bins[index]) + ' · ' + bins[index].activity + (bins[index].activity === 1 ? ' thread' : ' threads');
  function track(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    setSelected(Math.round(fraction * (bins.length - 1)));
  }
  return <section className="ov-card ov-pulse">
    <h2>Activity pulse</h2>
    <div className="ov-chart">
      <div className="ov-yaxis" aria-hidden="true">{ticks.map(tick => <span key={tick}>{tick}</span>)}</div>
      <div className="ov-chart-right">
        <div className="ov-plot" tabIndex={0} role="slider" aria-label="Email threads per period" aria-valuemin={1} aria-valuemax={bins.length} aria-valuenow={index + 1} aria-valuetext={readout}
          onPointerMove={track} onPointerDown={track} onPointerLeave={() => setSelected(null)}
          onFocus={() => setSelected(index)} onBlur={() => setSelected(null)}
          onKeyDown={event => {
            const indices = { ArrowRight: index + 1, ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1, Home: 0, End: bins.length - 1 };
            if (Object.hasOwn(indices, event.key)) {
              event.preventDefault();
              setSelected(Math.max(0, Math.min(bins.length - 1, indices[event.key])));
            }
          }}>
          <div className="ov-grid" aria-hidden="true">{ticks.map(tick => <i key={tick} />)}</div>
          <svg viewBox="0 0 600 152" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="#51976d" stopOpacity=".23" /><stop offset="1" stopColor="#51976d" stopOpacity=".035" />
            </linearGradient></defs>
            <path d={path + ' L597 148 L3 148 Z'} fill={'url(#' + gradient + ')'} />
            <path d={path} fill="none" stroke="#2a634a" strokeWidth="2.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          <i className="ov-point" style={{ left: pointX / 6 + '%', top: pointY / 1.52 + '%' }} />
          {selected !== null && <span className="ov-tooltip">{readout}</span>}
        </div>
        <div className="ov-xaxis" aria-hidden="true">{labels.map(i => <span key={i}>{dateLabel(bins[i].begin)}</span>)}</div>
      </div>
    </div>
    <div className="ov-chart-key"><span className="ov-key-line" />Email threads<span className="ov-frequency">{groupDays === 1 ? 'Daily' : groupDays + '-day intervals'}</span></div>
  </section>;
}

function OpportunityMix({ entries, onCategory }) {
  const groups = categories.map(([label, color]) => ({ label, color, count: entries.filter(e => e.category === label).length })).filter(group => group.count);
  const circumference = 2 * Math.PI * 56;
  let offset = 0;
  return <section className="ov-card ov-mix">
    <h2>Opportunity mix</h2>
    <div className="ov-mix-body">
      <div className="ov-ring">
        <svg viewBox="0 0 140 140" aria-hidden="true">
          <circle cx="70" cy="70" r="56" stroke="#eaece6" fill="none" strokeWidth="21" />
          {groups.map(({ label, count, color }) => {
            const start = offset;
            const length = circumference * count / entries.length;
            offset += length;
            return <circle key={label} cx="70" cy="70" r="56" fill="none" stroke={color} strokeWidth="21" transform="rotate(-90 70 70)" strokeDasharray={(length - (groups.length > 1 ? 2 : 0)) + ' ' + circumference} strokeDashoffset={-start} />;
          })}
        </svg>
        <div className="ov-ring-label"><strong>{entries.length}</strong><span>{entries.length === 1 ? 'opportunity' : 'opportunities'}</span></div>
      </div>
      <div className="ov-categories">{groups.length ? groups.map(({ label, count, color }) =>
        <button key={label} type="button" onClick={() => onCategory(label)} aria-label={'View ' + count + ' ' + label.toLowerCase() + ' opportunities'}>
          <i style={{ background: color }} />{label}<strong>{count}</strong>
        </button>) : <p>No opportunities in this period.</p>}</div>
    </div>
  </section>;
}

export function Overview({entries, days, onNavigate, onCategory}) {
  const { bins, groupDays } = makeBins(entries, Number(days) || 30);
  const opportunities = entries.filter(entry => entry.opportunity);
  const replies = entries.filter(entry => entry.needsReply);
  return <div className="ov-overview">
    <section className="ov-metrics" aria-label="Inbox summary">
      <Metric label="Inbox activity" value={entries.length} Icon={Mail} kind="inbox" series={bins.map(b => b.activity)} onClick={() => onNavigate('Activity')} />
      <Metric label="Opportunities" value={opportunities.length} Icon={Sparkle} kind="opportunity" series={bins.map(b => b.opportunities)} onClick={() => onNavigate('Opportunities')} />
      <Metric label="Needs a reply" value={replies.length} Icon={MessageCircle} kind="reply" series={bins.map(b => b.replies)} onClick={() => onNavigate('Activity', 'Needs a reply')} />
    </section>
    <div className="ov-panels"><ActivityPulse key={days} bins={bins} groupDays={groupDays} /><OpportunityMix entries={opportunities} onCategory={onCategory}/></div>
  </div>;
}
