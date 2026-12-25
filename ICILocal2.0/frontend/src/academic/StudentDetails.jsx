// The Details tab of Academic History: the student's personal details, a form to correct them, and what changed before.
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Failure, useResource } from '../EnrollmentWorkspace.jsx';
import { apiRequest } from '../api.js';
import { typeLabel } from '../documents/officialDocumentsApi.js';
import { Button, Dialog } from '../ui/components.jsx';
import { addressText, changeStudentStanding, compareDetails, detailsErrors, detailsForm, emptyGuardian, saveStudentDetails, studentPath, withoutGuardian } from './studentDetailsApi.js';
import { shortStudentNumber } from './studentNumber.js';

const dateOptions = { year: 'numeric', month: 'short', day: 'numeric' };
const showDate = value => value ? new Date(`${value}T00:00:00`).toLocaleDateString(undefined, dateOptions) : '';
const showTime = value => value ? new Date(value).toLocaleDateString(undefined, dateOptions) : '';
const fieldNames = {
  first_name: 'First name', middle_name: 'Middle name', last_name: 'Last name', suffix: 'Suffix', birth_date: 'Birth date', sex: 'Sex', lrn: 'LRN',
  phone: 'Phone', email: 'Email', address: 'Home address', previous_school_name: 'Previous school', previous_school_id: 'Previous school ID', previous_school_address: 'Previous school address',
  active: 'Record status', program_id: 'Program', campus_id: 'Campus', voucher_code: 'Voucher', track: 'Track', household_income_bracket: 'Household income bracket',
};
const showValue = (field, value) => field === 'active' ? (value ? 'Active' : 'Archived') : (field === 'birth_date' ? showDate(value) : value) || 'Not recorded';
const fieldName = field => fieldNames[field] ?? field.replaceAll('_', ' ');

/** For example "Application APP-10 shows: LRN 123456789012, Middle name not recorded." */
const otherDetails = application => `Application ${application.applicationNumber} shows: ${application.fields
  .map(({ field, value }) => `${fieldName(field)} ${(field === 'birth_date' ? showDate(value) : value) || 'not recorded'}`).join(', ')}.`;

export function LeaveDialog({ onKeep, onLeave }) {
  return <Dialog open title="Leave without saving?" onClose={onKeep}
    actions={<><Button variant="secondary" onClick={onKeep}>Keep editing</Button><Button onClick={onLeave}>Leave</Button></>}>
    <p>The changes you typed will be lost.</p>
  </Dialog>;
}

function Block({ title, children }) {
  return <section className="ah-block" aria-label={title}>
    <header className="ah-block-head"><h3>{title}</h3></header>
    {children}
  </section>;
}

function Facts({ items }) {
  return <dl className="ah-facts">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not recorded'}</dd></div>)}</dl>;
}

function DetailsView({ record }) {
  return <>
    <Block title="Identity"><Facts items={[
      ['First name', record.first_name], ['Middle name', record.middle_name], ['Last name', record.last_name], ['Suffix', record.suffix],
      ['Birth date', showDate(record.birth_date)], ['Sex', record.sex], ['LRN', record.lrn],
    ]} /></Block>
    <Block title="Contact"><Facts items={[['Phone', record.phone], ['Email', record.email], ['Home address', addressText(record.address)]]} /></Block>
    <Block title="Previous school"><Facts items={[['School name', record.previous_school_name], ['School ID', record.previous_school_id], ['School address', record.previous_school_address]]} /></Block>
    <Block title="Parents and guardians">
      {record.guardians?.length ? <ul className="ah-notes">{record.guardians.map(guardian => <li key={guardian.id}>
        <div><strong>{guardian.full_name}</strong><small>{[guardian.relationship, guardian.is_primary && 'primary contact', guardian.phone || 'no phone recorded', guardian.address].filter(Boolean).join(', ')}</small></div>
      </li>)}</ul> : <p className="ah-muted ah-pad">Not recorded</p>}
    </Block>
  </>;
}

