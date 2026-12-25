// The applicant drawer: a Summary tab, the requirements checklist and the corrections. The checklist is ICI2-98: credentials are
// edited inline and follow-up contacts open in a popover, so no modal is ever stacked on another one.
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Failure, History, useResource } from '../EnrollmentWorkspace.jsx';
import { Button, Drawer, Popover, ProgressMeter, StatusChip, TabList, TabPanel } from '../ui/components.jsx';
import { downloadFile } from '../api/download.js';
import { formatDay, parseStamp } from './applicantDates.js';
import { applicationStatusTone, formatVoucherTag, send, statusLabel } from './enrollmentApi.js';
import ApplicantCorrections from './ApplicantCorrections.jsx';
import { nextStep } from './EnrollmentScreens.jsx';
import './applicant-drawer.css';

const statusOptions = ['submitted', 'verified', 'missing', 'pending', 'invalid'];
const statusTone = { submitted: 'info', verified: 'success', pending: 'attention', missing: 'blocked', invalid: 'blocked' };
const overallTone = { Complete: 'success', Incomplete: 'blocked', Pending: 'attention' };
const label = value => (value ? value[0].toUpperCase() + value.slice(1) : '—');

function CredentialRow({ item, applicationId, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState(item.status);
  const [notes, setNotes] = useState(item.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const editButton = useRef(null);
  const fieldId = useId();

  function stop() {
    setEditing(false);
    setStatus(item.status);
    setNotes(item.notes ?? '');
    setError('');
    // Return focus to the row's Edit button once it is back on screen.
    setTimeout(() => editButton.current?.focus(), 0);
  }
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await send(`/api/applications/${applicationId}/requirements/${encodeURIComponent(item.code)}`, 'PUT', { status, notes, version: item.version });
      setEditing(false);
      onSaved('Document verification saved.');
    } catch (failure) {
      // Keep the draft so the registrar can reload and try again without retyping.
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setDownloading(true);
    setDownloadError('');
    try {
      await downloadFile(`/applications/${applicationId}/requirements/${encodeURIComponent(item.code)}/attachment`, {
        fallbackName: item.originalFilename,
      });
    } catch (failure) {
      setDownloadError(failure.message);
    } finally {
      setDownloading(false);
    }
  }

  return <li className={editing ? 'rq-row is-editing' : 'rq-row'}>
    <div className="rq-row-head">
      <div className="rq-row-name">
        <strong>{item.name}</strong>
        <small>{item.mandatory ? 'Mandatory' : 'Optional'}{item.verifiedAt ? `, Verified ${new Date(item.verifiedAt).toLocaleDateString()}` : ''}</small>
      </div>
      <StatusChip tone={statusTone[item.status] ?? 'neutral'}>{label(item.status)}</StatusChip>
      {!editing && <Button ref={editButton} variant="secondary" className="rq-edit" aria-label={`Edit ${item.code}`} onClick={() => setEditing(true)}>Edit</Button>}
    </div>
    {item.attachmentAvailable && <div>
      <Button variant="secondary" disabled={downloading} onClick={download}>
        {downloading ? 'Downloading…' : `Download ${item.originalFilename}`}
      </Button>
      <Failure error={downloadError} />
    </div>}
    {!editing && item.notes && <p className="rq-note">{item.notes}</p>}
    {editing && <form className="rq-form" onSubmit={save} onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); event.preventDefault(); stop(); } }}>
      {/* Separate label and control (not nested) so the label's text is exactly "Status: PSA" for assistive tech and tests. */}
      <div className="rq-field">
        <label htmlFor={`${fieldId}-status`}>Status: {item.code}</label>
        <select id={`${fieldId}-status`} autoFocus value={status} disabled={busy} onChange={event => setStatus(event.target.value)}>
          {statusOptions.map(value => <option key={value} value={value}>{label(value)}</option>)}
        </select>
      </div>
      <div className="rq-field">
        <label htmlFor={`${fieldId}-notes`}>Verification notes: {item.code}</label>
        <textarea id={`${fieldId}-notes`} rows={2} maxLength={2000} value={notes} disabled={busy} onChange={event => setNotes(event.target.value)} />
      </div>
      <Failure error={error} />
      <div className="rq-form-actions">
        <Button type="submit" disabled={busy} aria-label={`Save ${item.code}`}>{busy ? 'Saving…' : 'Save'}</Button>
        <Button variant="secondary" disabled={busy} aria-label={`Cancel ${item.code}`} onClick={stop}>Cancel</Button>
      </div>
    </form>}
  </li>;
}

