// One list of applicants with a drawer, replacing the Enrollment Queue, Evaluate Applications and Requirements screens.
// The open applicant, drawer tab, status and documents filter live in the URL so links and redirects can set them.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Failure, Pager, useDebouncedValue, useResource } from '../EnrollmentWorkspace.jsx';
import { DataTable, DensityToggle, useDensity } from '../ui/DataTable.jsx';
import { FilterSelect, StatusChip } from '../ui/components.jsx';
import ApplicantDrawer from './ApplicantDrawer.jsx';
import { lastUpdated, relativeDay } from './applicantDates.js';
import { applicationStatusTone, formatVoucherTag, queueApplicant, referenceData as adaptReference, statusLabel, VOUCHER_STATUS_OPTIONS } from './enrollmentApi.js';
import { nextStep } from './EnrollmentScreens.jsx';
import './applicants.css';

// Each tab is a status filter. Its count is the directory total for the chosen campus and term (ICI2-97).
const statusTabs = [
  { key: '', label: 'All' },
  { key: 'submitted', label: 'Needs review' },
  { key: 'pre_enlisted', label: 'Pre-enlisted' },
  { key: 'enrolled', label: 'Enrolled' },
  { key: 'duplicate_flag', label: 'Duplicates' },
];
const otherStatuses = ['under_review', 'rejected', 'withdrawn'];
const documentOptions = ['Open', 'Complete', 'Incomplete', 'Pending'];
const correctionChips = { waiting: ['info', 'Waiting for applicant'], corrected: ['attention', 'Corrected by applicant'] };
const noReference = { campuses: [], terms: [], specializations: [] };
// Marks a history entry pushed by opening the drawer here, so closing can step back instead of duplicating the list.
const fromList = { fromList: true };

