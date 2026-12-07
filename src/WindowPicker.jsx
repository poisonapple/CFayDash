import React, { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, Check, ChevronDown } from 'lucide-react';
import { customWindow, dateInputValue, presetWindow } from './dateWindow.js';
import './window-picker.css';

const presets = [7, 30, 90];
const formatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function windowLabel(range) {
  if (range.days) return `Last ${range.days} days`;
  const start = new Date(range.startMs);
  const end = new Date(range.endMs - 1);
  return formatter.formatRange ? formatter.formatRange(start, end) : `${formatter.format(start)} – ${formatter.format(end)}`;
}

export default function WindowPicker({ range, onChange }) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [error, setError] = useState('');
  const wrapper = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const outside = event => {
      if (!wrapper.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function toggle() {
    if (!open) {
      setStart(dateInputValue(range.startMs));
      setEnd(dateInputValue(range.endMs - 1));
      setError('');
    }
    setOpen(!open);
  }

  function closeAndFocus() {
    setOpen(false);
    trigger.current?.focus();
  }

  function select(next) {
    onChange(next);
    closeAndFocus();
  }

  function apply(event) {
    event.preventDefault();
    let next;
    try {
      next = customWindow(start, end);
    } catch (failure) {
      setError(failure.message);
      return;
    }
    select(next);
  }

  return <div className="window-picker" ref={wrapper}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.preventDefault();
        closeAndFocus();
      }
    }}>
    <button type="button" ref={trigger} className="window-trigger"
      aria-expanded={open} aria-controls={panelId} aria-label={'Date range, ' + windowLabel(range)} onClick={toggle}>
      <CalendarDays size={16} aria-hidden="true"/><span>{windowLabel(range)}</span><ChevronDown size={14} aria-hidden="true"/>
    </button>
    {open && <div className="window-panel" id={panelId}>
      <div className="window-presets" role="group" aria-label="Preset date ranges">
        {presets.map(days => <button type="button" key={days} aria-pressed={range.days === days}
          onClick={() => select(presetWindow(days))}>
          Last {days} days {range.days === days && <Check size={15} aria-hidden="true"/>}
        </button>)}
      </div>
      <form className="window-custom" onSubmit={apply}>
        <fieldset>
          <legend>Custom date range</legend>
          <label>Start date<input type="date" required value={start}
            onChange={event => { setStart(event.target.value); setError(''); }}/></label>
          <label>End date<input type="date" required value={end} min={start || undefined}
            onChange={event => { setEnd(event.target.value); setError(''); }}/></label>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="button-primary">Apply dates</button>
      </form>
    </div>}
  </div>;
}