/** Rendered only while the popover is open, so guardian contacts load on demand. */
function Contacts({ application, studentId }) {
  const student = useResource(studentId ? `/api/students/${studentId}` : null);
  const [copied, setCopied] = useState('');
  const guardians = studentId
    ? (student.data?.guardians ?? []).map(g => ({ name: g.full_name, relationship: g.relationship, phone: g.phone }))
    : (application.guardians ?? []).map(g => ({ name: g.fullName, relationship: g.relationship, phone: g.phone }));
  const phone = application.phone || student.data?.phone;
  const email = application.email || student.data?.email;
  const numbers = [phone, ...guardians.map(g => g.phone)].filter(Boolean);

  async function copy() {
    try {
      await navigator.clipboard.writeText(numbers.join('\n'));
      setCopied(`Copied ${numbers.length === 1 ? '1 number' : `${numbers.length} numbers`}.`);
    } catch {
      setCopied('Copying is blocked in this browser. Select the numbers instead.');
    }
  }

  return <div className="rq-contacts">
    <h3>{application.name}</h3>
    <dl>
      <div><dt>Phone</dt><dd>{phone || 'Not recorded'}</dd></div>
      <div><dt>Email</dt><dd>{email || 'Not recorded'}</dd></div>
    </dl>
    <h3>Parent / guardian</h3>
    <Failure error={student.error} reload={student.reload} />
    {student.loading && <p role="status">Loading guardian contacts…</p>}
    {guardians.length > 0
      ? <ul>{guardians.map((g, index) => <li key={index}><strong>{g.name}</strong><span>{g.relationship}, {g.phone || 'Phone not recorded'}</span></li>)}</ul>
      : !student.loading && !student.error && <p>No guardian contact recorded.</p>}
    <Button variant="secondary" disabled={!numbers.length} onClick={copy}>Copy numbers</Button>
    {copied && <p className="rq-muted" role="status">{copied}</p>}
    <p className="rq-muted">Contact the applicant or guardian yourself. This screen does not send a message.</p>
  </div>;
}

