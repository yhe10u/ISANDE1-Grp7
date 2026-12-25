// The Corrections tab of the applicant drawer: ask the applicant to correct something, hand over the one-time code, and see what changed.
import { useEffect, useId, useRef, useState } from 'react';
import { Failure, useResource } from '../EnrollmentWorkspace.jsx';
import { Button, StatusChip } from '../ui/components.jsx';
import { formatMoment } from './applicantDates.js';
import { send } from './enrollmentApi.js';

const detailOptions = [
  ['identity', 'Name, birth date, sex and LRN'],
  ['contact', 'Phone and email'],
  ['address', 'Home address'],
  ['guardians', 'Parents and guardians'],
  ['enrollment', 'Grade level, strand and voucher'],
  ['school', 'Current or previous school'],
  ['background', 'Mother tongue, Indigenous Peoples group and honors'],
];
const accepted = ['submitted', 'verified'];
// 'open' is listed only when the application is closed, because then the code no longer opens it.
const statusText = { open: 'The code no longer works', submitted: 'Corrected by applicant', expired: 'Not sent in time', cancelled: 'Cancelled' };
const word = value => (value ? value[0].toUpperCase() + value.slice(1) : 'Not given before');

const names = (codes, documents) => codes.map(code => documents.find(item => item.code === code)?.name ?? code);

/** What was asked, in words. */
function asked(correction, documents) {
  return [
    ...detailOptions.filter(([key]) => correction.details.includes(key)).map(([, label]) => label),
    ...names(correction.requirementCodes, documents),
  ].join('; ');
}

function CodePanel({ issued }) {
  const [copied, setCopied] = useState('');
  const heading = useRef(null);
  useEffect(() => heading.current?.focus(), [issued.id]);
  const page = `${window.location.origin}/apply/correct`;
  const until = formatMoment(issued.expiresAt);

  async function copy() {
    try {
      await navigator.clipboard.writeText([
        `Iligan Computer Institute asks you to correct your enrollment application. ${issued.message}`,
        `Open this link: ${page}#${new URLSearchParams({ number: issued.applicationNumber, code: issued.code })}`,
        `If the link does not open, go to ${page} and type this application number and code.`,
        `Application number: ${issued.applicationNumber}`,
        `Code: ${issued.code}`,
        `The code works until ${until}. It stops working after you send the correction.`,
      ].join('\n'));
      setCopied('Copied. Paste it in a message to the applicant.');
    } catch {
      setCopied('Copying is blocked in this browser. Write down the application number, the code and the end date.');
    }
  }

  return <section className="apc-code" aria-label="Correction code">
    <h3 ref={heading} tabIndex={-1}>Give this code to the applicant</h3>
    <p className="apc-code-value">{issued.code}</p>
    <p>Application number {issued.applicationNumber}. The code works until {until}. It stops working after the correction is sent.</p>
    <p>This code is shown only once. Before you give it, make sure you are speaking with the applicant or the parent or guardian on file.</p>
    <Button onClick={copy}>Copy message</Button>
    {copied && <p role="status">{copied}</p>}
  </section>;
}

function RequestForm({ application, documents, detailsReason, busy, onSend }) {
  const [details, setDetails] = useState([]);
  // Only what the registrar ticked or unticked: the rest follows the checklist, also after it is reloaded.
  const [picked, setPicked] = useState({});
  const [message, setMessage] = useState('');
  const messageId = useId();
  const open = documents.filter(item => !accepted.includes(item.status));
  const isPicked = item => picked[item.code] ?? ['missing', 'invalid'].includes(item.status);
  const codes = open.filter(isPicked).map(item => item.code);

  return <form className="apc-form" onSubmit={event => { event.preventDefault(); onSend({ details, requirementCodes: codes, message: message.trim(), version: application.version }); }}>
    <h3 className="rq-heading">Ask the applicant to correct something</h3>
    {detailsReason ? <p className="rq-muted">{detailsReason}</p> : <fieldset>
      <legend>Details</legend>
      {detailOptions.map(([key, label]) => <label key={key}>
        <input type="checkbox" checked={details.includes(key)} disabled={busy}
          onChange={() => setDetails(list => (list.includes(key) ? list.filter(item => item !== key) : [...list, key]))} />
        {label}
      </label>)}
      <p className="rq-muted">The applicant sees only the details you tick. Campus and term cannot be changed this way.</p>
    </fieldset>}
    <fieldset>
      <legend>Documents</legend>
      {open.map(item => <label key={item.code}>
        <input type="checkbox" checked={isPicked(item)} disabled={busy} onChange={event => setPicked({ ...picked, [item.code]: event.target.checked })} />
        <span>{item.name} <small>({word(item.status)})</small></span>
      </label>)}
      <p className="rq-muted">Accepted documents are not listed. To ask for a new file, mark the document Invalid first.</p>
    </fieldset>
    <div className="rq-field">
      <label htmlFor={messageId}>What should be corrected?</label>
      <textarea id={messageId} rows={3} maxLength={1000} required value={message} disabled={busy} aria-describedby={`${messageId}-hint`} onChange={event => setMessage(event.target.value)} />
      <p id={`${messageId}-hint`} className="rq-muted">The applicant will read this.</p>
    </div>
    <div><Button type="submit" disabled={busy || !message.trim() || !(details.length || codes.length)}>{busy ? 'Creating…' : 'Create code'}</Button></div>
  </form>;
}

