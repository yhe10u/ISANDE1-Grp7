import { useEffect, useMemo, useState } from 'react';
import { Button, Dialog, ProgressMeter, StatTile, StatusChip } from '../ui/components.jsx';
import {
  approveSubjectOffering,
  deriveReadinessState,
  finalizeGradingScope,
  getGradingScope,
  listGradingScopes,
  lockGradingSubmissions,
  reopenGradingSubmissions,
  returnSubjectGrades,
  updateGradingDeadline,
} from './gradeFinalizationApi.js';
import './grade-finalization.css';

const filterKeys = ['academicYear', 'term', 'gradingPeriod', 'gradeLevel', 'section'];
const filterLabels = {
  academicYear: 'Academic year',
  term: 'Term',
  gradingPeriod: 'Grading period',
  gradeLevel: 'Grade level',
  section: 'Section',
};

const uniqueValues = (items, key) => [...new Set(items.map(item => item[key]))].sort();

function localInputValue(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function toIso(value) {
  return new Date(value).toISOString();
}

function formatDate(value) {
  if (!value) return 'No deadline set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function stateTone(readinessState) {
  if (readinessState === 'No active students') return 'info';
  if (readinessState === 'Approved') return 'success';
  if (readinessState === 'Needs approval') return 'attention';
  return 'blocked';
}

export default function GradeFinalization() {
  const [scopes, setScopes] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [scope, setScope] = useState(null);
  const [deadlineInput, setDeadlineInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false); // another scope is loading: what is shown belongs to the old one, and the load would clear a typed deadline
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Confirm dialogs: 'lock' | 'reopen' | 'return' | 'finalize' | null
  const [dialogMode, setDialogMode] = useState(null);
  const [reopenReason, setReopenReason] = useState('');
  const [returning, setReturning] = useState(null); // the subject whose grades go back, with the scope and version the Registrar was looking at
  const [returnReason, setReturnReason] = useState('');
  const [dialogError, setDialogError] = useState('');

  async function refresh(preferredId = selectedId) {
    setError('');
    setSwitching(true);
    try {
      const result = await listGradingScopes();
      setScopes(result.items);
      const nextId = result.items.some(item => item.id === preferredId) ? preferredId : result.items[0]?.id || '';
      setSelectedId(nextId);
      if (nextId) {
        const nextScope = await getGradingScope(nextId);
        setScope(nextScope);
        setDeadlineInput(localInputValue(nextScope.deadline));
      } else {
        setScope(null);
      }
    } catch (requestError) {
      setError(requestError.message || 'Grading scopes could not be loaded.');
    } finally {
      setLoading(false);
      setSwitching(false);
    }
  }

  useEffect(() => {
    refresh('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Periodically check whether an active deadline passed.
  useEffect(() => {
    if (busy || !selectedId || scope?.status === 'locked' || scope?.lockedAt || scope?.finalizedAt) return undefined;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const updated = await getGradingScope(selectedId);
        if (!active) return;
        setScope(updated);
        setScopes(current => current.map(item => (item.id === updated.id ? updated : item)));
        if (updated.status === 'locked') {
          setNotice('The configured deadline passed. Submissions are now locked.');
          setDeadlineInput(localInputValue(updated.deadline));
        }
      } catch (requestError) {
        if (active) setError(requestError.message || 'Grading scope could not be refreshed.');
      }
    }, 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [busy, selectedId, scope?.status, scope?.lockedAt, scope?.finalizedAt]);

  const selectedFilters = scope ? Object.fromEntries(filterKeys.map(key => [key, scope[key]])) : {};
  const filterOptions = useMemo(
    () =>
      Object.fromEntries(
        filterKeys.map((key, index) => {
          const candidates = scopes.filter(item =>
            filterKeys.slice(0, index).every(previous => item[previous] === selectedFilters[previous])
          );
          return [key, uniqueValues(candidates, key)];
        })
      ),
    [scopes, scope]
  );

  function chooseFilter(key, value) {
    const index = filterKeys.indexOf(key);
    const nextFilters = { ...selectedFilters, [key]: value };
    const match = scopes.find(item =>
      filterKeys.slice(0, index + 1).every(filter => item[filter] === nextFilters[filter])
    );
    if (match) {
      setNotice('');
      refresh(match.id);
    }
  }

  function applyUpdatedScope(updated) {
    setScope(updated);
    setScopes(current => current.map(item => (item.id === updated.id ? updated : item)));
    setDeadlineInput(localInputValue(updated.deadline));
  }

  async function handleSaveDeadline(event) {
    event.preventDefault();
    if (!scope || !deadlineInput) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await updateGradingDeadline(scope.id, toIso(deadlineInput), scope.version);
      applyUpdatedScope(updated);
      setNotice(
        updated.lockReason === 'deadline'
          ? 'The configured deadline is already due. Submissions are now locked.'
          : 'Submission deadline saved.'
      );
    } catch (requestError) {
      setError(requestError.message || 'The deadline could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveOffering(offering) {
    if (!scope) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await approveSubjectOffering(scope.id, offering.id, scope.version);
      applyUpdatedScope(updated);
      setNotice(`${offering.subject} marked as Approved.`);
    } catch (requestError) {
      setError(requestError.message || 'The subject could not be approved.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmLock() {
    if (!scope) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await lockGradingSubmissions(scope.id, scope.version);
      applyUpdatedScope(updated);
      setDialogMode(null);
      setNotice('Submissions locked. Subject teachers can no longer edit grades while locked.');
    } catch (requestError) {
      setError(requestError.message || 'Submissions could not be locked.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmReopen() {
    if (!scope || !reopenReason.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await reopenGradingSubmissions(scope.id, reopenReason.trim(), scope.version);
      applyUpdatedScope(updated);
      setDialogMode(null);
      setReopenReason('');
      setNotice('Section lock cleared. Class locks and submitted grades are unchanged.');
    } catch (requestError) {
      setError(requestError.message || 'Submissions could not be reopened.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmReturn() {
    if (!scope || !returning || !returnReason.trim()) return;
    setBusy(true);
    setError('');
    setDialogError('');
    setNotice('');
    try {
      const updated = await returnSubjectGrades(returning.scopeId, returning.id, returnReason.trim(), returning.version);
      applyUpdatedScope(updated);
      setDialogMode(null);
      setNotice(`${returning.subject} grades returned to ${returning.teacher}, who was notified.`);
    } catch (requestError) {
      // The dialog stays open, so the typed reason is kept. A conflict can mean that the page is out of date.
      let message = requestError.message || 'The grades could not be returned.';
      const latest = requestError.status === 409 ? await getGradingScope(returning.scopeId).catch(() => null) : null;
      if (latest) {
        applyUpdatedScope(latest);
        const current = latest.offerings.find(item => item.id === returning.id);
        if (latest.version !== returning.version) message = 'The grades or controls changed. Close this, check the subject again, then return it.';
        setReturning({ ...returning, version: latest.version, canReturn: Boolean(current?.canReturn) });
      }
      setDialogError(message);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmFinalize() {
    if (!scope) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await finalizeGradingScope(scope.id, scope.version);
      applyUpdatedScope(updated);
      setDialogMode(null);
      setNotice('Grades finalized and locked for this section and grading period.');
    } catch (requestError) {
      setError(requestError.message || 'The grading scope could not be finalized.');
    } finally {
      setBusy(false);
    }
  }

  const offerings = useMemo(
    () =>
      (scope?.offerings || []).map(offering => ({
        ...offering,
        readinessState: offering.readinessState || deriveReadinessState(offering),
      })),
    [scope]
  );

  const blocked = busy || switching;
  const isFinalized = Boolean(scope?.finalizedAt);
  const isLocked = Boolean(scope?.status === 'locked' || scope?.lockedAt || scope?.finalizedAt);
  const approvedCount = offerings.filter(item => item.readinessState === 'Approved').length;
  const activeOfferings = offerings.filter(item => item.totalRecords > 0);
  const blockingOfferings = activeOfferings.filter(item => item.readinessState !== 'Approved');
  const blockingCount = blockingOfferings.length;
  const totalGrades = activeOfferings.reduce((sum, item) => sum + item.totalRecords, 0);
  const submittedGrades = activeOfferings.reduce((sum, item) => sum + item.submittedRecords, 0);
  const canFinalize = !isFinalized && activeOfferings.length > 0 && blockingCount === 0;
  const scopeLabel = scope
    ? `${scope.academicYear} / ${scope.gradingPeriod} / ${scope.gradeLevel} / ${scope.section}`
    : '';

  return (
    <div className="gf-screen">
      <header className="gf-heading">
        <p className="eyebrow">Academic records, Registrar staff</p>
        <h1>Grade Finalization</h1>
        <p>Check subject readiness, set the submission deadline, lock submissions, and finalize section grades.</p>
      </header>

      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <div className="notice notice-error" role="alert">
          {error}{' '}
          <Button variant="secondary" onClick={() => refresh()}>
            Retry
          </Button>
        </div>
      )}
      {loading && <p role="status">Loading grading scopes…</p>}
      {!loading && !error && !scopes.length && (
        <div className="empty-state">
          <h2>No grading scopes available</h2>
          <p>Grading scopes will appear here once sections and grading periods are configured.</p>
        </div>
      )}

      {scope && (
        <>
          <section className="gf-scope-bar" aria-label="Grading scope selection">
            {filterKeys.map(key => (
              <label key={key} className="gf-field">
                {filterLabels[key]}
                <select
                  aria-label={filterLabels[key]}
                  value={scope[key]}
                  disabled={busy}
                  onChange={event => chooseFilter(key, event.target.value)}
                >
                  {filterOptions[key].map(value => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
            ))}

            <div className="gf-scope-chips">
              <StatusChip tone={isFinalized ? 'info' : isLocked ? 'blocked' : 'success'}>
                {isFinalized ? 'Finalized' : isLocked ? 'Locked' : 'Open'}
              </StatusChip>
            </div>
          </section>

          {/* Summary tiles */}
          <section className="gf-tiles" aria-label="Finalization summary">
            <StatTile
              label="Subjects approved"
              value={`${approvedCount} / ${activeOfferings.length}`}
              hint={!activeOfferings.length ? 'No active subject rosters' : blockingCount === 0 ? 'All active subjects approved' : `${blockingCount} remaining`}
              tone={blockingCount === 0 ? 'success' : 'attention'}
            />
            <StatTile
              label="Submitted grades"
              value={`${submittedGrades} / ${totalGrades}`}
              hint={`Across ${offerings.length} subject${offerings.length === 1 ? '' : 's'}`}
              tone={submittedGrades === totalGrades && totalGrades > 0 ? 'success' : undefined}
            />
            <StatTile
              label="Deadline"
              value={scope.deadline ? formatDate(scope.deadline) : 'Not set'}
              hint={
                isFinalized
                  ? 'Finalized'
                  : isLocked
                    ? scope.lockReason === 'deadline'
                      ? 'Auto-locked at deadline'
                      : 'Manually locked'
                    : 'Window open'
              }
            />
            <StatTile
              label="Blocking finalization"
              value={String(blockingCount)}
              hint={
                blockingCount === 0
                  ? 'Ready to finalize'
                  : `${blockingCount} subject${blockingCount === 1 ? '' : 's'} not yet approved`
              }
              tone={blockingCount === 0 ? 'success' : 'blocked'}
            />
          </section>

          {/* Readiness by subject table */}
          <section className="gf-card" aria-labelledby="readiness-heading">
            <div className="gf-card-head">
              <div>
                <h2 id="readiness-heading">Readiness by subject</h2>
                <p>{scopeLabel}</p>
                {isLocked && !isFinalized && submittedGrades > 0 && <p>To return grades to a teacher, reopen submissions first.</p>}
              </div>
              <StatusChip tone={blockingCount === 0 ? 'success' : 'attention'}>
                {!activeOfferings.length ? 'No active subject rosters' : blockingCount === 0
                  ? 'All active subjects approved'
                  : `${blockingCount} subject${blockingCount === 1 ? '' : 's'} blocking`}
              </StatusChip>
            </div>

            <div className="gf-table-wrap">
              <table className="gf-table">
                <thead>
                  <tr>
                    <th>Subject</th>
                    <th>Teacher</th>
                    <th>Submitted</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {offerings.map(offering => {
                    const isBlocking = offering.totalRecords > 0 && offering.readinessState !== 'Approved';
                    return (
                      <tr key={offering.id} className={isBlocking ? 'is-blocking' : undefined}>
                        <td>
                          <span className="gf-subject-name">{offering.subject}</span>
                          {offering.unresolvedInc > 0 && (
                            <span className="gf-subject-sub">{offering.unresolvedInc} unresolved INC</span>
                          )}
                          {isFinalized && offering.finalizedGradeRecords != null && (
                            <span className="gf-subject-sub">
                              Finalized: {offering.finalizedGradeRecords} grades + {offering.finalizedIncRecords || 0} INC
                            </span>
                          )}
                        </td>
                        <td>{offering.teacher}</td>
                        <td className="gf-meter-cell">
                          <ProgressMeter
                            label={`${offering.subject} submitted`}
                            value={offering.submittedRecords}
                            max={offering.totalRecords}
                            valueText={`${offering.submittedRecords} / ${offering.totalRecords}`}
                          />
                        </td>
                        <td>
                          <div className="gf-state-cell">
                            <StatusChip tone={stateTone(offering.readinessState)}>
                              {offering.readinessState}
                            </StatusChip>
                            {offering.readinessState === 'Needs approval' && !isFinalized && (
                              <Button
                                variant="secondary"
                                className="gf-inline-approve"
                                disabled={blocked}
                                aria-label={`Approve ${offering.subject}`}
                                onClick={() => handleApproveOffering(offering)}
                              >
                                Approve
                              </Button>
                            )}
                            {offering.canReturn && (
                              <Button
                                variant="secondary"
                                className="gf-inline-approve"
                                disabled={blocked}
                                aria-label={`Return ${offering.subject} to the teacher`}
                                onClick={() => {
                                  setReturning({ ...offering, scopeId: scope.id, scopeLabel, version: scope.version });
                                  setReturnReason('');
                                  setDialogError('');
                                  setDialogMode('return');
                                }}
                              >
                                Return
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Three numbered cards: 1 Deadline, 2 Lock submissions, 3 Finalize */}
          <section className="gf-steps" aria-label="Finalization steps">
            <article className={`gf-step-card${scope.deadline ? ' is-complete' : ''}`}>
              <div className="gf-step-header">
                <span className="gf-step-num" aria-hidden="true">
                  1
                </span>
                <h3>Deadline</h3>
              </div>
              <p className="gf-step-copy">
                Set the cutoff date and time for teachers to submit grades for this section and period.
              </p>
              <form className="gf-step-form" onSubmit={handleSaveDeadline}>
                <label className="gf-field" htmlFor="submission-deadline">
                  Deadline date and time
                  <input
                    id="submission-deadline"
                    type="datetime-local"
                    required
                    value={deadlineInput}
                    disabled={blocked || isLocked}
                    onChange={event => setDeadlineInput(event.target.value)}
                  />
                </label>
                {isLocked && (
                  <p className="gf-step-meta">
                    {isFinalized
                      ? 'Finalized scopes cannot edit deadlines.'
                      : 'Reopen submissions in Step 2 to adjust the deadline.'}
                  </p>
                )}
                <Button type="submit" variant="secondary" disabled={blocked || isLocked || !deadlineInput}>
                  {busy ? 'Saving…' : 'Save deadline'}
                </Button>
              </form>
            </article>

            <article className={`gf-step-card${isLocked ? ' is-complete' : ''}`}>
              <div className="gf-step-header">
                <span className="gf-step-num" aria-hidden="true">
                  2
                </span>
                <h3>Lock submissions</h3>
              </div>
              <p className="gf-step-copy">
                Freeze teacher grade entry before final review. Locking can be reopened with a documented reason until
                grades are finalized.
              </p>
              <div className="gf-step-meta">
                {isLocked ? (
                  <>
                    <strong>{scope.lockReason === 'deadline' ? 'Locked automatically' : 'Locked manually'}</strong>
                    <div>
                      {scope.lockReason === 'deadline' ? formatDate(scope.deadline) : formatDate(scope.lockedAt)}
                    </div>
                  </>
                ) : (
                  <>
                    <strong>Window is open.</strong> Teachers can submit grades where the class allows it.
                  </>
                )}
              </div>
              <div className="gf-step-actions">
                {!isLocked ? (
                  <Button variant="secondary" disabled={blocked} onClick={() => setDialogMode('lock')}>
                    Lock submissions
                  </Button>
                ) : !isFinalized ? (
                  <Button
                    variant="secondary"
                    disabled={blocked}
                    onClick={() => {
                      setReopenReason('');
                      setDialogMode('reopen');
                    }}
                  >
                    Reopen submissions
                  </Button>
                ) : (
                  <Button variant="secondary" disabled>
                    Locked &amp; finalized
                  </Button>
                )}
              </div>
            </article>

            <article className={`gf-step-card${isFinalized ? ' is-complete' : ''}`}>
              <div className="gf-step-header">
                <span className="gf-step-num" aria-hidden="true">
                  3
                </span>
                <h3>Finalize</h3>
              </div>
              <p className="gf-step-copy">
                Seal all approved subject grades into official academic records. Post-finalization edits require a Grade
                Correction request.
              </p>

              {isFinalized ? (
                <div className="gf-step-meta">
                  <strong>Finalized</strong>
                  <div>
                    {formatDate(scope.finalizedAt)}
                  </div>
                </div>
              ) : activeOfferings.length === 0 ? (
                <p className="gf-step-meta">Add an active subject roster before finalizing.</p>
              ) : blockingCount > 0 ? (
                <p className="gf-step-blocker" role="status">
                  {blockingCount} subject{blockingCount === 1 ? '' : 's'} remaining before finalization. Approve every
                  subject above to enable this step.
                </p>
              ) : (
                <div className="gf-step-meta">
                  <strong>All {activeOfferings.length} active subjects approved.</strong> Ready to finalize this grading period.
                </div>
              )}

              <div className="gf-step-actions">
                <Button
                  variant="primary"
                  disabled={blocked || !canFinalize}
                  onClick={() => setDialogMode('finalize')}
                >
                  {isFinalized ? 'Finalized' : 'Finalize grades'}
                </Button>
              </div>
            </article>
          </section>

          {/* Compact activity history */}
          <section className="gf-card" aria-labelledby="finalization-history-title">
            <div className="gf-card-head">
              <div>
                <h2 id="finalization-history-title">Finalization history</h2>
                <p>Deadline changes, subject approvals, returned grades, lock/reopen events, and finalization records.</p>
              </div>
            </div>
            {scope.history?.length ? (
              <ol className="gf-history">
                {scope.history.map(item => (
                  <li key={item.id}>
                    <strong>{item.action}</strong>
                    <span className="gf-history-meta">
                      {item.actor ? `${item.actor}, ` : ''}{formatDate(item.occurredAt)}
                    </span>
                    {item.reason && <span>{item.reason}</span>}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="gf-empty-history">No finalization activity recorded for this scope yet.</p>
            )}
          </section>
        </>
      )}

      {/* Confirm Lock Dialog */}
      <Dialog
        open={dialogMode === 'lock' && Boolean(scope)}
        onClose={() => !busy && setDialogMode(null)}
        title="Lock grade submissions?"
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDialogMode(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy} onClick={handleConfirmLock}>
              {busy ? 'Locking…' : 'Confirm lock'}
            </Button>
          </>
        }
      >
        <p>
          This will lock teacher grade submissions for <strong>{scopeLabel}</strong> across all {offerings.length}{' '}
          subjects.
        </p>
        <p>You can reopen submissions with a recorded reason anytime before finalizing grades.</p>
      </Dialog>

      {/* Confirm Reopen Dialog (requires reason) */}
      <Dialog
        open={dialogMode === 'reopen' && Boolean(scope)}
        onClose={() => !busy && setDialogMode(null)}
        title="Reopen grade submissions?"
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDialogMode(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy || !reopenReason.trim()}
              onClick={handleConfirmReopen}
            >
              {busy ? 'Reopening…' : 'Confirm reopen'}
            </Button>
          </>
        }
      >
        <p>
          Reopening allows teachers to submit or update grades again for <strong>{scopeLabel}</strong>. Enter a reason
          for the audit trail.
        </p>
        <div className="gf-dialog-field">
          <label className="gf-field" htmlFor="reopen-reason">
            Reason for reopening
            <textarea
              id="reopen-reason"
              required
              maxLength={2000}
              placeholder="Explain why submissions are being reopened…"
              value={reopenReason}
              disabled={busy}
              onChange={event => setReopenReason(event.target.value)}
            />
          </label>
        </div>
      </Dialog>

      {/* Return to teacher Dialog (requires reason) */}
      <Dialog
        open={dialogMode === 'return' && Boolean(scope && returning)}
        onClose={() => !busy && setDialogMode(null)}
        title="Return grades to the teacher?"
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDialogMode(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy || !returning?.canReturn || !returnReason.trim()} onClick={handleConfirmReturn}>
              {busy ? 'Returning…' : 'Return grades'}
            </Button>
          </>
        }
      >
        <p>
          All submitted <strong>{returning?.subject}</strong> grades for <strong>{returning?.scopeLabel}</strong> go back to{' '}
          {returning?.teacher} as a draft. The grades are kept. The teacher corrects them and submits again, and then you
          approve the subject again.
        </p>
        <div className="gf-dialog-field">
          <label className="gf-field" htmlFor="return-reason">
            What should the teacher correct?
            <textarea
              id="return-reason"
              required
              maxLength={2000}
              value={returnReason}
              disabled={busy}
              onChange={event => setReturnReason(event.target.value)}
            />
          </label>
        </div>
        {dialogError && <p className="notice notice-error" role="alert">{dialogError}</p>}
      </Dialog>

      {/* Confirm Finalize Dialog */}
      <Dialog
        open={dialogMode === 'finalize' && Boolean(scope)}
        onClose={() => !busy && setDialogMode(null)}
        title="Finalize section grades?"
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDialogMode(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy} onClick={handleConfirmFinalize}>
              {busy ? 'Finalizing…' : 'Confirm finalize'}
            </Button>
          </>
        }
      >
        <p>
          This will permanently finalize and lock all {offerings.length} approved subjects for{' '}
          <strong>{scopeLabel}</strong>.
        </p>
        <p>
          Submitted grades and INC marks will be sealed as official records. Any later change will require the Grade
          Correction workflow.
        </p>
      </Dialog>
    </div>
  );
}
