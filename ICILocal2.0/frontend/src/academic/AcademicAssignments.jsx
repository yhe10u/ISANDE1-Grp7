import { useEffect, useMemo, useRef, useState } from 'react';
import { Failure } from '../EnrollmentWorkspace.jsx';
import { Button, Dialog, StatTile, StatusChip } from '../ui/components.jsx';
import ClassRoster, { studentCount } from './ClassRoster.jsx';
import {
  assignAdviser,
  assignTeacher,
  createClassOffering,
  loadAssignmentCatalog,
  loadAssignments,
  syncClassMembers,
} from './assignmentApi.js';
import '../ui/redesign-screens.css';
import './assignments.css';

function optionValue(value) {
  return value == null ? '' : String(value);
}

function requestError(error) {
  if (error?.status === 409) return 'This assignment was changed by another user. Reload the records and try again.';
  if (error?.status === 403) return 'You are not authorized to manage academic assignments.';
  return error?.message || 'The academic assignment request failed.';
}

function SelectField({ label, value, options, onChange, disabled, children }) {
  return (
    <label className="rd-field assignment-field">
      {label}
      <select value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
        {children || options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
  );
}

export default function AcademicAssignments() {
  const [catalog, setCatalog] = useState({ years: [], terms: [], campuses: [] });
  const [filters, setFilters] = useState({ academicYearId: '', termId: '', campusId: '' });
  const [data, setData] = useState(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newOffering, setNewOffering] = useState({ sectionId: '', subjectId: '', teacherId: '' });
  const [teacherChoices, setTeacherChoices] = useState({});
  const [adviserChoices, setAdviserChoices] = useState({});
  const [rosterRow, setRosterRow] = useState(null);
  const [rosterChanged, setRosterChanged] = useState(false);
  const openRoster = useRef(null);
  const latestFilters = useRef(filters);
  latestFilters.current = filters;
  const lastLoad = useRef(0);
  const message = useRef(null);
  const focusMessage = useRef(false);
  const [fillingSection, setFillingSection] = useState(null);
  // Enrolled & Assigned links here with ?termId=&campusId= after a late placement. Read once on arrival.
  const requested = useRef(new URLSearchParams(window.location.search));

  async function loadCatalog() {
    setLoadingCatalog(true);
    setError('');
    try {
      const result = await loadAssignmentCatalog();
      setCatalog(result);
      const wantedTerm = result.terms.find(term => optionValue(term.id) === requested.current.get('termId'));
      const wantedCampus = result.campuses.find(campus => optionValue(campus.id) === requested.current.get('campusId'));
      setFilters(current => ({
        academicYearId: current.academicYearId || optionValue(wantedTerm ? wantedTerm.academic_year_id ?? wantedTerm.academicYearId : result.years[0]?.id),
        termId: current.termId || optionValue((wantedTerm || result.terms[0])?.id),
        campusId: current.campusId || optionValue((wantedCampus || result.campuses[0])?.id),
      }));
    } catch (requestFailure) {
      setError(requestError(requestFailure));
    } finally {
      setLoadingCatalog(false);
    }
  }

  /**
   * `inPlace` refreshes after a roster change: the tables stay on screen, so focus and scroll position survive, and teacher or
   * adviser choices that are not saved yet are kept.
   */
  async function load({ inPlace = false } = {}) {
    const filters = latestFilters.current;
    const request = ++lastLoad.current;
    if (!filters.academicYearId || !filters.termId || !filters.campusId) {
      setData(null);
      return;
    }
    if (!inPlace) {
      setLoading(true);
      setError('');
    }
    try {
      const result = await loadAssignments(filters);
      if (request !== lastLoad.current) return;
      setData(result);
      setNewOffering(current => ({
        ...current,
        sectionId: current.sectionId || optionValue(result.sections[0]?.id),
        subjectId: current.subjectId || optionValue(result.subjects[0]?.id),
        teacherId: current.teacherId || optionValue(result.teachers[0]?.id),
      }));
      if (!inPlace) {
        setTeacherChoices({});
        setAdviserChoices({});
      }
    } catch (requestFailure) {
      if (request !== lastLoad.current) return;
      if (!inPlace) setData(null);
      setError(requestError(requestFailure));
    } finally {
      if (request === lastLoad.current) setLoading(false);
    }
  }

  useEffect(() => {
    loadCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.academicYearId, filters.termId, filters.campusId]);

  const terms = useMemo(
    () =>
      catalog.terms.filter(
        term =>
          !filters.academicYearId ||
          optionValue(term.academic_year_id ?? term.academicYearId) === filters.academicYearId
      ),
    [catalog.terms, filters.academicYearId]
  );

  // Detect live adviser & teacher overlaps BEFORE saving
  const overlapAnalysis = useMemo(() => {
    if (!data) {
      return {
        adviserOverlaps: new Map(),
        teacherOverlaps: new Map(),
        newOfferingWarnings: [],
        totalOverlaps: 0,
      };
    }

    const adviserOverlaps = new Map();
    const effectiveAdviserBySection = data.sections.map(sec => ({
      sectionId: sec.id,
      sectionName: sec.name,
      adviserId: adviserChoices[sec.id] !== undefined ? adviserChoices[sec.id] : optionValue(sec.adviserId),
    }));

    for (const entry of effectiveAdviserBySection) {
      if (!entry.adviserId) continue;
      const others = effectiveAdviserBySection
        .filter(other => other.sectionId !== entry.sectionId && other.adviserId === entry.adviserId)
        .map(other => other.sectionName);
      if (others.length > 0) {
        adviserOverlaps.set(
          entry.sectionId,
          `Overlap: already advising ${others.join(', ')} in this term.`
        );
      }
    }

    const teacherOverlaps = new Map();
    const effectiveClasses = data.classes.map(cls => ({
      classId: cls.classId,
      sectionId: cls.sectionId,
      section: cls.section,
      subjectCode: cls.subjectCode,
      teacherId: teacherChoices[cls.classId] !== undefined ? teacherChoices[cls.classId] : optionValue(cls.teacherId),
    }));

    for (const cls of effectiveClasses) {
      if (!cls.teacherId) continue;
      const sameSection = effectiveClasses.filter(
        other => other.classId !== cls.classId && other.sectionId === cls.sectionId && other.teacherId === cls.teacherId
      );
      if (sameSection.length > 0) {
        teacherOverlaps.set(
          cls.classId,
          `Overlap: also assigned to ${sameSection.map(o => o.subjectCode).join(', ')} in ${cls.section}.`
        );
      }
    }

    const newOfferingWarnings = [];
    if (newOffering.sectionId && newOffering.subjectId) {
      const duplicateSubject = data.classes.find(
        cls =>
          optionValue(cls.sectionId) === optionValue(newOffering.sectionId) &&
          optionValue(cls.subjectId) === optionValue(newOffering.subjectId)
      );
      if (duplicateSubject) {
        newOfferingWarnings.push(
          `Overlap: ${duplicateSubject.section} already has an offering for ${duplicateSubject.subjectCode}.`
        );
      }
    }
    if (newOffering.sectionId && newOffering.teacherId) {
      const teacherInSection = data.classes.filter(
        cls =>
          optionValue(cls.sectionId) === optionValue(newOffering.sectionId) &&
          optionValue(cls.teacherId) === optionValue(newOffering.teacherId)
      );
      if (teacherInSection.length > 0) {
        newOfferingWarnings.push(
          `Overlap: selected teacher already teaches ${teacherInSection.map(c => c.subjectCode).join(', ')} in this section.`
        );
      }
    }

    const totalOverlaps =
      adviserOverlaps.size + teacherOverlaps.size + (newOfferingWarnings.length > 0 ? 1 : 0);

    return { adviserOverlaps, teacherOverlaps, newOfferingWarnings, totalOverlaps };
  }, [data, adviserChoices, teacherChoices, newOffering]);

  function updateFilter(key, value) {
    setFilters(current => ({ ...current, [key]: value, ...(key === 'academicYearId' ? { termId: '' } : {}) }));
  }

  async function refresh(message) {
    await load();
    setNotice(message);
  }

  // The list behind the drawer is only reloaded once the drawer closes, so it does not flicker with every change.
  function closeRoster() {
    openRoster.current = null;
    setRosterRow(null);
    if (!rosterChanged) return;
    setRosterChanged(false);
    load({ inPlace: true });
  }

  function showRoster(row) {
    openRoster.current = row.classId;
    setNotice('');
    setRosterRow(row);
  }

  function rosterSaved(row, outcome) {
    if (openRoster.current === row.classId) {
      setRosterChanged(true);
      return;
    }
    // The drawer was closed while the change was still being saved, so the outcome is shown here.
    setNotice(outcome.notice || '');
    setError(outcome.error || '');
    load({ inPlace: true });
  }

  // After "Add to rosters" the button that was pressed is usually gone, so focus moves to the outcome once the dialog has closed.
  useEffect(() => {
    if (busy || !focusMessage.current) return;
    focusMessage.current = false;
    message.current?.focus();
  }, [busy]);

  async function saveTeacher(row) {
    const teacherId = teacherChoices[row.classId] || optionValue(row.teacherId);
    if (!teacherId) return;
    setBusy(`teacher-${row.classId}`);
    setError('');
    try {
      await assignTeacher(row.classId, {
        academicYearId: Number(filters.academicYearId),
        termId: Number(filters.termId),
        teacherId: Number(teacherId),
        version: row.version,
      });
      await refresh('Subject Teacher assignment saved.');
    } catch (requestFailure) {
      setError(requestError(requestFailure));
    } finally {
      setBusy('');
    }
  }

  async function saveAdviser(row) {
    const adviserId = adviserChoices[row.id];
    setBusy(`adviser-${row.id}`);
    setError('');
    try {
      await assignAdviser(row.id, {
        academicYearId: Number(filters.academicYearId),
        termId: Number(filters.termId),
        adviserId: adviserId ? Number(adviserId) : null,
        version: row.version,
      });
      await refresh('Teacher Adviser assignment saved.');
    } catch (requestFailure) {
      setError(requestError(requestFailure));
    } finally {
      setBusy('');
    }
  }

  /** Adds the section's late students to each of its classes that lacks them. Already added students stay if a later class fails. */
  async function fillSection(section) {
    setBusy(`fill-${section.id}`);
    setError('');
    setNotice('');
    let classes = 0;
    let failure = null;
    try {
      for (const row of data.classes.filter(item => item.sectionId === section.id && item.missingCount > 0)) {
        const result = await syncClassMembers(row.classId, filters);
        if (result.addedMembers > 0) classes += 1;
      }
    } catch (requestFailure) {
      failure = requestFailure;
    }
    const done = `${section.name}: ${classes} class roster${classes === 1 ? '' : 's'} updated.`;
    await load({ inPlace: true });
    setNotice(classes || !failure ? done : '');
    if (failure) setError(requestError(failure));
    focusMessage.current = true;
    setFillingSection(null);
    setBusy('');
  }

  async function submitOffering(event) {
    event.preventDefault();
    setBusy('create');
    setError('');
    try {
      await createClassOffering({
        academicYearId: Number(filters.academicYearId),
        termId: Number(filters.termId),
        sectionId: Number(newOffering.sectionId),
        subjectId: Number(newOffering.subjectId),
        teacherId: Number(newOffering.teacherId),
      });
      setNewOffering({ sectionId: '', subjectId: '', teacherId: '' });
      await refresh('Class offering created.');
    } catch (requestFailure) {
      setError(requestError(requestFailure));
    } finally {
      setBusy('');
    }
  }

  const disabled = loadingCatalog || loading || Boolean(busy);
  const lateStudents = data ? data.sections.reduce((sum, row) => sum + (row.missingStudents || 0), 0) : 0;
  const unassignedAdvisers = data ? data.sections.filter(row => !row.adviserId).length : 0;

  return (
    <div className="rd-screen academic-workspace">
      <header className="rd-heading">
        <p className="eyebrow">Academic Records</p>
        <h1>Teacher &amp; Adviser Assignments</h1>
        <p>Manage section advisers and class offerings in a two-pane workspace with live overlap checks before saving.</p>
      </header>

      <div ref={message} tabIndex={-1} className="cr-message">
        {notice && (
          <div className="notice" role="status">
            {notice}
          </div>
        )}
        {error && <Failure error={error} reload={() => load()} />}
      </div>

      {/* Compact scope bar */}
      <section className="rd-bar" aria-label="Academic context">
        <SelectField
          label="Academic year"
          value={filters.academicYearId}
          disabled={disabled}
          onChange={value => updateFilter('academicYearId', value)}
        >
          <option value="">Select academic year</option>
          {catalog.years.map(year => (
            <option key={year.id} value={year.id}>
              {year.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Term"
          value={filters.termId}
          disabled={disabled}
          onChange={value => updateFilter('termId', value)}
        >
          <option value="">Select term</option>
          {terms.map(term => (
            <option key={term.id} value={term.id}>
              {term.name} ({term.code})
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Campus"
          value={filters.campusId}
          disabled={disabled}
          onChange={value => updateFilter('campusId', value)}
        >
          <option value="">Select campus</option>
          {catalog.campuses.map(campus => (
            <option key={campus.id} value={campus.id}>
              {campus.name}
            </option>
          ))}
        </SelectField>
        {data && (
          <div className="rd-bar-right">
            <StatusChip tone={overlapAnalysis.totalOverlaps > 0 ? 'attention' : 'success'}>
              {overlapAnalysis.totalOverlaps > 0
                ? `${overlapAnalysis.totalOverlaps} overlap${overlapAnalysis.totalOverlaps === 1 ? '' : 's'} flagged`
                : 'No overlaps'}
            </StatusChip>
          </div>
        )}
      </section>

      {loadingCatalog && <p role="status">Loading academic context…</p>}
      {loading && <p role="status">Loading assignments…</p>}

      {!loadingCatalog && !loading && data && (
        <>
          <section className="rd-tiles cr-tiles" aria-label="Assignments summary">
            <StatTile label="Sections" value={String(data.sections.length)} />
            <StatTile label="Class offerings" value={String(data.classes.length)} />
            <StatTile
              label="Unassigned advisers"
              value={String(unassignedAdvisers)}
              tone={unassignedAdvisers > 0 ? 'attention' : 'success'}
            />
            <StatTile
              label="Overlaps flagged"
              value={String(overlapAnalysis.totalOverlaps)}
              tone={overlapAnalysis.totalOverlaps > 0 ? 'attention' : 'success'}
            />
            <StatTile
              label="Students missing from a roster"
              value={String(lateStudents)}
              tone={lateStudents > 0 ? 'attention' : 'success'}
            />
          </section>

          {/* Two-pane workspace: Left = Section Advisers, Right = Class Offerings + Create */}
          <div className="rd-two-pane">
            <section className="rd-card" aria-labelledby="section-assignments-heading">
              <div className="rd-card-head">
                <div>
                  <h2 id="section-assignments-heading">Section assignments</h2>
                  <p>Assign one Teacher Adviser per section. Duplicate advisers are flagged before saving.</p>
                </div>
                <StatusChip tone="info">{data.sections.length} sections</StatusChip>
              </div>
              <div className="rd-table-wrap">
                <table className="rd-table">
                  <thead>
                    <tr>
                      <th>Section</th>
                      <th>Details</th>
                      <th>Teacher Adviser</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sections.length ? (
                      data.sections.map(row => {
                        const overlap = overlapAnalysis.adviserOverlaps.get(row.id);
                        return (
                          <tr key={row.id} className={overlap ? 'is-overlap' : undefined}>
                            <td>
                              <span className="rd-primary">{row.name}</span>
                              <span className="rd-sub">{row.gradeLevel}</span>
                              {row.missingStudents > 0 && (
                                <div className="cr-late">
                                  <StatusChip tone="attention">{studentCount(row.missingStudents)} not on every roster</StatusChip>
                                  <Button
                                    variant="secondary"
                                    aria-label={`Add late students to the ${row.name} rosters`}
                                    onClick={() => setFillingSection(row)}
                                    disabled={disabled}
                                  >
                                    Add to rosters
                                  </Button>
                                </div>
                              )}
                            </td>
                            <td>
                              <span>{row.room || 'Not recorded'}</span>
                              <span className="rd-sub">Cap {row.capacity}</span>
                            </td>
                            <td>
                              <select
                                aria-label={`Teacher Adviser for ${row.name}`}
                                value={adviserChoices[row.id] ?? optionValue(row.adviserId)}
                                onChange={event =>
                                  setAdviserChoices(current => ({ ...current, [row.id]: event.target.value }))
                                }
                                disabled={disabled}
                                style={{ minHeight: 36, margin: 0, width: '100%', minWidth: 150 }}
                              >
                                <option value="">Unassigned</option>
                                {data.advisers.map(person => (
                                  <option key={person.id} value={person.id}>
                                    {person.name}
                                  </option>
                                ))}
                              </select>
                              {overlap && <div className="rd-overlap-note">{overlap}</div>}
                            </td>
                            <td>
                              <Button variant="secondary" onClick={() => saveAdviser(row)} disabled={disabled}>
                                Save adviser
                              </Button>
                            </td>
                          </tr>
                        );
                      })
                    ) : (
                      <tr>
                        <td colSpan="4">No sections found for this academic context.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <div className="rd-drawer-stack">
              <section className="rd-card" aria-labelledby="class-offerings-heading">
                <div className="rd-card-head">
                  <div>
                    <h2 id="class-offerings-heading">Class offerings</h2>
                    <p>Assign Subject Teachers to section offerings. Same-section overlaps are flagged before saving.</p>
                  </div>
                  <StatusChip tone="info">{data.classes.length} classes</StatusChip>
                </div>
                <div className="rd-table-wrap">
                  <table className="rd-table">
                    <thead>
                      <tr>
                        <th>Section</th>
                        <th>Subject</th>
                        <th>Subject Teacher</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.classes.length ? (
                        data.classes.map(row => {
                          const overlap = overlapAnalysis.teacherOverlaps.get(row.classId);
                          return (
                            <tr key={row.classId} className={overlap ? 'is-overlap' : undefined}>
                              <td>{row.section}</td>
                              <td>
                                <span className="rd-primary">{row.subjectCode}</span>
                                <span className="rd-sub">{row.subject}</span>
                                <div className="cr-late">
                                  <Button
                                    variant="secondary"
                                    aria-label={`${studentCount(row.memberCount ?? 0)}, open roster for ${row.section} ${row.subjectCode}`}
                                    onClick={() => showRoster(row)}
                                    disabled={disabled}
                                  >
                                    {studentCount(row.memberCount ?? 0)}
                                  </Button>
                                  {row.missingCount > 0 && <StatusChip tone="attention">{row.missingCount} missing</StatusChip>}
                                </div>
                              </td>
                              <td>
                                <select
                                  aria-label={`Subject Teacher for ${row.section} ${row.subjectCode}`}
                                  value={teacherChoices[row.classId] ?? optionValue(row.teacherId)}
                                  onChange={event =>
                                    setTeacherChoices(current => ({ ...current, [row.classId]: event.target.value }))
                                  }
                                  disabled={disabled}
                                  style={{ minHeight: 36, margin: 0, width: '100%', minWidth: 150 }}
                                >
                                  {data.teachers.map(person => (
                                    <option key={person.id} value={person.id}>
                                      {person.name}
                                    </option>
                                  ))}
                                </select>
                                {overlap && <div className="rd-overlap-note">{overlap}</div>}
                              </td>
                              <td>
                                <Button variant="secondary" onClick={() => saveTeacher(row)} disabled={disabled}>
                                  Save teacher
                                </Button>
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan="4">No class offerings found for this academic context.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="rd-card" aria-labelledby="create-offering-heading">
                <div className="rd-card-head">
                  <div>
                    <h2 id="create-offering-heading">Create class offering</h2>
                    <p>Add a subject offering to a section and assign its teacher.</p>
                  </div>
                </div>
                <form className="rd-card-body" onSubmit={submitOffering}>
                  {overlapAnalysis.newOfferingWarnings.length > 0 && (
                    <div className="rd-overlap-banner" role="note" aria-label="Overlap warning">
                      <strong>Check overlap before saving</strong>
                      {overlapAnalysis.newOfferingWarnings.map((warning, idx) => (
                        <span key={idx}>{warning}</span>
                      ))}
                    </div>
                  )}
                  <div className="rd-inline-form">
                    <SelectField
                      label="Section"
                      value={newOffering.sectionId}
                      disabled={disabled}
                      onChange={value => setNewOffering(current => ({ ...current, sectionId: value }))}
                      options={data.sections.map(row => ({ id: row.id, label: row.name }))}
                    />
                    <SelectField
                      label="Subject"
                      value={newOffering.subjectId}
                      disabled={disabled}
                      onChange={value => setNewOffering(current => ({ ...current, subjectId: value }))}
                      options={data.subjects.map(row => ({ id: row.id, label: `${row.code} — ${row.name}` }))}
                    />
                    <SelectField
                      label="Subject Teacher"
                      value={newOffering.teacherId}
                      disabled={disabled}
                      onChange={value => setNewOffering(current => ({ ...current, teacherId: value }))}
                      options={data.teachers.map(row => ({ id: row.id, label: row.name }))}
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={disabled || !newOffering.sectionId || !newOffering.subjectId || !newOffering.teacherId}
                    >
                      Create offering
                    </Button>
                  </div>
                </form>
              </section>
            </div>
          </div>
        </>
      )}

      {rosterRow && <ClassRoster row={rosterRow} filters={filters} onChanged={outcome => rosterSaved(rosterRow, outcome)} onClose={closeRoster} />}
      <Dialog
        open={Boolean(fillingSection)}
        onClose={() => { if (!busy) setFillingSection(null); }}
        title={`Add late students to the ${fillingSection?.name} rosters?`}
        actions={
          <>
            <Button variant="secondary" disabled={Boolean(busy)} onClick={() => setFillingSection(null)}>Cancel</Button>
            <Button disabled={Boolean(busy)} onClick={() => fillSection(fillingSection)}>{busy ? 'Adding…' : 'Add to rosters'}</Button>
          </>
        }
      >
        <p>
          {studentCount(fillingSection?.missingStudents ?? 0)} will be added to every {fillingSection?.name} class they are missing from, and will
          appear on each teacher&apos;s grade sheet. Students you removed from a class stay removed.
        </p>
        <p>A student who is on any class roster cannot change section, so check the section first.</p>
      </Dialog>
    </div>
  );
}