function OtherApplications({ applications }) {
  if (!applications.length) return null;
  return <div className="notice">
    {applications.map(application => <p key={application.id}>{otherDetails(application)}</p>)}
    <p>Check which is right. Choose Edit details to correct the student record, or to correct the application to match it.</p>
  </div>;
}

function Changes({ changes }) {
  const items = changes.data?.items ?? [];
  const documents = changes.data?.documentsWithOldDetails ?? [];
  return <Block title="Changes">
    <Failure error={changes.error} reload={changes.reload} />
    {documents.length > 0 && <div className="notice ah-notice">
      <p>{documents.length === 1 ? '1 issued document still shows the old details. It cannot be changed.' : `${documents.length} issued documents still show the old details. They cannot be changed.`} Issue a new one if the student needs it.</p>
      <ul>{documents.map(document => <li key={document.id}>{typeLabel[document.documentType] ?? document.documentType}, issued {showTime(document.generatedAt)}</li>)}</ul>
      <Link to="/documents/official">Open Official Documents</Link>
    </div>}
    {changes.loading && !changes.data && <p className="ah-muted ah-pad" role="status">Loading changes…</p>}
    {changes.data && !items.length && <p className="ah-muted ah-pad">No changes recorded.</p>}
    {items.length > 0 && <ol className="ah-timeline">{items.map((item, index) => <li key={index}>
      {item.fields.map(({ field, from, to }) => <span key={field}><strong>{fieldName(field)}</strong>{from === undefined && to === undefined ? ' changed'
        : `: ${showValue(field, from)} → ${showValue(field, to)}`}</span>)}
      {item.guardiansChanged && <strong>Parents or guardians changed</strong>}
      {item.applicationsCorrected && <strong>Application corrected to match</strong>}
      {item.reason && <span>Reason: {item.reason}</span>}
      <small>{item.actor || 'System'}, {showTime(item.occurredAt)}</small>
    </li>)}</ol>}
  </Block>;
}

