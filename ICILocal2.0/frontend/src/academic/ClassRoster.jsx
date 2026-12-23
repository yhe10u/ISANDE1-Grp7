// Roster of one class offering: who is on it, who joined the section too late to be on it, and who was taken off.
import { useEffect, useRef, useState } from 'react';
import { useDebouncedValue } from '../EnrollmentWorkspace.jsx';
import { Button, Dialog, Drawer, StatusChip } from '../ui/components.jsx';
import { addClassMember, loadClassRoster, removeClassMember, searchClassCandidates, syncClassMembers } from './assignmentApi.js';
import { shortStudentNumber } from './studentNumber.js';

export const studentCount = count => `${count} student${count === 1 ? '' : 's'}`;

function rosterError(error) {
  if (error?.status === 403) return 'You are not authorized to change class rosters.';
  // The roster has been reloaded by now, so the next attempt shows the new draft count.
  if (error?.status === 409 && error.message?.includes('draft grade')) return 'The teacher changed the draft grades for this student after you opened the roster. Check the roster and try again.';
  return error?.message || 'The roster could not be updated.';
}

function StudentRow({ student, detail, children }) {
  return <li className="cr-row">
    <div className="cr-student">
      <strong>{student.name}</strong>
      <small><span title={student.studentNumber}>{shortStudentNumber(student.studentNumber)}</span>{detail && ` · ${detail}`}</small>
    </div>
    {children}
  </li>;
}

/**
 * `row` is the class offering from the assignments list. `onChanged({ notice, error })` runs after every attempted change, also
 * when the drawer was closed before the server answered: the owner then has to show the outcome.
 */
