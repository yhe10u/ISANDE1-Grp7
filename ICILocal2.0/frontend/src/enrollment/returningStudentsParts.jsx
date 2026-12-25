// Small pieces shared by the two tabs of Returning Students.
import { useId } from 'react';

export const PAGE_SIZE = 50;

export const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
export const termName = term => (term.academicYear ? `${term.academicYear}, ${term.name}` : term.name);
export const students = count => (count === 1 ? '1 student' : `${count} students`);

export function Choice({ label, value, onChange, disabled, children }) {
  const id = useId();
  return <div className="ret-choice"><label htmlFor={id}>{label}</label><select id={id} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{children}</select></div>;
}
export const options = (rows, name = row => row.name) => rows.map(row => <option key={row.id} value={row.id}>{name(row)}</option>);

/** The tick box column. A row that cannot be ticked shows no box. */
export const tickColumn = ({ ticked, toggle, canTick, keyOf, nameOf = row => row.name, disabled }) => ({
  key: 'tick', header: 'Choose', hideHeader: true,
  render: row => canTick(row) && <label className="ret-tick"><input type="checkbox" checked={ticked.has(keyOf(row))} disabled={disabled}
    onChange={() => toggle(keyOf(row))} /><span className="ui-sr-only">Choose {nameOf(row)}</span></label>,
});

export function toggled(set, key) {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function SelectAll({ rows, ticked, setTicked, keyOf, disabled, children }) {
  const all = rows.length > 0 && rows.every(row => ticked.has(keyOf(row)));
  function change() {
    const next = new Set(ticked);
    for (const row of rows) if (all) next.delete(keyOf(row)); else next.add(keyOf(row));
    setTicked(next);
  }
  return <label className="ret-all"><input type="checkbox" checked={all} disabled={disabled || !rows.length} onChange={change} />{children}</label>;
}
