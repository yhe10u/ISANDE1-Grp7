import { useEffect, useMemo, useState } from 'react';
import { Failure, Pager } from '../EnrollmentWorkspace.jsx';
import { StatTile, StatusChip } from '../ui/components.jsx';
import { emptyRosterFilters, exportRoster, loadRoster, loadRosterChoices, voucherGroups } from './cashierApi.js';
import '../academic/academic-screens.css';
import '../academic/records-screens.css';

const groupLabel = { QVR: 'QVR', ESC: 'ESC', ALS: 'ALS', OTHER: 'Other vouchers', UNCLASSIFIED: 'Unclassified' };
const groupTone = { QVR: 'info', ESC: 'info', ALS: 'info', OTHER: 'neutral', UNCLASSIFIED: 'attention' };

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** One [id, label] choice for each different id in the rows. */
const choicesOf = (rows, key, label) => [...new Map(rows.filter(row => row[key]).map(row => [String(row[key]), label(row)]))];

export default function CashierRoster() {
  const [draft, setDraft] = useState(emptyRosterFilters);
  const [applied, setApplied] = useState(emptyRosterFilters);
  const [page, setPage] = useState(0);
  const [roster, setRoster] = useState({ status: 'loading', data: null, error: '' });
  // The cashier role has no access to the shared report filter catalog, so these rows come from the roster's own list.
  const [choices, setChoices] = useState([]);
  const [choicesError, setChoicesError] = useState('');
  const [codes, setCodes] = useState([]);
  const [revision, setRevision] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState({ error: '', done: '' });

  useEffect(() => {
    let active = true;
    setChoicesError('');
    loadRosterChoices().then(data => {
      if (active) setChoices(data?.items ?? []);
    }).catch(failure => {
      if (active) setChoicesError(failure?.message || 'The filter choices could not be loaded.');
    });
    return () => { active = false; };
  }, [revision]);

  useEffect(() => {
    const controller = new AbortController();
    setRoster(current => ({ ...current, status: 'loading', error: '' }));
    loadRoster(applied, page, { signal: controller.signal }).then(data => {
      setRoster({ status: 'ready', data, error: '' });
      setCodes(current => [...new Set([...current, ...(data?.vouchers ?? []).map(item => item.voucher)])]);
    }).catch(failure => {
      if (failure?.name === 'AbortError') return;
      setRoster({ status: 'error', data: null, error: failure?.message || 'The roster could not be loaded.' });
    });
    return () => controller.abort();
  }, [applied, page, revision]);

  // Campuses share terms, so the choices are narrowed by row and not by one campus for each term.
  const { campuses, terms, sections } = useMemo(() => {
    const inCampus = choices.filter(row => !draft.campusId || String(row.campusId) === draft.campusId);
    const inTerm = inCampus.filter(row => !draft.termId || String(row.termId) === draft.termId);
    return {
      campuses: choicesOf(choices, 'campusId', row => row.campus),
      terms: choicesOf(inCampus, 'termId', row => `${row.academicYear}, ${row.term}`),
      sections: choicesOf(inTerm, 'sectionId', row => row.section),
    };
  }, [choices, draft.campusId, draft.termId]);
  const voucherChoices = useMemo(() => {
    const fixed = ['QVR', 'ESC', 'ALS'];
    const others = codes.filter(code => !fixed.includes(code) && code !== 'UNCLASSIFIED').sort();
    return [...fixed, ...others, 'UNCLASSIFIED'];
  }, [codes]);

  function set(key, value) {
    setDraft(current => {
      const next = { ...current, [key]: value };
      if (key === 'campusId') { next.termId = ''; next.sectionId = ''; }
      if (key === 'termId') next.sectionId = '';
      return next;
    });
  }
  function apply(event) {
    event.preventDefault();
    setApplied(draft);
    setPage(0);
    setExportNote({ error: '', done: '' });
  }
  function reset() {
    setDraft(emptyRosterFilters);
    setApplied(emptyRosterFilters);
    setPage(0);
    setExportNote({ error: '', done: '' });
  }
  async function exportCsv() {
    setExporting(true);
    setExportNote({ error: '', done: '' });
    try {
      const name = await exportRoster(applied);
      setExportNote({ error: '', done: `Downloaded ${name}.` });
    } catch (failure) {
      setExportNote({ error: failure.message, done: '' });
    } finally {
      setExporting(false);
    }
  }

  const data = roster.data;
  const rows = data?.items ?? [];
  const groups = data?.voucherGroups ?? {};
  return <div className="enrollment-workspace ac-screen rs-screen">
    <header className="page-heading">
      <p className="eyebrow">Cashiering reference</p>
      <h1>Enrolled Student Reference</h1>
      <p>Confirmed enrollments grouped by voucher, for billing reference. This roster is read-only.</p>
    </header>

    <form className="panel" aria-label="Roster filters" onSubmit={apply}>
      <div className="ac-filters">
        <label>Campus<select value={draft.campusId} onChange={event => set('campusId', event.target.value)}>
          <option value="">All campuses</option>
          {campuses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>Term<select value={draft.termId} onChange={event => set('termId', event.target.value)}>
          <option value="">All terms</option>
          {terms.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>Section<select value={draft.sectionId} onChange={event => set('sectionId', event.target.value)}>
          <option value="">All sections</option>
          {sections.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>Voucher type<select value={draft.voucher} onChange={event => set('voucher', event.target.value)}>
          <option value="">All vouchers</option>
          {voucherChoices.map(code => <option key={code} value={code}>{code === 'UNCLASSIFIED' ? 'Unclassified' : code}</option>)}
        </select></label>
        <div className="ac-filter-actions">
          <button type="submit" className="ui-btn ui-btn-primary">Apply filters</button>
          <button type="button" className="ui-btn ui-btn-secondary" onClick={reset}>Reset</button>
        </div>
      </div>
    </form>

    <Failure error={roster.error || choicesError} reload={() => setRevision(value => value + 1)} />
    {roster.status === 'loading' && <p role="status">Loading roster…</p>}
    {data && <>
      <div className="ac-stats rs-stats-6" aria-label="Voucher counts">
        <StatTile label="Total confirmed" value={data.total ?? 0} />
        {voucherGroups.map(group => <StatTile key={group} label={groupLabel[group]} value={groups[group] ?? 0} />)}
      </div>
      <section className="panel" aria-labelledby="roster-title">
        <div className="ac-report-head">
          <div><h2 id="roster-title">Roster</h2>{data.asOf && <p className="ac-muted rs-flush">As of {formatTime(data.asOf)}</p>}</div>
          <div className="ac-filter-actions">
            <button type="button" className="ui-btn ui-btn-secondary" disabled={exporting} onClick={exportCsv}>{exporting ? 'Preparing CSV…' : 'Export CSV'}</button>
          </div>
        </div>
        {exportNote.error && <div className="notice notice-error" role="alert">{exportNote.error}</div>}
        {exportNote.done && <p className="notice" role="status">{exportNote.done}</p>}
        {rows.length === 0
          ? <div className="empty-state"><h3>No confirmed enrollments match these filters</h3><p>Try widening the filters, or reset them.</p></div>
          : <>
            <div className="setup-table-wrap">
              <table className="ac-table">
                <thead><tr><th scope="col">Student</th><th scope="col">Campus and term</th><th scope="col">Class</th><th scope="col">Voucher</th><th scope="col">Confirmed</th></tr></thead>
                <tbody>{rows.map(row => <tr key={row.enrollmentId}>
                  <td data-label="Student"><strong>{row.name}</strong><small>{row.studentNumber}</small></td>
                  <td data-label="Campus and term"><strong>{row.campus}</strong><small>{row.academicYear} · {row.term}</small></td>
                  <td data-label="Class"><strong>{row.gradeLevel || '—'}{row.section ? ` · ${row.section}` : ''}</strong><small>{row.program}</small></td>
                  <td data-label="Voucher"><StatusChip tone={groupTone[row.voucherGroup] ?? 'neutral'}>{row.voucher === 'UNCLASSIFIED' ? 'Unclassified' : row.voucher}</StatusChip></td>
                  <td data-label="Confirmed">{formatTime(row.confirmedAt)}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <div className="ac-pager"><Pager page={page} total={data.total ?? 0} onChange={setPage} disabled={roster.status === 'loading'} /></div>
          </>}
      </section>
    </>}
  </div>;
}
