import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext.jsx';
import { Failure, Pager } from '../EnrollmentWorkspace.jsx';
import { DataTable } from '../ui/DataTable.jsx';
import { Button, Dialog, FilterChip, ProgressMeter } from '../ui/components.jsx';
import { inGroups, loadSections, moveStudents, MOVE_GROUP, previewMove } from './reEnrollmentApi.js';
import { Choice, localToday, options, PAGE_SIZE, SelectAll, students, termName, tickColumn, toggled } from './returningStudentsParts.jsx';

const groups = [['ready', 'Ready'], ['check', 'Check first'], ['cannot', 'Cannot move'], ['done', 'Already done']];
const keyOf = row => row.enrollmentId;
const canTick = row => row.group === 'ready' || row.group === 'check';
const level = value => (value && /^\d+$/.test(value) ? `Grade ${value}` : value);

/** Seats go in list order, the same order the server uses. Returns how many ticked students find their section full. */
export function shortages(rows, sections) {
  const wanted = new Map();
  for (const row of rows) if (row.toSectionId) wanted.set(row.toSectionId, (wanted.get(row.toSectionId) ?? 0) + 1);
  return sections.map(section => ({ ...section, short: (wanted.get(section.id) ?? 0) - Math.max(0, section.free) })).filter(section => section.short > 0);
}

function useSections(campusId, termId, changes) {
  const [state, setState] = useState({ items: [], error: '' });
  useEffect(() => {
    setState({ items: [], error: '' });
    if (!campusId || !termId) return undefined;
    const controller = new AbortController();
    loadSections(campusId, termId, controller.signal).then(result => { if (!controller.signal.aborted) setState({ items: result.items, error: '' }); })
      .catch(failure => { if (!controller.signal.aborted) setState({ items: [], error: failure.message }); });
    return () => controller.abort();
  }, [campusId, termId, changes]);
  return state;
}

