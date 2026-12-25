import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Failure, Pager, useDebouncedValue, useResource } from '../EnrollmentWorkspace.jsx';
import { loadAllPages } from '../api/pages.js';
import { Drawer, StatusChip } from '../ui/components.jsx';
import { formatVoucherTag, VOUCHER_STATUS_OPTIONS, voucherStatusLabel, voucherStatusTone } from './enrollmentApi.js';
import { useFamilyDetails } from './useFamilyDetails.js';
import '../academic/academic-screens.css';

const requirementsTone = { Complete: 'success', Incomplete: 'blocked', Pending: 'attention' };

function Field({ label, children }) {
  return <div className="ac-field"><dt>{label}</dt><dd>{children || 'Not recorded'}</dd></div>;
}

function RecordDrawer({ row, onClose }) {
  const detail = useResource(`/api/intake/applications/${row.id}`);
  const family = useFamilyDetails(row.studentId, detail.data?.profile);
  const guardians = family.loading ? [] : family.guardians;
  const voucherCode = detail.data?.voucher ?? row.voucher ?? null;
  const voucherStatus = detail.data?.workflow?.voucherState?.status ?? detail.data?.workflow?.checklist?.voucherStatus ?? row.voucherStatus ?? null;
  return <Drawer open onClose={onClose} title={row.name}
    footer={row.studentId
      ? <Link className="ui-btn ui-btn-primary" to={`/academic/registrar-records?studentId=${row.studentId}`}>Open full academic history</Link>
      : <span className="ac-muted">No student record is linked yet, so there is no academic history.</span>}>
    <dl className="ac-fields">
      <Field label="Student number">{row.studentNumber}</Field>
      <Field label="LRN">{row.lrn}</Field>
      <Field label="Category">{row.category}</Field>
      <Field label="Program">{row.program}</Field>
      <Field label="Campus">{row.campus}</Field>
      <Field label="Term">{row.term}</Field>
      <Field label="Section">{row.section}</Field>
      <Field label="Enrollment status"><StatusChip tone={row.status === 'enrolled' ? 'success' : 'neutral'}>{row.status === 'enrolled' ? 'Enrolled' : row.status}</StatusChip></Field>
      <Field label="Requirements"><StatusChip tone={requirementsTone[row.requirementsStatus] || 'neutral'}>{row.requirementsStatus}</StatusChip></Field>
      <Field label="Phone">{row.phone}</Field>
      <Field label="Email">{row.email}</Field>
      <Field label="Voucher">{voucherCode}</Field>
      {voucherStatus && <Field label="Voucher status"><StatusChip tone={voucherStatusTone(voucherStatus)}>{voucherStatusLabel(voucherStatus)}</StatusChip></Field>}
    </dl>
    {(detail.loading || family.loading) && <p role="status">Loading voucher and guardian details…</p>}
    <Failure error={detail.error} reload={detail.reload} />
    {family.note && <p className="ac-muted">{family.note}</p>}
    {guardians.length > 0 && <>
      <h3 className="ac-subheading">Parents and guardians</h3>
      <ul className="ac-roster">
        {guardians.map((guardian, index) => <li key={`${guardian.fullName}-${index}`}>
          <div><strong>{guardian.fullName}</strong><small>{guardian.relationship}{guardian.phone ? `, ${guardian.phone}` : ''}</small></div>
        </li>)}
      </ul>
    </>}
  </Drawer>;
}

