// Shared list table. Class names live in ./data-table.css.
import { useCallback, useState } from 'react';
import './data-table.css';

// A click on any of these inside a row belongs to the control, not to the row.
const INTERACTIVE = 'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"]';
const DENSITIES = [{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }];

function endsTextSelection(row) {
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed || !selection.toString()) return false;
  return row.contains(selection.anchorNode) || row.contains(selection.focusNode);
}

/**
 * columns: [{ key, header, render(row), align: 'left' | 'right', hideHeader, cardTitle }].
 * cardTitle marks the cell that heads each stacked card on narrow screens: full width, left aligned, unlabelled.
 * Do not wrap the table in anything with overflow hidden/auto/scroll: the header would stop sticking.
 * onRowClick is a pointer shortcut only, so a column must also render a real button or link that does the same.
 * Mark that control data-row-primary and a row click focuses it first, so a drawer can hand focus back to it.
 */
export function DataTable({ label, columns, rows, rowKey = row => row.id, onRowClick, selectedKey, density = 'comfortable', className }) {
  const selected = selectedKey === undefined || selectedKey === null ? null : String(selectedKey);

  function rowClick(event, row) {
    const line = event.currentTarget;
    if (event.defaultPrevented || !line.contains(event.target)) return;
    const control = event.target.closest(INTERACTIVE);
    if (control && line.contains(control)) return;
    if (endsTextSelection(line)) return;
    line.querySelector('[data-row-primary]')?.focus({ preventScroll: true });
    onRowClick(row);
  }

  return <table className={['ui-table', density === 'compact' && 'is-compact', onRowClick && 'is-clickable', className].filter(Boolean).join(' ')} aria-label={label}>
    <thead>
      <tr>{columns.map(column => <th key={column.key} scope="col" className={column.align === 'right' ? 'is-right' : undefined}>
        {column.hideHeader ? <span className="ui-sr-only">{column.header}</span> : column.header}
      </th>)}</tr>
    </thead>
    <tbody>{rows.map(row => {
      const key = rowKey(row);
      const isSelected = selected !== null && String(key) === selected;
      return <tr key={key} className={isSelected ? 'is-selected' : undefined} aria-current={isSelected ? 'true' : undefined}
        onClick={onRowClick ? event => rowClick(event, row) : undefined}>
        {columns.map(column => {
          const content = column.render(row);
          const empty = content === null || content === undefined || content === false || content === '';
          // An empty cell stays truly empty so the stacked card layout can leave it out.
          return <td key={column.key} className={[column.align === 'right' && 'is-right', column.cardTitle && 'is-card-title'].filter(Boolean).join(' ') || undefined}
            data-label={column.hideHeader ? undefined : column.header}>{empty ? null : <div className="ui-table-cell">{content}</div>}</td>;
        })}
      </tr>;
    })}</tbody>
  </table>;
}

/** The remembered row density. Works, without remembering, when localStorage is unavailable. */
export function useDensity(storageKey = 'ici.table-density') {
  const [density, setDensity] = useState(() => {
    try { return window.localStorage.getItem(storageKey) === 'compact' ? 'compact' : 'comfortable'; } catch { return 'comfortable'; }
  });
  const change = useCallback(next => {
    setDensity(next);
    try { window.localStorage.setItem(storageKey, next); } catch { /* Storage is blocked or full: the choice lasts for this visit. */ }
  }, [storageKey]);
  return [density, change];
}

export function DensityToggle({ density, onChange }) {
  return <div className="ui-density" role="group" aria-label="Row density">
    {DENSITIES.map(item => <button key={item.value} type="button" aria-pressed={density === item.value} onClick={() => onChange(item.value)}>{item.label}</button>)}
  </div>;
}