export default function MoveToNewTerm({ reference, changes, busy, setBusy }) {
  const [choice, setChoice] = useState({ campusId: reference.campuses.length === 1 ? String(reference.campuses[0].id) : '', sourceTermId: '', targetTermId: '', programId: '', sectionId: '', placement: '' });
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [ticked, setTicked] = useState(new Set());
  const [group, setGroup] = useState('ready');
  const [page, setPage] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const request = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const source = reference.terms.find(term => String(term.id) === choice.sourceTermId);
  const target = reference.terms.find(term => String(term.id) === choice.targetTermId);
  const targets = source ? reference.terms.filter(term => term.startsOn > source.startsOn && term.endsOn >= localToday()) : [];
  const sameYear = Boolean(source && target && source.academicYear === target.academicYear);
  const oldSections = useSections(choice.campusId, choice.sourceTermId, changes);
  const newSections = useSections(choice.campusId, choice.targetTermId, changes);
  const inProgram = section => !choice.programId || String(section.programId) === choice.programId;

  function clear() {
    request.current += 1;
    setPreview(null); setLoading(false); setError(''); setOutcome(null); setTicked(new Set()); setPage(0);
  }
  // A place given back or confirmed in the other tab: the old list would show the wrong students and seats.
  useEffect(clear, [changes]);

  /** Every choice decides who is listed, so changing one clears the list. */
  function choose(changes) {
    const next = { ...choice, ...changes };
    if ('campusId' in changes || 'sourceTermId' in changes || 'programId' in changes) next.sectionId = '';
    if ('sourceTermId' in changes) next.targetTermId = '';
    if (!('placement' in changes) && !('sectionId' in changes)) {
      const to = reference.terms.find(term => String(term.id) === next.targetTermId);
      const from = reference.terms.find(term => String(term.id) === next.sourceTermId);
      next.placement = to && from && to.academicYear === from.academicYear ? 'same_name' : '';
    }
    setChoice(next);
    clear();
  }

  async function show(event) {
    event?.preventDefault();
    const current = ++request.current;
    setLoading(true); setError(''); setOutcome(null); setPreview(null);
    try {
      const data = await previewMove(choice);
      if (current !== request.current) return;
      setPreview(data);
      setTicked(new Set(data.items.filter(row => row.group === 'ready').map(keyOf)));
      setGroup(data.counts.ready || !data.counts.check ? 'ready' : 'check'); setPage(0);
    } catch (failure) {
      if (current === request.current) setError(failure.message);
    } finally {
      if (current === request.current) setLoading(false);
    }
  }

  const chosen = useMemo(() => (preview ? preview.items.filter(row => canTick(row) && ticked.has(keyOf(row))) : []), [preview, ticked]);
  const short = useMemo(() => (preview ? shortages(chosen, preview.sections) : []), [preview, chosen]);
  const without = chosen.filter(row => !row.toSectionId).length + short.reduce((sum, section) => sum + section.short, 0);
  const flagged = chosen.filter(row => row.group === 'check').length;
  const rows = preview?.items.filter(row => row.group === group) ?? [];
  const counts = preview ? Object.fromEntries(groups.map(([key]) => [key, preview.items.filter(row => row.group === key).length])) : {};
  const blankLevels = chosen.filter(row => !row.toLevel).length;

  function apply(results, taken) {
    const byId = new Map(results.map(result => [result.enrollmentId, result]));
    setPreview(current => ({ ...current,
      sections: current.sections.map(section => ({ ...section, free: section.free - (taken.get(section.name) ?? 0) })),
      items: current.items.map(row => {
        const result = byId.get(row.enrollmentId);
        if (!result) return row;
        if (result.result === 'skipped') return { ...row, notMoved: result.reason };
        const text = result.result === 'moved' ? 'Place held.' : result.result === 'moved_without_section' ? 'Place held without a section.' : 'Already has a record for the new term.';
        return { ...row, group: 'done', notMoved: undefined, toSection: result.section, toSectionId: null, reasons: [{ code: 'DONE', text }] };
      }) }));
    // A skipped student stays in the list with the reason, unticked, so the next run does not repeat the refusal.
    setTicked(current => { const next = new Set(current); for (const id of byId.keys()) next.delete(id); return next; });
  }

  async function move() {
    const list = chosen;
    // After a failed group the counts go on from what is already saved.
    const totals = outcome?.failed ? { ...outcome, failed: '' } : { held: 0, without: 0, skipped: 0, already: 0, hasClasses: false, failed: '' };
    setConfirming(false); setBusy(true); setOutcome(null); setError(''); setProgress({ done: 0, total: list.length });
    try {
      await inGroups(list, MOVE_GROUP, part => {
        if (!mounted.current) throw new Error('Stopped.');
        return moveStudents(choice, part);
      }, (results, done) => {
        const taken = new Map();
        for (const result of results) {
          if (result.result === 'skipped') totals.skipped += 1;
          else if (result.result === 'already_done') totals.already += 1;
          else { totals.held += 1; if (result.result === 'moved') taken.set(result.section, (taken.get(result.section) ?? 0) + 1); else totals.without += 1; }
        }
        if (preview.sections.some(section => section.hasClasses && taken.has(section.name))) totals.hasClasses = true;
        apply(results, taken); setProgress({ done, total: list.length });
      });
    } catch (failure) {
      totals.failed = failure.message;
    }
    setOutcome(totals); setProgress(null); setBusy(false);
  }

  const columns = [
    tickColumn({ ticked, toggle: key => setTicked(current => toggled(current, key)), canTick, keyOf, disabled: busy }),
    { key: 'name', header: 'Student', cardTitle: true, render: row => <><strong>{row.name}</strong><span className="ui-table-sub">{row.studentNumber}, {row.program}</span></> },
    { key: 'from', header: 'Old section', render: row => [row.fromSection, level(row.fromLevel)].filter(Boolean).join(', ') || 'None' },
    { key: 'to', header: 'New section', render: row => (row.group === 'cannot' ? null : [row.toSection ?? 'No section', level(row.toLevel)].filter(Boolean).join(', ')) },
    { key: 'reasons', header: 'Notes', render: row => {
      const texts = [row.notMoved && `Not moved. ${row.notMoved}`, ...row.reasons.map(reason => reason.text)].filter(Boolean);
      return texts.length ? <ul className="ret-reasons">{texts.map(text => <li key={text}>{text}</li>)}</ul> : null;
    } },
  ];
  const ready = choice.campusId && choice.sourceTermId && choice.targetTermId && choice.placement;

  return <>
    <p className="ret-lead">Moving holds a place. Students become enrolled after first-week attendance is recorded.</p>
    <form className="ret-choices" onSubmit={show} aria-label="Choose the students to move">
      <Choice label="Campus" value={choice.campusId} disabled={busy} onChange={campusId => choose({ campusId })}><option value="">Choose a campus</option>{options(reference.campuses)}</Choice>
      <Choice label="Old term" value={choice.sourceTermId} disabled={busy} onChange={sourceTermId => choose({ sourceTermId })}><option value="">Choose the old term</option>{options(reference.terms, termName)}</Choice>
      <Choice label="New term" value={choice.targetTermId} disabled={busy || !source} onChange={targetTermId => choose({ targetTermId })}>
        <option value="">{source && !targets.length ? 'No later term is set up' : 'Choose the new term'}</option>{options(targets, termName)}</Choice>
      <Choice label="Program" value={choice.programId} disabled={busy} onChange={programId => choose({ programId })}><option value="">All programs</option>{options(reference.programs)}</Choice>
      <Choice label="Old section" value={choice.sectionId} disabled={busy || !source || !choice.campusId} onChange={sectionId => choose({ sectionId })}><option value="">All sections</option>{options(oldSections.items.filter(inProgram))}</Choice>
      <Choice label="New section" value={choice.placement} disabled={busy || !target || !choice.campusId} onChange={placement => choose({ placement })}>
        <option value="">Choose the new section</option>
        {sameYear && <option value="same_name">Same section name</option>}
        <option value="none">Decide later, place one by one</option>
        {options(newSections.items.filter(inProgram), section => `${section.name}, ${section.available > 0 ? `${section.available} free` : 'full'}`)}
      </Choice>
      <Button type="submit" disabled={busy || loading || !ready}>{loading ? 'Checking…' : 'Show students'}</Button>
    </form>
    <Failure error={oldSections.error || newSections.error || error} />
    {loading && <p role="status">Checking the students of the old term…</p>}

    {progress && <div className="ret-progress" role="status"><ProgressMeter label="Moving students. Keep this page open." value={progress.done} max={progress.total} valueText={`${progress.done} of ${progress.total}`} /></div>}
    {outcome && <Outcome outcome={outcome} choice={choice} left={chosen.length} onRetry={move} />}

    {preview && <>
      <div className="ret-notices">
        {!preview.failingMarkSet && <p>No failing mark is set for the old term, so low grades are not pointed out.</p>}
        {preview.neverEnrolled > 0 && <p>{preview.neverEnrolled === 1 ? '1 active student of this campus has' : `${preview.neverEnrolled} active students of this campus have`} no enrollment in any term and cannot be listed here. Enroll them through the Applicant Intake Form.</p>}
      </div>
      <div className="ret-toolbar">
        <div className="ret-chips" role="group" aria-label="Show">{groups.map(([key, label]) => <FilterChip key={key} selected={group === key} count={counts[key]} onClick={() => { setGroup(key); setPage(0); }}>{label}</FilterChip>)}</div>
        {(group === 'ready' || group === 'check') && rows.length > 0 && <SelectAll rows={rows} ticked={ticked} setTicked={setTicked} keyOf={keyOf} disabled={busy}>Choose all {rows.length} in this list</SelectAll>}
      </div>
      {rows.length ? <>
        <DataTable className="ret-table" label={groups.find(([key]) => key === group)[1]} columns={columns} rows={rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)} rowKey={keyOf} />
        {rows.length > PAGE_SIZE && <Pager page={Math.min(page, Math.ceil(rows.length / PAGE_SIZE) - 1)} total={rows.length} size={PAGE_SIZE} onChange={setPage} />}
      </> : <p className="ret-empty">{preview.items.length ? 'No students in this list.' : 'No students were found in the old term for these choices.'}</p>}
      <div className="ret-actions">
        <p aria-live="polite">{chosen.length ? <><strong>{students(chosen.length)} chosen.</strong>{short.map(section => ` ${section.name} is short of ${section.short === 1 ? '1 seat' : `${section.short} seats`}.`)}{without > 0 && ` ${without} will have no section and must be placed one by one after confirmation.`}</> : 'No students chosen.'}</p>
        <Button disabled={busy || !chosen.length} onClick={() => setConfirming(true)}>Move {chosen.length ? students(chosen.length) : 'students'}</Button>
      </div>
    </>}

    <Dialog open={confirming} title={`Move ${students(chosen.length)}?`} onClose={() => setConfirming(false)}
      actions={<><Button variant="secondary" onClick={() => setConfirming(false)}>Cancel</Button><Button onClick={move}>Move {students(chosen.length)}</Button></>}>
      <p>From {source && termName(source)} to {target && termName(target)}.</p>
      <ul className="ret-summary">
        <li>{chosen.length - without} will hold a place in a section.</li>
        {without > 0 && <li>{without} will hold a place without a section. Place them one by one after confirmation.</li>}
        {flagged > 0 && <li>{flagged} {flagged === 1 ? 'is' : 'are'} from Check first. By moving them you accept the notes shown.</li>}
        {blankLevels > 0 && <li>{blankLevels} {blankLevels === 1 ? 'has' : 'have'} no grade level on record.</li>}
      </ul>
      <p>No one becomes enrolled yet. A place can be given back under Confirm arrivals.</p>
    </Dialog>
  </>;
}

function Outcome({ outcome, choice, left, onRetry }) {
  const registrar = useAuth()?.roles?.includes('registrar');
  const { held, without, skipped, already, hasClasses, failed } = outcome;
  return <>
    {failed && <div className="notice notice-error" role="alert">{failed} {left > 0 && `${students(left)} not moved yet.`}{left > 0 && <Button variant="secondary" className="ret-retry" onClick={onRetry}>Try again</Button>}</div>}
    <div className="notice ret-outcome" role="status">
      <strong>{held === 1 ? '1 place is held.' : `${held} places are held.`}</strong>
      {without > 0 && ` ${without} without a section.`}
      {already > 0 && ` ${already} already had a record for the new term.`}
      {skipped > 0 && ` ${students(skipped)} could not be moved. The reason is in the list.`}
      {hasClasses && (registrar
        ? <> Some sections already have classes. Add the new students to them in <Link to={`/academic/assignments?termId=${choice.targetTermId}&campusId=${choice.campusId}`}>Teacher & Adviser Assignments</Link>.</>
        : ' Some sections already have classes. A Registrar can add the new students to them in Teacher & Adviser Assignments.')}
    </div>
  </>;
}