export default function EnrollmentRecords() {
  const [search, setSearch] = useState('');
  const [campus, setCampus] = useState('');
  const [term, setTerm] = useState('');
  const [program, setProgram] = useState('');
  const [section, setSection] = useState('');
  const [voucherStatus, setVoucherStatus] = useState('');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(null);
  const effectiveSearch = useDebouncedValue(search);

  const reference = useResource('/api/enrollment/reference-data');
  const sectionQuery = new URLSearchParams();
  if (campus) sectionQuery.set('campusId', campus);
  if (term) sectionQuery.set('termId', term);
  if (program) sectionQuery.set('programId', program);
  const sectionPath = `/api/sections?${sectionQuery}`;
  const [sections, setSections] = useState({ items: [], error: '' });
  const [sectionRevision, setSectionRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setSections({ items: [], error: '' });
    loadAllPages(sectionPath, { signal: controller.signal })
      .then(data => setSections({ items: data.items, error: '' }))
      .catch(failure => { if (failure?.name !== 'AbortError') setSections({ items: [], error: failure?.message || 'The section choices could not be loaded.' }); });
    return () => controller.abort();
  }, [sectionPath, sectionRevision]);

  const query = new URLSearchParams({ status: 'enrolled', page: String(page), size: '25', search: effectiveSearch.trim() });
  if (campus) query.set('campusId', campus);
  if (term) query.set('termId', term);
  if (program) query.set('programId', program);
  if (section) query.set('sectionId', section);
  if (voucherStatus) query.set('voucherStatus', voucherStatus);
  const directory = useResource(`/api/enrollment/applications?${query}`);
  const rows = directory.data?.items ?? [];

  // Changing a parent filter clears the section, because the list of sections depends on it.
  const change = (setter, clearSection = false) => event => {
    setter(event.target.value);
    if (clearSection) setSection('');
    setPage(0);
  };
  const campuses = reference.data?.campuses ?? [];
  const terms = reference.data?.terms ?? [];
  const programs = reference.data?.programs ?? [];
  const sectionOptions = sections.items;

  return <div className="enrollment-workspace ac-screen">
    <header className="page-heading">
      <p className="eyebrow">Enrollment management</p>
      <h1>Enrollment Records</h1>
      <p>Enrolled students, with their section, requirements and a link to their full academic history.</p>
    </header>
    <Failure error={reference.error} reload={reference.reload} />
    <Failure error={sections.error} reload={() => setSectionRevision(value => value + 1)} />
    <section className="panel" aria-label="Filters">
      <div className="ac-filters">
        <label>Search
          <input type="search" aria-label="Search enrolled students" maxLength={200} value={search} onChange={change(setSearch)} placeholder="Name, student number or LRN" />
        </label>
        <label>Campus
          <select value={campus} onChange={change(setCampus, true)}><option value="">All campuses</option>{campuses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        </label>
        <label>Term
          <select value={term} onChange={change(setTerm, true)}><option value="">All terms</option>{terms.map(item => <option key={item.id} value={item.id}>{item.academicYear} / {item.name}</option>)}</select>
        </label>
        <label>Program
          <select value={program} onChange={change(setProgram, true)}><option value="">All programs</option>{programs.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        </label>
        <label>Section
          <select value={section} onChange={change(setSection)}><option value="">All sections</option>{sectionOptions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        </label>
        <label>Voucher status
          <select value={voucherStatus} onChange={change(setVoucherStatus)}><option value="">All voucher statuses</option>{VOUCHER_STATUS_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
        </label>
      </div>
    </section>
    <Failure error={directory.error} reload={directory.reload} />
    {directory.loading && <p role="status">Loading enrollment records…</p>}
    {!directory.loading && !directory.error && (rows.length === 0
      ? <div className="empty-state"><h3>No enrolled students match</h3><p>Try clearing the search or a filter.</p></div>
      : <section className="panel" aria-label="Enrolled students">
        <div className="setup-table-wrap">
          <table className="ac-table">
            <thead><tr><th scope="col">Student</th><th scope="col">Program</th><th scope="col">Campus</th><th scope="col">Section</th><th scope="col">Voucher</th><th scope="col">Requirements</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{rows.map(row => {
              const voucherTag = formatVoucherTag(row.voucher, row.voucherStatus);
              return <tr key={row.id}>
                <td data-label="Student"><strong>{row.name}</strong><small>{row.studentNumber || row.applicationNumber}</small></td>
                <td data-label="Program">{row.program}</td>
                <td data-label="Campus">{row.campus}</td>
                <td data-label="Section">{row.section || <span className="ac-muted">Not placed</span>}</td>
                <td data-label="Voucher">{voucherTag ? <StatusChip tone={voucherTag.tone}>{voucherTag.label}</StatusChip> : <span className="ac-muted">—</span>}</td>
                <td data-label="Requirements"><StatusChip tone={requirementsTone[row.requirementsStatus] || 'neutral'}>{row.requirementsStatus}</StatusChip></td>
                <td data-label="Actions" className="ac-actions"><button type="button" className="ui-btn ui-btn-secondary" onClick={() => setOpen(row)} aria-label={`View record for ${row.name}`}>View record</button></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className="ac-pager"><Pager page={page} total={directory.data?.total ?? 0} onChange={setPage} disabled={directory.loading} /></div>
      </section>)}
    {open && <RecordDrawer row={open} onClose={() => setOpen(null)} />}
  </div>;
}