function PastCorrection({ correction, documents }) {
  const isSent = correction.status === 'submitted';
  const notSent = correction.requirementCodes.filter(code => !correction.documents.some(file => file.newFile && file.code === code));
  return <li>
    <StatusChip tone={isSent ? 'success' : 'neutral'}>{statusText[correction.status]}</StatusChip>
    <p className="rq-muted">
      Asked by {correction.requestedBy ?? 'staff'} on {formatMoment(correction.requestedAt)}
      {isSent && `. Sent on ${formatMoment(correction.submittedAt)} ${correction.submittedBy ? `by ${correction.submittedBy} for the applicant` : 'by the applicant'}`}.
    </p>
    <p className="apc-message">{correction.message}</p>
    <p className="rq-muted">Asked for: {asked(correction, documents)}</p>
    {isSent && notSent.length > 0 && <p className="apc-message">Not sent: {names(notSent, documents).join('; ')}</p>}
    {isSent && correction.details.length > 0 && !correction.changes.length && <p className="apc-message">No details were changed.</p>}
    {correction.changes.length > 0 && <table className="apc-changes">
      <caption>Changed details</caption>
      <thead><tr><th scope="col">Detail</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
      <tbody>{correction.changes.map(change => <tr key={change.field}><th scope="row">{change.field}</th><td>{change.before || 'Blank'}</td><td>{change.after || 'Blank'}</td></tr>)}</tbody>
    </table>}
    {correction.documents.length > 0 && <table className="apc-changes">
      <caption>Documents to check</caption>
      <thead><tr><th scope="col">Document</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
      <tbody>{correction.documents.map((document, index) => <tr key={index}>
        <th scope="row">{document.name}</th>
        <td>{word(document.beforeStatus)}{document.newFile && document.beforeFile && `, ${document.beforeFile}`}</td>
        <td>{document.newFile ? `New file: ${document.afterFile}` : 'Check again, because the details changed'}</td>
      </tr>)}</tbody>
    </table>}
  </li>;
}

/** `application` is the applicant's record and `documents` its checklist. `onChanged` refreshes both and the list behind the drawer. */
export default function ApplicantCorrections({ application, documents, linked, onChanged }) {
  const path = `/api/applications/${application.id}/corrections`;
  const corrections = useResource(path);
  const [issued, setIssued] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const items = corrections.data?.items ?? [];
  const unreviewed = ['submitted', 'duplicate_flag', 'under_review'].includes(application.status);
  const correctable = unreviewed || application.status === 'pre_enlisted';
  const waiting = correctable ? items.find(item => item.status === 'open') : undefined;
  const isAccepted = code => accepted.includes(documents.find(item => item.code === code)?.status);
  const acceptedSince = waiting?.requirementCodes.filter(isAccepted) ?? [];
  const nothingLeft = Boolean(waiting) && !waiting.details.length && acceptedSince.length === waiting.requirementCodes.length;
  // The list still has to catch up right after a code is made. After that, a code that no longer works is no longer shown.
  const shown = issued && correctable && !nothingLeft && (items.find(item => item.id === issued.id)?.status ?? 'open') === 'open' ? issued : null;
  const detailsReason = linked
    ? 'This student already has a record. Correct details in Academic History, Details. You can still ask for documents here.'
    : unreviewed ? '' : 'Details can no longer be corrected at this stage. You can still ask for documents.';

  async function run(action) {
    setBusy(true);
    setError('');
    try {
      await action();
      corrections.reload();
      onChanged();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  const create = body => run(async () => setIssued({ ...await send(path, 'POST', body), message: body.message }));
  const cancel = () => run(async () => { await send(`${path}/${waiting.id}/cancel`, 'POST', { version: waiting.version }); setIssued(null); });

  return <div className="rq-body">
    <Failure error={corrections.error} reload={corrections.reload} />
    <Failure error={error} reload={() => { setError(''); corrections.reload(); onChanged(); }} />
    {corrections.loading && !corrections.data && <p role="status">Loading corrections…</p>}
    {shown && <CodePanel issued={shown} />}
    {waiting && <section className="apc-waiting">
      {nothingLeft
        ? <p className="apc-message">Everything asked for has been accepted, so the applicant can no longer use the code. Cancel this correction.</p>
        : <StatusChip tone="attention">Waiting for the applicant until {formatMoment(waiting.expiresAt)}</StatusChip>}
      <p className="apc-message">{waiting.message}</p>
      <p className="rq-muted">Asked for: {asked(waiting, documents)}</p>
      {!nothingLeft && acceptedSince.length > 0 && <p className="rq-muted">
        Already accepted: {names(acceptedSince, documents).join('; ')}. The applicant is no longer asked for {acceptedSince.length === 1 ? 'it' : 'them'}.
      </p>}
      <div className="rq-form-actions">
        <Button variant="secondary" disabled={busy} onClick={cancel}>Cancel correction</Button>
        {!shown && !nothingLeft && <Button variant="secondary" disabled={busy}
          onClick={() => create({ details: waiting.details, requirementCodes: waiting.requirementCodes.filter(code => !isAccepted(code)), message: waiting.message, version: application.version })}>Make a new code</Button>}
      </div>
      {!shown && !nothingLeft && <p className="rq-muted">Lost the code? Make a new one. The old code stops working.</p>}
    </section>}
    {items.some(item => item !== waiting) && <>
      <h3 className="rq-heading">Earlier corrections</h3>
      <ul className="apc-past">{items.filter(item => item !== waiting).map(item => <PastCorrection key={item.id} correction={item} documents={documents} />)}</ul>
    </>}
    {corrections.data && !waiting && !shown && (correctable
      ? <RequestForm application={application} documents={documents} detailsReason={detailsReason} busy={busy} onSend={create} />
      : <p className="rq-muted">This application is already enrolled or closed, so the applicant can no longer correct it.</p>)}
  </div>;
}