function DocumentsMeter({ applicant }) {
  const total = Number(applicant.requirementsMandatory);
  const done = Number(applicant.requirementsSubmitted);
  // Older servers send only the overall status; show it as text rather than invent a fraction.
  if (!Number.isFinite(total) || !Number.isFinite(done) || total <= 0) return applicant.requirements || '—';
  return <span className="ap-docs">
    <span className="ap-docs-track" role="meter" aria-label={`Documents for ${applicant.firstName} ${applicant.lastName}`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-valuetext={`${done} of ${total} documents`}>
      <span className={done >= total ? 'ap-docs-fill is-complete' : 'ap-docs-fill'} style={{ width: `${Math.min(done / total, 1) * 100}%` }} />
    </span>
    <span className="ap-docs-text" aria-hidden="true">{done} of {total}</span>
  </span>;
}

export default function ApplicantsScreen() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const rawStatus = params.get('status') ?? '';
  const status = statusTabs.some(tab => tab.key === rawStatus) || otherStatuses.includes(rawStatus) ? rawStatus : '';
  const rawDocuments = params.get('requirements')?.toLowerCase();
  const documents = documentOptions.find(option => option.toLowerCase() === rawDocuments) ?? '';
  const rawId = params.get('applicationId') ?? '';
  const selected = /^\d+$/.test(rawId) ? rawId : null;
  const drawerTab = ['requirements', 'corrections'].includes(params.get('tab')) ? params.get('tab') : 'summary';

  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [campus, setCampus] = useState('');
  const [program, setProgram] = useState('');
  const [voucher, setVoucher] = useState('');
  const [density, setDensity] = useDensity();

  // Any filter change, including one that arrives through the URL, goes back to the first page.
  const [page, setPage] = useState(0);
  const filterKey = JSON.stringify([search, status, documents, term, campus, program, voucher]);
  const [pagedFor, setPagedFor] = useState(filterKey);
  if (pagedFor !== filterKey) { setPagedFor(filterKey); setPage(0); }

  const reference = useResource('/api/intake/reference-data');
  const referenceData = adaptReference(reference.data) ?? noReference;
  const effectiveSearch = useDebouncedValue(search);
  const query = new URLSearchParams({ page: String(page), size: '25', search: effectiveSearch, status, campusId: campus, termId: term, programId: program });
  if (documents) query.set('requirementsStatus', documents);
  if (voucher) query.set('voucherStatus', voucher);
  const directory = useResource(`/api/enrollment/applications?${query}`, { snapshot: true });
  const rows = (directory.data?.items ?? []).map(queueApplicant);
  // statusTabs is constant, so these hooks always run in the same order.
  const counts = statusTabs.map(tab => useResource(`/api/enrollment/applications?${new URLSearchParams({ page: '0', size: '1', status: tab.key, campusId: campus, termId: term })}`));

  function withParams(changes) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value); else next.delete(key);
    }
    return next;
  }
  const filterBy = changes => setParams(withParams(changes), { replace: true });
  const openDrawer = (id, tab) => setParams(withParams({ applicationId: String(id), tab }), { state: fromList });
  const closing = useRef(false);
  function closeDrawer() {
    // A deep link, redirect or notification has no list entry of ours behind it.
    if (!location.state?.fromList) { setParams(withParams({ applicationId: null, tab: null }), { replace: true }); return; }
    // A second Escape can arrive before the history step lands; stepping back twice would leave the screen.
    if (closing.current) return;
    closing.current = true;
    navigate(-1);
  }
  const filtering = Boolean(search || status || documents || term || campus || program || voucher);
  const searchInput = useRef(null);
  function clearFilters() {
    setSearch(''); setTerm(''); setCampus(''); setProgram(''); setVoucher('');
    filterBy({ status: null, requirements: null });
    // The button goes away with the filters.
    searchInput.current?.focus();
  }

  // The drawer returns focus to its opener. When there is none (a deep link) or a reload has removed it,
  // fall back to the applicant's name button, then to search.
  const opened = useRef(null);
  const [returnTo, setReturnTo] = useState(null);
  useEffect(() => {
    if (selected) { opened.current = selected; setReturnTo(null); return; }
    closing.current = false;
    if (opened.current) { setReturnTo(opened.current); opened.current = null; }
  }, [selected]);
  useEffect(() => {
    if (!returnTo) return;
    if (!document.activeElement || document.activeElement === document.body) {
      const button = document.querySelector(`[data-open-application="${returnTo}"]`);
      (button ?? (directory.loading ? null : searchInput.current))?.focus();
    }
    // Stay watchful until the reload finishes: it may still take the focused row away.
    if (!directory.loading) setReturnTo(null);
  }, [returnTo, directory.loading, directory.data]);

  const columns = [
    {
      key: 'applicant', header: 'Applicant', cardTitle: true, render: applicant => <>
        <button type="button" className="ui-table-primary" data-row-primary data-open-application={applicant.id}
          onClick={event => { event.currentTarget.focus(); openDrawer(applicant.id, 'summary'); }}>{applicant.lastName}, {applicant.firstName}</button>
        <span className="ui-table-sub">{[applicant.strand, applicant.campus, applicant.lrn ? `LRN ${applicant.lrn}` : 'No LRN'].filter(Boolean).join(', ')}</span>
      </>,
    },
    { key: 'documents', header: 'Documents', render: applicant => <DocumentsMeter applicant={applicant} /> },
    {
      key: 'voucher', header: 'Voucher', render: applicant => {
        const tag = formatVoucherTag(applicant.voucher, applicant.voucherStatus);
        return tag ? <span className="ap-voucher"><StatusChip tone={tag.tone}>{tag.label}</StatusChip></span> : '—';
      },
    },
    { key: 'status', header: 'Status', render: applicant => {
      const [tone, text] = correctionChips[applicant.correction] ?? [];
      return <div className="ap-status">
        <StatusChip tone={applicationStatusTone(applicant.statusCode)}>{applicant.status}</StatusChip>
        {text && <StatusChip tone={tone}>{text}</StatusChip>}
      </div>;
    } },
    { key: 'updated', header: 'Updated', align: 'right', render: applicant => relativeDay(lastUpdated(applicant)) },
    {
      key: 'next', header: 'Next step', render: applicant => {
        const step = nextStep(applicant);
        if (step === 'View record') return null;
        const to = step === 'Open checklist'
          ? { pathname: '/enrollment/queue', search: `?${withParams({ applicationId: String(applicant.id), tab: 'requirements' })}` }
          : `/enrollment/applicants/${applicant.id}`;
        // Safari does not focus a clicked link, and the drawer needs to know where to send focus back.
        return <Link className="ui-table-link" to={to} state={step === 'Open checklist' ? fromList : undefined} aria-label={`${step}: ${applicant.firstName} ${applicant.lastName}`}
          onClick={event => event.currentTarget.focus()}>{step}</Link>;
      },
    },
  ];

  return <div className="ap-screen">
    <header className="ap-header">
      <h1>Applicants</h1>
      <Link className="ui-btn ui-btn-primary" to="/enrollment/intake">New applicant</Link>
    </header>
    <Failure error={reference.error} reload={reference.reload} />

    <div className="ui-tabs" role="group" aria-label="Filter by application status">
      {statusTabs.map((tab, index) => <button key={tab.label} type="button" className={status === tab.key ? 'ui-tab is-selected' : 'ui-tab'} aria-pressed={status === tab.key}
        onClick={() => filterBy({ status: tab.key })}>
        {tab.label} <span className="ui-tab-count">{counts[index].error ? '—' : counts[index].data?.total ?? '…'}</span>
      </button>)}
    </div>

    <div className="ap-toolbar">
      <input ref={searchInput} className="ap-search" type="search" aria-label="Search applicants" maxLength={200} value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, application number or LRN" />
      <FilterSelect label="Term" value={term} onChange={setTerm} options={referenceData.terms.map(item => ({ value: String(item.id), label: item.name }))} />
      <FilterSelect label="Campus" value={campus} onChange={setCampus} options={referenceData.campuses.map(item => ({ value: String(item.id), label: item.name }))} />
      <FilterSelect label="Program" value={program} onChange={setProgram} options={referenceData.specializations.map(item => ({ value: String(item.id), label: item.name }))} />
      <FilterSelect label="Voucher" value={voucher} onChange={setVoucher} options={VOUCHER_STATUS_OPTIONS} />
      <FilterSelect label="Documents" value={documents} onChange={value => filterBy({ requirements: value })} options={documentOptions.map(value => ({ value, label: value }))} />
      <FilterSelect label="Other status" value={otherStatuses.includes(status) ? status : ''} onChange={value => filterBy({ status: value })} options={otherStatuses.map(value => ({ value, label: statusLabel(value) }))} />
      {filtering && <button type="button" className="ap-clear" onClick={clearFilters}>Clear filters</button>}
      <div className="ap-toolbar-end">
        <p className="ap-total" aria-live="polite">{directory.data ? `${directory.data.total} matching` : ''}</p>
        <DensityToggle density={density} onChange={setDensity} />
      </div>
    </div>

    <Failure error={directory.error} reload={directory.reload} />
    {directory.loading && !directory.data && <p role="status" className="ap-loading">Loading applications…</p>}
    {rows.length > 0 && <DataTable label="Applicants" columns={columns} rows={rows} className="ap-table" density={density} selectedKey={selected} onRowClick={applicant => openDrawer(applicant.id, 'summary')} />}
    {/* Not while the search is still settling: these rows belong to the previous term. */}
    {search === effectiveSearch && directory.data && !directory.loading && !directory.error && rows.length === 0 && <div className="empty-state ap-empty">
      <h3>{filtering ? 'No matching applicants' : 'No applicants yet'}</h3>
      <p>{filtering ? 'Try changing or clearing the search and filters.' : 'Applications appear here once they are submitted or added.'}</p>
    </div>}
    <Pager page={page} total={directory.data?.total ?? 0} onChange={setPage} disabled={directory.loading} />

    {selected && <ApplicantDrawer key={selected} id={selected} row={rows.find(applicant => String(applicant.id) === selected)} tab={drawerTab} referenceData={referenceData}
      onTabChange={tab => setParams(withParams({ tab }), { replace: true, state: location.state })}
      onClose={closeDrawer}
      onSaved={() => { directory.reload(); counts.forEach(count => count.reload()); }} />}
  </div>;
}
