import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { DataTable, DensityToggle, useDensity } from '../ui/DataTable.jsx';
import { FilterSelect, TabList, TabPanel } from '../ui/components.jsx';

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.getSelection().removeAllRanges(); window.localStorage.clear(); });

const rows = [{ id: 1, name: 'Santos, Ana', updated: 'Today' }, { id: 2, name: 'Cruz, Ben', updated: 'Yesterday' }];

function table({ onRowClick = vi.fn(), onPrimary = vi.fn(), ...props } = {}) {
  const columns = [
    { key: 'name', header: 'Applicant', cardTitle: true, render: row => <><button type="button" data-row-primary onClick={() => onPrimary(row)}>{row.name}</button><span>Line of {row.id}</span></> },
    { key: 'controls', header: 'Controls', render: row => <><a href="#record">Record {row.id}</a><label>Pick {row.id}<input type="checkbox" /></label><select aria-label={`Kind ${row.id}`}><option>One</option></select></> },
    { key: 'updated', header: 'Updated', align: 'right', render: row => row.updated },
    { key: 'next', header: 'Next step', hideHeader: true, render: row => (row.id === 1 ? <a href="#next">Review</a> : null) },
  ];
  const view = render(<DataTable label="Applicants" columns={columns} rows={rows} onRowClick={onRowClick} {...props} />);
  return { ...view, onRowClick, onPrimary };
}
const bodyRow = index => screen.getAllByRole('row')[index + 1];

describe('DataTable', () => {
  it('renders a named table with column headers, including a visually hidden one', () => {
    table();
    expect(screen.getByRole('table', { name: 'Applicants' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Applicant', 'Controls', 'Updated', 'Next step']);
    expect(screen.getByText('Next step')).toHaveClass('ui-sr-only');
  });

  it('labels cells for the card layout, right aligns, and leaves empty cells empty', () => {
    table();
    const cells = within(bodyRow(1)).getAllByRole('cell');
    expect(cells[0]).toHaveAttribute('data-label', 'Applicant');
    expect(cells[0]).toHaveClass('is-card-title');
    expect(cells[2]).toHaveClass('is-right');
    expect(screen.getByRole('columnheader', { name: 'Updated' })).toHaveClass('is-right');
    expect(cells[3]).not.toHaveAttribute('data-label');
    expect(cells[3]).toBeEmptyDOMElement();
  });

  it('opens a row from a plain click and focuses its primary control first', () => {
    const onRowClick = vi.fn(() => expect(screen.getByRole('button', { name: 'Santos, Ana' })).toHaveFocus());
    table({ onRowClick });
    fireEvent.click(screen.getByText('Line of 1'));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledWith(rows[0]);
  });

  it('leaves clicks on controls inside a row to the control', () => {
    const { onRowClick, onPrimary } = table();
    fireEvent.click(screen.getByRole('button', { name: 'Santos, Ana' }));
    fireEvent.click(screen.getByRole('link', { name: 'Record 1' }));
    fireEvent.click(screen.getByRole('link', { name: 'Review' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pick 1' }));
    fireEvent.click(screen.getByText('Pick 1'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Kind 1' }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('ignores the click that ends a text selection in the row, but not one elsewhere', () => {
    const { onRowClick } = table();
    const range = document.createRange();
    range.selectNodeContents(screen.getByText('Line of 1'));
    window.getSelection().addRange(range);
    fireEvent.click(screen.getByText('Line of 1'));
    expect(onRowClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Line of 2'));
    expect(onRowClick).toHaveBeenCalledWith(rows[1]);
  });

  it('marks the selected row, matching a key read from the URL, without making rows controls', () => {
    table({ selectedKey: '2' });
    expect(bodyRow(1)).toHaveAttribute('aria-current', 'true');
    expect(bodyRow(1)).toHaveClass('is-selected');
    expect(bodyRow(0)).not.toHaveAttribute('aria-current');
    expect(bodyRow(0)).not.toHaveAttribute('tabindex');
    expect(bodyRow(0)).not.toHaveAttribute('role');
  });
});

describe('density', () => {
  function Harness() {
    const [density, setDensity] = useDensity();
    return <><DensityToggle density={density} onChange={setDensity} /><DataTable label="Applicants" density={density} rows={rows} columns={[{ key: 'name', header: 'Name', render: row => row.name }]} /></>;
  }

  it('switches the table and remembers the choice', () => {
    const view = render(<Harness />);
    expect(screen.getByRole('button', { name: 'Comfortable' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(screen.getByRole('table')).toHaveClass('is-compact');
    view.unmount();
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'Compact' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('still works when localStorage cannot be used', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
    const { result } = renderHook(() => useDensity());
    expect(result.current[0]).toBe('comfortable');
    act(() => result.current[1]('compact'));
    expect(result.current[0]).toBe('compact');
  });
});

describe('FilterSelect', () => {
  function Harness({ onChange }) {
    const [value, setValue] = useState('');
    return <FilterSelect label="Voucher" value={value} options={[{ value: 'pending', label: 'Pending' }]} onChange={next => { setValue(next); onChange(next); }} />;
  }

  it('is a labelled select that is marked and clearable only while active', () => {
    const onChange = vi.fn();
    const { container } = render(<Harness onChange={onChange} />);
    const select = screen.getByLabelText('Voucher');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'pending' } });
    expect(onChange).toHaveBeenLastCalledWith('pending');
    expect(container.firstChild).toHaveClass('is-active');
    fireEvent.click(screen.getByRole('button', { name: 'Clear Voucher filter' }));
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(select).toHaveFocus();
    expect(container.firstChild).not.toHaveClass('is-active');
  });
});

describe('TabList', () => {
  const tabs = [{ id: 'summary', label: 'Summary' }, { id: 'requirements', label: 'Requirements' }];
  function Harness() {
    const [value, setValue] = useState('summary');
    return <><TabList label="Applicant sections" idBase="drawer" tabs={tabs} value={value} onChange={setValue} />
      {tabs.map(tab => <TabPanel key={tab.id} idBase="drawer" id={tab.id} active={value === tab.id}>{tab.label} body</TabPanel>)}</>;
  }
  const tab = name => screen.getByRole('tab', { name });

  it('links tabs to panels and keeps one tab stop', () => {
    render(<Harness />);
    expect(screen.getByRole('tablist', { name: 'Applicant sections' })).toBeInTheDocument();
    expect(tab('Summary')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Requirements')).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: 'Summary' })).toHaveTextContent('Summary body');
    fireEvent.click(tab('Requirements'));
    expect(screen.getByRole('tabpanel', { name: 'Requirements' })).toHaveTextContent('Requirements body');
    expect(tab('Requirements')).toHaveAttribute('tabindex', '0');
  });

  it('moves selection and focus with arrow, Home and End keys, wrapping at the ends', () => {
    render(<Harness />);
    for (const [key, from, to] of [['ArrowRight', 'Summary', 'Requirements'], ['ArrowRight', 'Requirements', 'Summary'], ['ArrowLeft', 'Summary', 'Requirements'], ['Home', 'Requirements', 'Summary'], ['End', 'Summary', 'Requirements']]) {
      fireEvent.keyDown(tab(from), { key });
      expect(tab(to)).toHaveFocus();
      expect(tab(to)).toHaveAttribute('aria-selected', 'true');
    }
  });
});