function DetailsForm({ record, applications, onCancel, onDirty, onSaved, onReload }) {
  const id = useId();
  const formElement = useRef(null);
  const [form, setForm] = useState(() => detailsForm(record));
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState({});
  const [attempts, setAttempts] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [newer, setNewer] = useState(null);
  const [matchApplications, setMatchApplications] = useState(false);
  const correctApplications = matchApplications && applications.length > 0;
  const comparison = compareDetails(form, record, correctApplications);
  const { dirty, identityChanged } = comparison;

  useEffect(() => { formElement.current?.querySelector('input')?.focus(); }, []);
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  // After a refused save, go to the first field that needs attention.
  useEffect(() => { if (attempts) formElement.current?.querySelector('[aria-invalid="true"]')?.focus(); }, [attempts]);

  const setGuardian = (index, change) => setForm(current => ({ ...current, guardians: current.guardians.map((guardian, at) => at === index ? { ...guardian, ...change } : guardian) }));
  const setPrimary = index => setForm(current => ({ ...current, guardians: current.guardians.map((guardian, at) => ({ ...guardian, primaryContact: at === index })) }));

  /** One labelled control. `render` makes something other than a text box. */
  function field(name, label, value, change, { required, hint, wide, render, ...props } = {}) {
    const control = {
      id: `${id}-${name}`, value, required, 'aria-invalid': errors[name] ? true : undefined,
      'aria-describedby': [hint && `${id}-${name}-hint`, errors[name] && `${id}-${name}-error`].filter(Boolean).join(' ') || undefined,
      onChange: event => { change(event.target.value); setErrors(current => ({ ...current, [name]: undefined })); }, ...props,
    };
    return <div className={wide ? 'ah-field ah-field-wide' : 'ah-field'} key={name}>
      <label htmlFor={control.id}>{label}{required && <span aria-hidden="true"> *</span>}</label>
      {render ? render(control) : <input {...control} />}
      {hint && <small id={`${id}-${name}-hint`}>{hint}</small>}
      {errors[name] && <small id={`${id}-${name}-error`} className="ah-field-error">{errors[name]}</small>}
    </div>;
  }
  const plain = (name, label, options) => field(name, label, form[name], value => setForm(current => ({ ...current, [name]: value })), options);
  const address = (name, label, maxLength) => field(name, label, form.address[name], value => setForm(current => ({ ...current, address: { ...current.address, [name]: value } })), { maxLength });

  async function submit(event) {
    event.preventDefault();
    const found = detailsErrors(comparison, reason);
    setErrors(found);
    setFailure('');
    if (Object.keys(found).length) { setAttempts(count => count + 1); return; }
    setBusy(true);
    try {
      const result = await saveStudentDetails(record.id, { ...comparison.input, correctApplications, version: record.version, reason: identityChanged ? reason.trim() : null });
      onSaved(result, identityChanged);
    } catch (error) {
      setFailure(error.message);
      setBusy(false);
      // A refused save can mean that the record moved on. If so, offer the newer one but keep what was typed.
      if (error.status === 409) {
        const latest = await apiRequest(studentPath(record.id)).catch(() => null);
        if (latest && latest.version !== record.version) setNewer(latest);
      }
    }
  }

  const sexes = ['Male', 'Female'];
  if (record.sex && !sexes.includes(record.sex)) sexes.push(record.sex);
  return <form ref={formElement} className="ah-form" aria-label="Edit student details" onSubmit={submit} noValidate>
    <p className="ah-muted">Required fields are marked with *.</p>
    <Block title="Identity"><div className="ah-fields">
      {plain('firstName', 'First name', { required: true, maxLength: 150 })}
      {plain('middleName', 'Middle name', { maxLength: 150 })}
      {plain('lastName', 'Last name', { required: true, maxLength: 150 })}
      {plain('suffix', 'Suffix (for example Jr. or III)', { maxLength: 30 })}
      {plain('birthDate', 'Birth date', { required: true, type: 'date' })}
      {plain('sex', 'Sex', { render: control => <select {...control}><option value="">Not recorded</option>{sexes.map(sex => <option key={sex}>{sex}</option>)}</select> })}
      {plain('lrn', 'LRN', { maxLength: 12, inputMode: 'numeric', hint: '12 digits, or blank if not known.' })}
      {applications.length > 0 && <div className="ah-field ah-field-wide">
        <label className="ah-check"><input type="checkbox" checked={matchApplications} aria-describedby={`${id}-applications-hint`} onChange={event => setMatchApplications(event.target.checked)} />
          {applications.length === 1 ? 'Correct the application to match these details' : 'Correct the applications to match these details'}</label>
        <small id={`${id}-applications-hint`}>{applications.map(otherDetails).join(' ')}</small>
      </div>}
      {identityChanged && field('reason', 'Reason for this change', reason, setReason, { required: true, wide: true, maxLength: 2000,
        hint: 'Required for a name, birth date, sex or LRN. Say what you checked, for example the PSA birth certificate.', render: control => <textarea rows={3} {...control} /> })}
    </div></Block>
    <Block title="Contact"><div className="ah-fields">
      {plain('phone', 'Phone', { type: 'tel', maxLength: 40 })}
      {plain('email', 'Email', { type: 'email', maxLength: 254 })}
      {address('street', 'House number and street', 250)}
      {address('barangay', 'Barangay', 150)}
      {address('city', 'City or municipality', 150)}
      {address('province', 'Province', 150)}
      {address('postalCode', 'Postal code', 20)}
    </div></Block>
    <Block title="Previous school"><div className="ah-fields">
      {plain('previousSchoolName', 'School name', { maxLength: 250 })}
      {plain('previousSchoolId', 'School ID', { maxLength: 50 })}
      {plain('previousSchoolAddress', 'School address', { maxLength: 500, wide: true })}
    </div></Block>
    <Block title="Parents and guardians">
      {form.guardians.map((guardian, index) => <fieldset className="ah-guardian" key={index}>
        <legend>Contact {index + 1}{guardian.primaryContact ? ', primary' : ''}</legend>
        <div className="ah-fields">
          {field(`guardian${index}Name`, 'Full name', guardian.fullName, fullName => setGuardian(index, { fullName }), { maxLength: 250 })}
          {field(`guardian${index}Relationship`, 'Relationship', guardian.relationship, relationship => setGuardian(index, { relationship }), { maxLength: 80 })}
          {field(`guardian${index}Phone`, 'Phone', guardian.phone, phone => setGuardian(index, { phone }), { type: 'tel', maxLength: 40 })}
          {field(`guardian${index}Address`, 'Address', guardian.address, value => setGuardian(index, { address: value }), { maxLength: 500 })}
        </div>
        <div className="ah-form-actions">
          <Button variant="secondary" disabled={guardian.primaryContact} aria-label={`Make contact ${index + 1} primary`} onClick={() => setPrimary(index)}>{guardian.primaryContact ? 'Primary contact' : 'Make primary'}</Button>
          <Button variant="secondary" aria-label={`Remove contact ${index + 1}`} onClick={() => { setErrors({}); setForm(current => ({ ...current, guardians: withoutGuardian(current.guardians, index) })); }}>Remove</Button>
        </div>
      </fieldset>)}
      <div className="ah-form-actions"><Button variant="secondary" disabled={form.guardians.length >= 10} onClick={() => setForm(current => ({ ...current, guardians: [...current.guardians, emptyGuardian()] }))}>Add a parent or guardian</Button></div>
    </Block>
    <Failure error={failure} />
    {newer && <div className="notice">
      <p>What you typed is still here. Reload details shows the latest record and clears what you typed.</p>
      <Button variant="secondary" onClick={() => onReload(newer)}>Reload details</Button>
    </div>}
    <div className="ah-form-actions ah-form-end">
      <Button type="submit" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save changes'}</Button>
      <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
    </div>
  </form>;
}

