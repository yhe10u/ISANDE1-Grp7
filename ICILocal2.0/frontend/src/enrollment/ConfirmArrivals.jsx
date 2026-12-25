import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Failure, Pager, useResource } from '../EnrollmentWorkspace.jsx';
import { DataTable } from '../ui/DataTable.jsx';
import { Button, Dialog, ProgressMeter, StatusChip } from '../ui/components.jsx';
import { formatDay, parseStamp } from './applicantDates.js';
import { ARRIVAL_GROUP, confirmArrivals, inGroups, loadArrivals, releasePlaces } from './reEnrollmentApi.js';
import { Choice, localToday, options, PAGE_SIZE, SelectAll, students, termName, tickColumn, toggled } from './returningStudentsParts.jsx';

const NO_SECTION = 'none';
const keyOf = row => row.id;
const listName = row => `${row.lastName}, ${row.firstName}`;
const places = count => (count === 1 ? '1 place' : `${count} places`);
const complete = row => row.requirementsStatus === 'Complete';
const holdsPlace = row => row.enrollmentStatus === 'provisional';

const dayText = value => formatDay(parseStamp(value));

/** The last approved day that is not in the future: today during the first week, afterwards its last day. Empty when there is none. */
export function latestApproved(dates, today = localToday()) {
  return [[dates?.startsOn, dates?.endsOn], [dates?.orientationStartsOn, dates?.orientationEndsOn]]
    .map(([from, to]) => (from && from <= today ? (to < today ? to : today) : '')).sort().at(-1);
}

