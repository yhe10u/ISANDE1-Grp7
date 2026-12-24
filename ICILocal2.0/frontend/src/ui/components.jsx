import { useCallback, useEffect, useId, useRef, useState } from 'react';

// Shared ICI Local 2.0 components (ICI2-96). Class names live in ./ui.css.
const cx = (...parts) => parts.filter(Boolean).join(' ');

/** Dot plus word. The word is always visible so state never relies on colour alone. */
export function StatusChip({ tone = 'neutral', children, ...rest }) {
  return <span className={cx('ui-chip', `ui-chip-${tone}`)} {...rest}><span className="ui-chip-dot" aria-hidden="true" />{children}</span>;
}

export function Button({ variant = 'primary', type = 'button', className, ...rest }) {
  return <button type={type} className={cx('ui-btn', `ui-btn-${variant}`, className)} {...rest} />;
}

/** Toggle filter with an optional count; exposes pressed state to assistive tech. */
export function FilterChip({ selected = false, count, children, className, ...rest }) {
  return <button type="button" aria-pressed={selected} className={cx('ui-filter', selected && 'is-selected', className)} {...rest}>
    <span>{children}</span>{count !== undefined && count !== null && <span className="ui-filter-count">{count}</span>}
  </button>;
}

export function StatTile({ label, value, hint, tone }) {
  return <div className={cx('ui-stat', tone && `ui-stat-${tone}`)}>
    <div className="ui-stat-label">{label}</div>
    <div className="ui-stat-value">{value}</div>
    {hint && <div className="ui-stat-hint">{hint}</div>}
  </div>;
}

export function ProgressMeter({ value, max = 100, label, valueText }) {
  const safeMax = max > 0 ? max : 1;
  const clamped = Math.min(Math.max(value, 0), safeMax);
  const text = valueText ?? `${value} / ${max}`;
  return <div className="ui-meter">
    <div className="ui-meter-head"><span>{label}</span><b>{text}</b></div>
    <div className="ui-meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={safeMax} aria-valuenow={clamped} aria-valuetext={text}>
      <div className="ui-meter-fill" style={{ width: `${(clamped / safeMax) * 100}%` }} />
    </div>
  </div>;
}

/** A native select drawn as a filter chip. An empty value means "not filtering"; onChange receives the new value. */
export function FilterSelect({ label, value, onChange, options, allLabel = 'All', className, ...rest }) {
  const id = useId();
  const select = useRef(null);
  const active = value !== '';
  return <div className={cx('ui-select-chip', active && 'is-active', className)}>
    <label htmlFor={id}>{label}</label>
    <select {...rest} ref={select} id={id} value={value} onChange={event => onChange(event.target.value)}>
      <option value="">{allLabel}</option>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    {/* The button goes away once cleared, so focus moves to the select first. */}
    {active && <button type="button" aria-label={`Clear ${label} filter`} onClick={() => { select.current?.focus(); onChange(''); }}><span aria-hidden="true">×</span></button>}
  </div>;
}

/** Tabs with arrow, Home and End keys; selection follows focus. Pair each tab with a TabPanel of the same idBase and id. */
export function TabList({ label, tabs, value, onChange, idBase, className }) {
  function onKeyDown(event) {
    const buttons = [...event.currentTarget.querySelectorAll('[role="tab"]')];
    const from = buttons.indexOf(event.target);
    const to = { ArrowRight: from + 1, ArrowLeft: from - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (from < 0 || to === undefined) return;
    event.preventDefault();
    const index = (to + tabs.length) % tabs.length;
    buttons[index].focus();
    onChange(tabs[index].id);
  }
  return <div className={cx('ui-tabs', className)} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
    {tabs.map(tab => <button key={tab.id} type="button" role="tab" id={`${idBase}-tab-${tab.id}`} aria-controls={`${idBase}-panel-${tab.id}`}
      aria-selected={value === tab.id} tabIndex={value === tab.id ? 0 : -1} className={cx('ui-tab', value === tab.id && 'is-selected')}
      onClick={() => onChange(tab.id)}>{tab.label}</button>)}
  </div>;
}

/** Stays in the document when inactive (hidden), so the caller decides whether its children stay mounted. */
export function TabPanel({ idBase, id, active, children, className }) {
  return <div role="tabpanel" id={`${idBase}-panel-${id}`} aria-labelledby={`${idBase}-tab-${id}`} hidden={!active} tabIndex={0} className={className}>{children}</div>;
}

// Modal behaviour shared by Dialog and Drawer: native <dialog> gives the focus trap and Escape.
function useModal(open, onClose) {
  const ref = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || !open) return undefined;
    trigger.current = document.activeElement;
    if (typeof node.showModal === 'function') { if (!node.open) node.showModal(); } else node.setAttribute('open', '');
    return () => {
      if (typeof node.close === 'function') { if (node.open) node.close(); } else node.removeAttribute('open');
      if (trigger.current instanceof HTMLElement && trigger.current.isConnected) trigger.current.focus();
    };
  }, [open]);
  const onCancel = useCallback(event => { event.preventDefault(); onClose?.(); }, [onClose]);
  return { ref, onCancel };
}

/** Confirmation dialog. Backdrop clicks do not dismiss it: confirmations must be answered. */
export function Dialog({ open, onClose, title, children, actions, tone }) {
  const titleId = useId();
  const { ref, onCancel } = useModal(open, onClose);
  if (!open) return null;
  return <dialog ref={ref} className={cx('ui-dialog', tone && `ui-dialog-${tone}`)} aria-labelledby={titleId} onCancel={onCancel}>
    <h2 id={titleId} className="ui-dialog-title">{title}</h2>
    <div className="ui-dialog-body">{children}</div>
    {actions && <div className="ui-dialog-actions">{actions}</div>}
  </dialog>;
}

/** Side drawer for looking at a record without leaving the page. Backdrop click and Escape close it. */
export function Drawer({ open, onClose, title, subtitle, children, footer, className }) {
  const titleId = useId();
  const { ref, onCancel } = useModal(open, onClose);
  if (!open) return null;
  return <dialog ref={ref} className={cx('ui-drawer', className)} aria-labelledby={titleId} onCancel={onCancel} onClick={event => { if (event.target === ref.current) onClose?.(); }}>
    <div className="ui-drawer-panel">
      <header className="ui-drawer-head"><div><h2 id={titleId}>{title}</h2>{subtitle && <p className="ui-drawer-sub">{subtitle}</p>}</div><button type="button" className="ui-icon-btn" aria-label="Close" onClick={onClose}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></header>
      <div className="ui-drawer-body">{children}</div>
      {footer && <footer className="ui-drawer-foot">{footer}</footer>}
    </div>
  </dialog>;
}

/** Small anchored panel. Opens from its own button; Escape or an outside click closes it and focus returns to the button. */
export function Popover({ label, children, align = 'start', className }) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef(null);
  const button = useRef(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = event => { if (!wrapper.current?.contains(event.target)) setOpen(false); };
    // preventDefault keeps Escape from also closing a Drawer or Dialog that contains the popover.
    // Inside a hidden tab panel there is nothing to see, so Escape is left to whatever contains it.
    const onKey = event => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      if (wrapper.current?.closest('[hidden]')) return;
      event.preventDefault();
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return <div className={cx('ui-popover', className)} ref={wrapper}>
    <button type="button" ref={button} className="ui-btn ui-btn-secondary" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}>{label}</button>
    {open && <div id={panelId} className={cx('ui-popover-panel', `ui-popover-${align}`)} role="group" aria-label={typeof label === 'string' ? label : undefined}>{children}</div>}
  </div>;
}