function SavedNotice({ result, identityChanged, ref }) {
  return <div ref={ref} className="notice" role="status">
    <p><strong>Details saved.</strong></p>
    {identityChanged && <p>Accepted documents were kept. Check that they show the corrected details.</p>}
    {result.similarStudents.map(match => <p key={match.id}>Another record looks like the same person: {match.name}, {shortStudentNumber(match.studentNumber)}. Check that they are not the same student.</p>)}
    {result.similarElsewhere > 0 && <p>A similar record exists at another campus.</p>}
  </div>;
}

/** Archives or restores the record. Nothing is deleted, and the reason is kept in the changes. */
function StandingDialog({ record, onClose, onDone, onNewer }) {
  const id = useId();
  const [archive] = useState(record.active); // stays the same when a newer record is read below
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const close = () => { if (!busy) onClose(); };

  async function confirm() {
    setBusy(true);
    setFailure(null);
    try { onDone(await changeStudentStanding(record, archive, reason.trim())); } catch (error) {
      // Someone else may have saved the record. Read it again, so that a second try can work, and keep the typed reason.
      const newer = error.status === 409 ? await apiRequest(studentPath(record.id)).catch(() => null) : null;
      if (newer && newer.version !== record.version) {
        onNewer(newer);
        if (newer.active !== archive) return;
        setFailure(new Error('Someone else changed this record. Check it, then try again.'));
      } else setFailure(error);
      setBusy(false);
    }
  }
  return <Dialog open title={archive ? 'Archive this student?' : 'Restore this student?'} onClose={close}
    actions={<><Button variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
      <Button disabled={busy || !reason.trim()} onClick={confirm}>{busy ? 'Saving…' : archive ? 'Archive student' : 'Restore student'}</Button></>}>
    <p>{archive ? 'For a student who graduated or left. Grades and documents stay available, but the student cannot be enrolled again until the record is restored.'
      : 'The student can be enrolled again. Grades and documents did not change.'}</p>
    <div className="ah-field"><label htmlFor={id}>Reason</label>
      <textarea id={id} rows={3} required maxLength={2000} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /></div>
    <Failure error={failure?.message} />
  </Dialog>;
}