export default function ClassRoster({ row, filters, onClose, onChanged }) {
  const [roster, setRoster] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [text, setText] = useState('');
  // { query, items, more } or { query, error }: the query says which text the answer belongs to.
  const [found, setFound] = useState(null);
  const message = useRef(null);
  const live = useRef(true);
  const announce = useRef(false);
  const search = useDebouncedValue(text.trim());
  const title = `${row.section} ${row.subjectCode}`;

  async function load() {
    const result = await loadClassRoster(row.classId, filters);
    if (live.current) setRoster(result);
  }

  useEffect(() => {
    live.current = true;
    load().catch(failure => live.current && setError(rosterError(failure)));
    return () => { live.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.classId]);

  useEffect(() => {
    if (search.length < 2) return undefined;
    const controller = new AbortController();
    let current = true;
    searchClassCandidates(row.classId, { ...filters, search, signal: controller.signal })
      .then(result => current && setFound({ query: search, ...result }))
      .catch(failure => { if (current && failure.name !== 'AbortError') setFound({ query: search, error: rosterError(failure) }); });
    return () => { current = false; controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, row.classId, roster]);

  async function change(action, success) {
    setBusy(true);
    setError('');
    setNotice('');
    const outcome = {};
    try {
      outcome.notice = success(await action());
    } catch (failure) {
      outcome.error = rosterError(failure);
    }
    onChanged(outcome);
    if (!live.current) return;
    setNotice(outcome.notice || '');
    setError(outcome.error || '');
    // Reload after a failure too: it usually means the roster changed since it was opened.
    try { await load(); } catch (failure) { if (live.current) setError(current => current || rosterError(failure)); }
    if (!live.current) return;
    announce.current = true;
    setRemoving(null);
    setBusy(false);
  }

  // The button that was pressed is often gone after a change, so focus moves to the message once any dialog has closed.
  useEffect(() => {
    if (busy || !announce.current) return;
    announce.current = false;
    message.current?.focus();
  }, [busy]);

  const add = student => change(() => addClassMember(row.classId, { ...filters, enrollmentId: student.enrollmentId }), () => `${student.name} added to ${title}.`);
  const addMissing = () => change(() => syncClassMembers(row.classId, filters), result => `${studentCount(result.addedMembers)} added to ${title}.`);
  const remove = student => change(() => removeClassMember(row.classId, { ...filters, enrollmentId: student.enrollmentId, draftGrades: student.draftGrades }), () => (student.missing ? `${student.name} marked as not taking ${title}.` : `${student.name} removed from ${title}.`));

  const finalized = Boolean(roster?.finalized);
  const locked = busy || finalized;
  const typed = text.trim();
  const answer = found?.query === typed ? found : null;

  return <>
    <Drawer open onClose={onClose} title={`Roster: ${title}`} subtitle={`${row.subject} · ${row.teacher}`} className="cr-drawer">
      <div ref={message} tabIndex={-1} className="cr-message">
        {notice && <p className="notice" role="status">{notice}</p>}
        {error && <p className="notice notice-error" role="alert">{error}</p>}
      </div>
      {!roster && !error && <p role="status">Loading roster…</p>}
      {!roster && error && <Button variant="secondary" onClick={() => { setError(''); load().catch(failure => live.current && setError(rosterError(failure))); }}>Try again</Button>}
      {roster && <>
        {finalized && <p className="notice">Grades for this section have been finalized, so single students can no longer be added or removed. Late students of the section can still be added for the grading periods that remain.</p>}

        {roster.missing.length > 0 && <section aria-labelledby="cr-missing">
          <div className="cr-head">
            <h3 id="cr-missing">Not on this roster yet</h3>
            <Button onClick={addMissing} disabled={busy}>Add {studentCount(roster.missing.length)}</Button>
          </div>
          <p className="cr-help">They joined {row.section} after this class was created, so {row.teacher} cannot grade them yet.</p>
          <ul className="cr-list">{roster.missing.map(student => <StudentRow key={student.enrollmentId} student={student} detail={student.enrollmentStatus}>
            <div className="cr-actions">
              <Button variant="secondary" aria-label={`Not taking: ${student.name}`} onClick={() => setRemoving({ ...student, missing: true })} disabled={busy}>Not taking</Button>
              {!finalized && roster.missing.length > 1 && <Button variant="secondary" aria-label={`Add ${student.name}`} onClick={() => add(student)} disabled={busy}>Add</Button>}
            </div>
          </StudentRow>)}</ul>
        </section>}

        <section aria-labelledby="cr-members">
          <div className="cr-head"><h3 id="cr-members">On the roster</h3><StatusChip tone="info">{studentCount(roster.members.length)}</StatusChip></div>
          {roster.members.length ? <ul className="cr-list">{roster.members.map(student => <StudentRow key={student.enrollmentId} student={student}
            detail={[student.enrollmentStatus, !student.homeSection && (student.section ? `from ${student.section}` : 'no section')].filter(Boolean).join(' · ')}>
            {student.lockedGrades > 0
              ? <span className="cr-reason">Has submitted grades</span>
              : <Button variant="secondary" aria-label={`Remove ${student.name}`} onClick={() => setRemoving(student)} disabled={locked}>Remove</Button>}
          </StudentRow>)}</ul> : <p className="cr-help">No students are on this roster.</p>}
        </section>

        {roster.removed.length > 0 && <section aria-labelledby="cr-removed">
          <div className="cr-head"><h3 id="cr-removed">Removed from this class</h3></div>
          <p className="cr-help">Still in {row.section}, but not taking this subject.</p>
          <ul className="cr-list">{roster.removed.map(student => <StudentRow key={student.enrollmentId} student={student} detail={student.enrollmentStatus}>
            <Button variant="secondary" aria-label={`Put back ${student.name}`} onClick={() => add(student)} disabled={locked}>Put back</Button>
          </StudentRow>)}</ul>
        </section>}

        {!finalized && <section aria-labelledby="cr-other">
          <div className="cr-head"><h3 id="cr-other">Add another student</h3></div>
          <label className="cr-search">Search this campus and term
            <input type="search" maxLength={200} value={text} onChange={event => setText(event.target.value)} placeholder="Name or student number" autoComplete="off" />
          </label>
          {typed.length >= 2 && !answer && <p className="cr-help" role="status">Searching…</p>}
          {typed.length >= 2 && answer?.error && <p className="notice notice-error" role="alert">{answer.error}</p>}
          {typed.length >= 2 && answer?.items && (answer.items.length
            ? <ul className="cr-list" aria-label="Search results">{answer.items.map(student => <StudentRow key={student.enrollmentId} student={student} detail={student.section}>
              {student.section
                ? <Button variant="secondary" aria-label={`Add ${student.name} from search`} onClick={() => add(student)} disabled={busy}>Add</Button>
                : <span className="cr-reason">No section yet. Place them in Enrolled &amp; Assigned first.</span>}
            </StudentRow>)}</ul>
            : <p className="cr-help" role="status">No other active student matches.</p>)}
          {typed.length >= 2 && answer?.more && <p className="cr-help">Showing the first {answer.items.length}. Type more of the name to narrow it down.</p>}
        </section>}
        <p className="cr-help">A student who is on any class roster cannot change section.</p>
      </>}
    </Drawer>
    <Dialog open={Boolean(removing)} onClose={() => { if (!busy) setRemoving(null); }} title={removing?.missing ? `Mark ${removing.name} as not taking ${title}?` : `Remove ${removing?.name} from ${title}?`}
      actions={<><Button variant="secondary" disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button>
        <Button disabled={busy} onClick={() => remove(removing)}>{removing?.missing ? 'Mark as not taking' : removing?.draftGrades > 0 ? 'Delete drafts and remove' : 'Remove student'}</Button></>}>
      {removing?.missing
        ? <p>Use this when the student already has credit for the subject or takes it elsewhere. They will not be counted as missing from this class. {finalized
          ? 'Grades for this section have been finalized, so you cannot put the student back here afterwards.'
          : 'You can put the student back later.'}</p>
        : <p>{row.teacher} will no longer see this student on the grade sheet. You can put the student back later.</p>}
      {removing?.draftGrades > 0 && <p><strong>{removing.draftGrades} draft grade{removing.draftGrades === 1 ? '' : 's'} will be deleted</strong> and cannot be restored.</p>}
    </Dialog>
  </>;
}