export default function ConfirmArrivals({ reference, busy, setBusy, onChanged }) {
  const [choice, setChoice] = useState({ campusId: reference.campuses.length === 1 ? String(reference.campuses[0].id) : '', termId: '', programId: '' });
  const [section, setSection] = useState('');
  const [pickedDate, setPickedDate] = useState(null);
  const [state, setState] = useState({ rows: null, loading: false, error: '' });
  const [revision, setRevision] = useState(0);
  const [ticked, setTicked] = useState(new Set());
  const [refused, setRefused] = useState(new Map());
  const [page, setPage] = useState(0);
  const [dialog, setDialog] = useState('');
  const [reason, setReason] = useState('');
  const [progress, setProgress] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const chosenList = choice.campusId && choice.termId;
  const dates = useResource(chosenList ? `/api/enrollment/attendance-window?campusId=${choice.campusId}&termId=${choice.termId}` : null);
  const datesSet = Boolean(dates.data?.configured);
  const date = pickedDate ?? latestApproved(dates.data);

  useEffect(() => {
    if (!choice.campusId || !choice.termId) { setState({ rows: null, loading: false, error: '' }); return undefined; }
    let current = true;
    setState(previous => ({ ...previous, loading: true, error: '' }));
    loadArrivals(choice).then(rows => { if (current) setState({ rows, loading: false, error: '' }); })
      .catch(failure => { if (current) setState({ rows: null, loading: false, error: failure.message }); });
    return () => { current = false; };
  }, [choice, revision]);

  function choose(changes) {
    setChoice({ ...choice, ...changes });
    // Each campus and term has its own approved dates.
    if (!('programId' in changes)) setPickedDate(null);
    setSection(''); setTicked(new Set()); setRefused(new Map()); setOutcome(null); setPage(0);
    setState({ rows: null, loading: false, error: '' });
  }

  const sections = useMemo(() => [...new Map((state.rows ?? []).filter(row => row.sectionId).map(row => [row.sectionId, { id: row.sectionId, name: row.section }])).values()]
    .sort((a, b) => a.name.localeCompare(b.name)), [state.rows]);
  const rows = (state.rows ?? []).filter(row => !section || (section === NO_SECTION ? !row.sectionId : String(row.sectionId) === section));
  const canConfirm = row => complete(row) && datesSet;
  // A no-show often has incomplete documents, so a held place can still be ticked to give it back.
  const canTick = row => canConfirm(row) || holdsPlace(row);
  const chosen = rows.filter(row => canTick(row) && ticked.has(keyOf(row)));
  const present = chosen.filter(canConfirm);
  const held = chosen.filter(holdsPlace);

  async function run(list, send, verb) {
    const totals = { saved: 0, skipped: 0, verb, failed: '' };
    setDialog(''); setBusy(true); setOutcome(null); setProgress({ done: 0, total: list.length });
    const reasons = new Map();
    const saved = new Set();
    try {
      await inGroups(list, ARRIVAL_GROUP, part => {
        if (!mounted.current) throw new Error('Stopped.');
        return send(part);
      }, (results, count) => {
        for (const result of results) {
          if (result.result === 'skipped') { totals.skipped += 1; reasons.set(result.applicationId, result.reason); }
          else { totals.saved += 1; saved.add(result.applicationId); }
        }
        setProgress({ done: count, total: list.length });
      });
    } catch (failure) {
      totals.failed = failure.message;
    }
    setTicked(current => new Set([...current].filter(id => !saved.has(id) && !reasons.has(id))));
    setRefused(reasons); setOutcome(totals); setProgress(null); setBusy(false); setReason('');
    // Versions and seats changed, so the list is read again. After a failed request the group may still have been saved.
    setRevision(value => value + 1);
    if (totals.saved || totals.failed) onChanged();
  }

  const columns = [
    tickColumn({ ticked, toggle: key => setTicked(current => toggled(current, key)), canTick, keyOf, nameOf: listName, disabled: busy || state.loading }),
    { key: 'name', header: 'Student', cardTitle: true, render: row => <><strong>{listName(row)}</strong><span className="ui-table-sub">{[row.studentNumber, row.program].filter(Boolean).join(', ')}</span></> },
    { key: 'section', header: 'Section', render: row => row.section ?? 'No section' },
    { key: 'place', header: 'Place', render: row => (holdsPlace(row) ? 'Held' : 'New applicant') },
    { key: 'documents', header: 'Documents', render: row => (complete(row) ? <StatusChip tone="success">Complete</StatusChip>
      : <Link className="ui-table-link" to={`/enrollment/queue?applicationId=${row.id}&tab=requirements`} aria-label={`Open checklist: ${listName(row)}`}>Incomplete, open checklist</Link>) },
    { key: 'note', header: 'Notes', render: row => refused.get(row.id) ?? (row.attendancePresent ? 'Already marked present.' : null) },
  ];
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const shown = Math.min(page, lastPage);

  return <>
    <p className="ret-lead">Choose the students who came to school. This records them as present on the date and confirms their enrollment.</p>
    <div className="ret-choices" role="group" aria-label="Choose the students to confirm">
      <Choice label="Campus" value={choice.campusId} disabled={busy} onChange={campusId => choose({ campusId })}><option value="">Choose a campus</option>{options(reference.campuses)}</Choice>
      <Choice label="Term" value={choice.termId} disabled={busy} onChange={termId => choose({ termId })}><option value="">Choose a term</option>{options(reference.terms, termName)}</Choice>
      <Choice label="Program" value={choice.programId} disabled={busy} onChange={programId => choose({ programId })}><option value="">All programs</option>{options(reference.programs)}</Choice>
      <Choice label="Section" value={section} disabled={busy || !state.rows} onChange={value => { setSection(value); setTicked(new Set()); setPage(0); }}>
        <option value="">All sections</option><option value={NO_SECTION}>No section</option>{options(sections)}</Choice>
      <label className="ret-choice">Date present<input type="date" value={date} max={localToday()} disabled={busy} aria-describedby={datesSet ? 'ret-dates' : undefined} onChange={event => setPickedDate(event.target.value)} /></label>
      {datesSet && <p id="ret-dates" className="ret-dates">First-week dates: {dayText(dates.data.startsOn)} to {dayText(dates.data.endsOn)}.{dates.data.orientationStartsOn && ` Orientation: ${dayText(dates.data.orientationStartsOn)} to ${dayText(dates.data.orientationEndsOn)}.`}</p>}
    </div>
    <Failure error={state.error} reload={() => setRevision(value => value + 1)} />
    <Failure error={dates.error} reload={dates.reload} />
    {dates.data && !datesSet && <div className="notice" role="status">Set the first-week dates first. Until then no one can be confirmed. <Link to="/enrollment/attendance">Open First-Week Attendance</Link></div>}
    {state.loading && !state.rows && <p role="status">Loading students…</p>}

    {progress && <div className="ret-progress" role="status"><ProgressMeter label="Saving. Keep this page open." value={progress.done} max={progress.total} valueText={`${progress.done} of ${progress.total}`} /></div>}
    {outcome?.failed && <div className="notice notice-error" role="alert">{outcome.failed} Check the list, then try again.</div>}
    {outcome && <div className="notice ret-outcome" role="status"><strong>{students(outcome.saved)} {outcome.verb}.</strong>{outcome.skipped > 0 && ` ${students(outcome.skipped)} not changed. The reason is in the list.`}</div>}

    {state.rows && <>
      {rows.length ? <>
        <div className="ret-toolbar"><SelectAll rows={rows.filter(canConfirm)} ticked={ticked} setTicked={setTicked} keyOf={keyOf} disabled={busy || state.loading}>Choose all {rows.filter(canConfirm).length} with complete documents</SelectAll></div>
        <DataTable className="ret-table" label="Students to confirm" columns={columns} rows={rows.slice(shown * PAGE_SIZE, (shown + 1) * PAGE_SIZE)} rowKey={keyOf} />
        {rows.length > PAGE_SIZE && <Pager page={shown} total={rows.length} size={PAGE_SIZE} onChange={setPage} />}
        <div className="ret-actions">
          <p aria-live="polite">{chosen.length ? `${students(chosen.length)} chosen.` : 'No students chosen.'}{chosen.length > present.length && ` ${chosen.length - present.length} cannot be confirmed yet.`}</p>
          <Button variant="secondary" disabled={busy || state.loading || !held.length} onClick={() => setDialog('release')}>Give back {held.length ? places(held.length) : 'places'}</Button>
          <Button disabled={busy || state.loading || !present.length || !date} onClick={() => setDialog('confirm')}>Confirm {present.length ? students(present.length) : 'students'}</Button>
        </div>
      </> : <p className="ret-empty">No students are waiting for these choices.</p>}
    </>}

    <Dialog open={dialog === 'confirm'} title={`Confirm ${students(present.length)}?`} onClose={() => setDialog('')}
      actions={<><Button variant="secondary" onClick={() => setDialog('')}>Cancel</Button><Button onClick={() => run(present, part => confirmArrivals(date, part), 'confirmed')}>Confirm present students</Button></>}>
      <p>They are recorded as present on {dayText(date)} and become enrolled. A student already marked present within the approved dates gets no second mark. A student marked absent on this date is left out.</p>
    </Dialog>
    <Dialog open={dialog === 'release'} title={`Give back ${places(held.length)}?`} onClose={() => setDialog('')}
      actions={<><Button variant="secondary" onClick={() => setDialog('')}>Cancel</Button><Button disabled={!reason.trim()} onClick={() => run(held, part => releasePlaces(reason.trim(), part), held.length === 1 ? 'gave back a place' : 'gave back their places')}>Give back</Button></>}>
      <p>The seats become free. Records of the old term stay. The students can be moved again.</p>
      <label className="ret-reason">Reason<textarea rows={3} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></label>
    </Dialog>
  </>;
}