function Summary({ data, voucherTag, referenceData }) {
  const checklist = data.workflow.checklist.summary;
  const named = (list, id) => list?.find(item => String(item.id) === String(id))?.name;
  const section = data.workflow.enrollment?.section;
  const facts = [
    ['Status', <StatusChip tone={applicationStatusTone(data.status)}>{statusLabel(data.status)}</StatusChip>],
    ['Category', label(data.category)],
    ['Program', named(referenceData.specializations, data.programId) ?? '—'],
    ['Campus', named(referenceData.campuses, data.campusId) ?? '—'],
    ['Term', named(referenceData.terms, data.termId) ?? '—'],
    ...(section ? [['Section', section]] : []),
    ['Documents', `${checklist.submitted} of ${checklist.mandatoryTotal}`],
    ['Voucher', voucherTag ? <StatusChip tone={voucherTag.tone}>{voucherTag.label}</StatusChip> : '—'],
    ['Submitted', formatDay(parseStamp(data.submittedAt))],
    ['Phone', data.phone || 'Not recorded'],
    ['Email', data.email || 'Not recorded'],
  ];
  return <dl className="ap-facts">{facts.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>;
}

function Checklist({ data, voucherTag, notice, revision, onSaved }) {
  const workflow = data.workflow;
  const checklist = workflow.checklist;
  const summary = checklist.summary;
  const application = { ...workflow.application, name: `${data.firstName} ${data.lastName}`, phone: workflow.application?.phone ?? data.phone, email: workflow.application?.email ?? data.email, guardians: data.profile?.guardians };

  return <div className="rq-body">
    <div className="rq-who">
      <div>
        <p className="rq-muted">{label(data.category)}</p>
        {voucherTag && <div className="rq-voucher"><StatusChip tone={voucherTag.tone}>{voucherTag.label}</StatusChip></div>}
      </div>
      <Popover label="Contact for follow-up" align="end" className="rq-contact">
        <Contacts application={application} studentId={checklist.studentId} />
      </Popover>
    </div>

    <div className="rq-progress">
      <ProgressMeter label="Mandatory documents" value={summary.submitted} max={summary.mandatoryTotal} valueText={`${summary.submitted} of ${summary.mandatoryTotal} submitted`} />
      <StatusChip tone={overallTone[summary.overallStatus] ?? 'neutral'}>{summary.overallStatus}</StatusChip>
    </div>

    {notice && <p className="notice" role="status">{notice}</p>}
    <h3 className="rq-heading">Credentials</h3>
    <p className="rq-muted">Mark received credentials as Submitted and confirmed certificates (including vouchers) as Verified. Payment verification stays with Cashiering.</p>
    <ul className="rq-list">
      {checklist.items.map(item => <CredentialRow key={`${item.code}-${item.version}`} item={item} applicationId={checklist.applicationId} onSaved={onSaved} />)}
    </ul>
    <History key={checklist.applicationId} id={checklist.applicationId} revision={revision} />
  </div>;
}

/** `row` is the applicant's directory row, when it is on the current page: it names the drawer while the record loads. */
export default function ApplicantDrawer({ id, row, tab, referenceData, onTabChange, onClose, onSaved }) {
  const detail = useResource(`/api/intake/applications/${id}`);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const idBase = useId();
  // Once shown, the checklist stays mounted so an unsaved credential edit survives a visit to Summary.
  const [checklistShown, setChecklistShown] = useState(tab === 'requirements');
  if (tab === 'requirements' && !checklistShown) setChecklistShown(true);
  // The same for corrections: the code is shown only once, so a visit to another tab must not lose it.
  const [correctionsShown, setCorrectionsShown] = useState(tab === 'corrections');
  if (tab === 'corrections' && !correctionsShown) setCorrectionsShown(true);

  const data = detail.data;
  const workflow = data?.workflow;
  const checklist = workflow?.checklist;
  const voucherCode = data?.voucher ?? checklist?.voucher ?? workflow?.voucherState?.code ?? null;
  const voucherStatus = workflow?.voucherState?.status ?? checklist?.voucherStatus ?? null;
  const voucherTag = formatVoucherTag(voucherCode, voucherStatus);
  const known = data ?? row;
  const step = checklist ? nextStep({ statusCode: data.status, requirements: checklist.summary.overallStatus, attendancePresent: workflow.attendancePresent, sectionId: workflow.enrollment?.sectionId }) : null;

  function saved(message) {
    setNotice(message);
    setRevision(value => value + 1);
    detail.reload();
    onSaved();
  }
  function openChecklist() {
    onTabChange('requirements');
    // This button leaves the footer with the Summary tab, so hand focus to the tab it opened.
    document.getElementById(`${idBase}-tab-requirements`)?.focus();
  }

  const recordUrl = `/enrollment/applicants/${id}`;
  const footer = tab === 'requirements'
    ? <>
      <Button key="reload" variant="secondary" onClick={detail.reload} disabled={detail.loading}>Reload checklist</Button>
      <Link key="attendance" className="ui-btn ui-btn-primary" to={`/enrollment/attendance?applicationId=${id}`}>Continue to attendance</Link>
    </>
    : <>
      <Link key="record" className="ui-btn ui-btn-secondary" to={recordUrl}>Open full record</Link>
      {step === 'Open checklist' && <Button key="checklist" onClick={openChecklist}>{step}</Button>}
      {step && step !== 'Open checklist' && step !== 'View record' && <Link key="step" className="ui-btn ui-btn-primary" to={recordUrl}>{step}</Link>}
    </>;

  return <Drawer open onClose={onClose} className="rq-drawer" footer={footer}
    title={known ? `${known.firstName} ${known.lastName}` : 'Applicant'}
    subtitle={known && [known.applicationNumber, known.lrn ? `LRN ${known.lrn}` : 'No LRN'].filter(Boolean).join(', ')}>
    <TabList label="Applicant sections" idBase={idBase} value={tab} onChange={onTabChange} className="ap-drawer-tabs"
      tabs={[{ id: 'summary', label: 'Summary' }, { id: 'requirements', label: 'Requirements' }, { id: 'corrections', label: 'Corrections' }]} />
    <Failure error={detail.error} reload={detail.reload} />
    {detail.loading && !data && <p role="status">{tab === 'requirements' ? 'Loading checklist…' : 'Loading applicant…'}</p>}
    <TabPanel idBase={idBase} id="summary" active={tab === 'summary'}>
      {checklist && <Summary data={data} voucherTag={voucherTag} referenceData={referenceData} />}
    </TabPanel>
    <TabPanel idBase={idBase} id="requirements" active={tab === 'requirements'}>
      {checklistShown && checklist && <Checklist data={data} voucherTag={voucherTag} notice={notice} revision={revision} onSaved={saved} />}
    </TabPanel>
    <TabPanel idBase={idBase} id="corrections" active={tab === 'corrections'}>
      {correctionsShown && checklist && <ApplicantCorrections application={data} documents={checklist.items} linked={Boolean(checklist.studentId)}
        onChanged={() => { detail.reload(); onSaved(); }} />}
    </TabPanel>
  </Drawer>;
}