function EditableDetails({ studentId, onSaved, onDirty }) {
  const student = useResource(studentPath(studentId));
  const changes = useResource(`${studentPath(studentId)}/changes`);
  const [latest, setLatest] = useState(null); // the record as last saved or reloaded here, newer than the first read
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const [standing, setStanding] = useState(false); // the archive or restore dialog
  const [moved, setMoved] = useState('');
  const dirty = useRef(false);
  const editButton = useRef(null);
  const savedNotice = useRef(null);
  const wasEditing = useRef(false);
  const reportDirty = useRef(value => { dirty.current = value; onDirty(value); }).current;
  const record = latest ?? student.data;
  const applications = changes.data?.applicationsWithOtherDetails ?? [];

  // The form is long, so closing it would leave the reader far below the result.
  useEffect(() => {
    if (wasEditing.current && !editing) {
      editButton.current?.focus({ preventScroll: true });
      (savedNotice.current ?? editButton.current)?.scrollIntoView?.({ block: 'center' });
    }
    wasEditing.current = editing;
  }, [editing]);

  function close() {
    setLeaving(false);
    setEditing(false);
  }
  if (student.error) return <Failure error={student.error} reload={student.reload} />;
  if (!record) return <p className="ah-muted" role="status">Loading details…</p>;
  return <>
    {saved && <SavedNotice {...saved} ref={savedNotice} />}
    {moved && <p className="notice" role="status">{moved}</p>}
    {editing
      ? <DetailsForm key={record.version} record={record} applications={applications} onDirty={reportDirty} onReload={newer => { setLatest(newer); changes.reload(); }}
        onCancel={() => dirty.current ? setLeaving(true) : close()}
        onSaved={(result, identityChanged) => { setLatest(result.student); setSaved({ result, identityChanged }); changes.reload(); onSaved(); close(); }} />
      : <>
        <div className="ah-form-actions ah-form-end"><Button ref={editButton} onClick={() => { setSaved(null); setMoved(''); setEditing(true); }}>Edit details</Button>
          <Button variant="secondary" onClick={() => { setSaved(null); setMoved(''); setStanding(true); }}>{record.active ? 'Archive student' : 'Restore student'}</Button></div>
        <OtherApplications applications={applications} />
        <DetailsView record={record} />
        <Changes changes={changes} />
      </>}
    {standing && <StandingDialog record={record} onClose={() => setStanding(false)}
      onNewer={newer => {
        if (newer.active !== record.active) { setStanding(false); setMoved(`Someone else already ${newer.active ? 'restored' : 'archived'} this student.`); }
        setLatest(newer); changes.reload(); onSaved();
      }}
      onDone={student => { setLatest(student); setStanding(false); setMoved(student.active ? 'Student restored.' : 'Student archived.'); changes.reload(); onSaved(); }} />}
    {leaving && <LeaveDialog onKeep={() => setLeaving(false)} onLeave={close} />}
  </>;
}

/** `student` is the academic history header, whose detailsAccess says who may correct the record. */
export default function StudentDetails({ student, onSaved, onDirty }) {
  if (student.detailsAccess === 'home_campus') return <p className="notice">This student's details are kept by {student.campus}. Ask its registrar to make corrections.</p>;
  return <EditableDetails studentId={student.id} onSaved={onSaved} onDirty={onDirty} />;
}
