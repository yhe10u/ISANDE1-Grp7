// ICI2-27 / ICI2-104 Grade Approvals (per-subject summary with pending/unsubmitted counts + detail drawer).
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Failure, Pager } from '../EnrollmentWorkspace.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import {
  decideGradeCorrection,
  downloadEvidence,
  getGradeCorrection,
  listGradeCorrections,
} from '../api/gradeCorrections.js';
import { Button, Dialog, Drawer, FilterChip, StatTile, StatusChip } from '../ui/components.jsx';
import '../ui/redesign-screens.css';

const when = value => (value ? new Date(value).toLocaleString() : '—');
const kb = size => `${Math.max(1, Math.round(size / 1024))} KB`;
const show = value => (value == null ? 'No grade' : typeof value === 'number' ? value.toFixed(2) : String(value));
const change = (from, to) =>
  typeof from === 'number' && typeof to === 'number' ? ` (${to - from > 0 ? '+' : ''}${(to - from).toFixed(2)})` : '';

function statusTone(status) {
  if (status === 'approved' || status === 'applied') return 'success';
  if (status === 'rejected') return 'blocked';
  return 'attention';
}

function useLoad(loader, deps) {
  const [state, setState] = useState({ data: null, loading: true, error: '' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState(prev => ({ ...prev, loading: true, error: '' }));
    loader()
      .then(data => live && setState({ data, loading: false, error: '' }))
      .catch(e => live && setState({ data: null, loading: false, error: e.message || 'Request failed.' }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick(value => value + 1) };
}

function ReviewDrawer({ id, canDecide, user, onClose, onSaved }) {
  const detail = useLoad(() => getGradeCorrection(id), [id]);
  const [action, setAction] = useState('');
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const data = detail.data;
  const canReview = canDecide && (!data?.campusId || user?.grants?.some(grant =>
    grant.role === 'ROLE_REGISTRAR' && String(grant.campusId) === String(data.campusId)));
  const selfRequested = data?.requestedBy != null && String(data.requestedBy) === String(user?.userId);

  async function decide() {
    if (!canReview || (action === 'approve' && selfRequested)) return;
    setBusy(true);
    setError('');
    try {
      await decideGradeCorrection(id, { decision: action, reason: remarks, version: data.version, gradeVersion: data.gradeVersion });
      setConfirm(false);
      setAction('');
      setRemarks('');
      setNotice(
        action === 'approve'
          ? 'Correction approved. The grade was updated and the decision was added to the audit trail.'
          : 'Correction rejected. The grade was not changed and the decision was added to the audit trail.'
      );
      detail.reload();
      onSaved();
    } catch (e) {
      setConfirm(false);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function download(file) {
    setError('');
    try {
      await downloadEvidence(id, file);
    } catch (e) {
      setError(e.message || 'The file could not be downloaded.');
    }
  }

  return (
    <>
      <Drawer
        open
        onClose={() => !busy && onClose()}
        title={`Review correction ${data?.requestNumber ?? `#${id}`}`}
        footer={
          <Button variant="secondary" disabled={busy || detail.loading} onClick={detail.reload}>
            Reload request
          </Button>
        }
      >
        <div className="rd-drawer-stack">
          <Failure error={detail.error} reload={detail.reload} />
          <Failure error={error} />
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {detail.loading && !data && <p role="status">Loading request…</p>}

          {data && (
            <>
              <div className="rd-chip-row">
                <StatusChip tone={statusTone(data.status)}>{data.status}</StatusChip>
                <StatusChip tone="info">{data.gradingPeriod}</StatusChip>
              </div>

              <dl className="rd-kv">
                <div>
                  <dt>Student</dt>
                  <dd>
                    {data.studentName} ({data.studentNumber})
                  </dd>
                </div>
                <div>
                  <dt>Subject / section</dt>
                  <dd>
                    {data.subject} · {data.section}
                  </dd>
                </div>
                <div>
                  <dt>Requested by</dt>
                  <dd>
                    {data.requestedBy} · {when(data.submittedAt)}
                  </dd>
                </div>
                <div>
                  <dt>Grade change</dt>
                  <dd>
                    {show(data.currentGrade)} → {show(data.requestedGrade)}
                    {change(data.currentGrade, data.requestedGrade)}
                  </dd>
                </div>
              </dl>

              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Teacher&apos;s reason</h3>
                <p style={{ margin: 0, fontSize: 14 }}>{data.reason}</p>
              </div>

              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Supporting evidence</h3>
                {data.evidence.length === 0 ? (
                  <p className="field-help" style={{ margin: 0, fontSize: 13 }}>
                    No files were attached to this request.
                  </p>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 8 }}>
                    {data.evidence.map(file => (
                      <li key={file.id}>
                        <span>
                          {file.name} ({kb(file.size)})
                        </span>{' '}
                        <Button variant="secondary" onClick={() => download(file)}>
                          Download {file.name}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {data.status === 'pending' && canReview && (
                <form
                  className="rd-drawer-stack"
                  onSubmit={event => {
                    event.preventDefault();
                    setConfirm(true);
                  }}
                >
                  <p className="field-help" style={{ margin: 0, fontSize: 13 }}>
                    Approving updates the student&apos;s grade and records your decision in the audit trail. Rejecting
                    leaves the grade unchanged.
                  </p>
                  <label className="rd-field" htmlFor="grade-action">
                    Decision
                    <select
                      id="grade-action"
                      required
                      value={action}
                      disabled={busy}
                      onChange={event => setAction(event.target.value)}
                    >
                      <option value="">Choose a decision</option>
                      <option value="approve" disabled={selfRequested}>Approve: change the grade to {show(data.requestedGrade)}</option>
                      <option value="reject">Reject: keep the grade at {show(data.currentGrade)}</option>
                    </select>
                  </label>
                  <label className="rd-field" htmlFor="grade-remarks">
                    Decision remarks
                    <textarea
                      id="grade-remarks"
                      required
                      maxLength={2000}
                      value={remarks}
                      disabled={busy}
                      onChange={event => setRemarks(event.target.value)}
                    />
                  </label>
                  <Button type="submit" variant="primary" disabled={busy || !action || !remarks.trim()}>
                    Review decision
                  </Button>
                </form>
              )}

              {data.status === 'pending' && !canReview && (
                <p className="notice">Your role can view this request but not decide it.</p>
              )}

              <div>
                <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Audit trail</h3>
                <ol className="rd-history-list">
                  {data.history.map(event => (
                    <li key={event.id}>
                      <strong>{event.status}</strong> · {event.actor || 'System'} · {when(event.occurredAt)}
                      <p>{event.reason || 'No remarks'}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}
        </div>
      </Drawer>

      <Dialog
        open={confirm && Boolean(data)}
        onClose={() => !busy && setConfirm(false)}
        title={action === 'approve' ? 'Approve grade correction?' : 'Reject grade correction?'}
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy} onClick={decide}>
              {busy ? 'Saving…' : 'Confirm'}
            </Button>
          </>
        }
      >
        <p>
          {action === 'approve'
            ? `Change ${data?.studentName}'s ${data?.subject} grade from ${show(data?.currentGrade)} to ${show(data?.requestedGrade)}.`
            : `Keep ${data?.studentName}'s ${data?.subject} grade at ${show(data?.currentGrade)}.`}
        </p>
        <p>{remarks}</p>
      </Dialog>
    </>
  );
}

export default function GradeApprovals() {
  const { roles, user } = useAuth();
  const canDecide = roles.includes('registrar');
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('pending');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [page, setPage] = useState(0);

  const selected = params.get('requestId');
  const list = useLoad(() => listGradeCorrections({ status: status === 'approved' ? 'applied' : status, page }), [status, page]);
  const items = useMemo(() => list.data?.items ?? [], [list.data]);

  // Group requests per subject with pending / unsubmitted-grade counts
  const subjectSummaries = useMemo(() => {
    const map = new Map();
    for (const row of items) {
      const key = `${row.subject || 'Subject'}__${row.section || ''}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          subject: row.subject || 'Unknown subject',
          section: row.section || '',
          total: 0,
          pending: 0,
          unsubmitted: 0,
          approved: 0,
        });
      }
      const bucket = map.get(key);
      bucket.total += 1;
      if (row.status === 'pending') bucket.pending += 1;
      if (row.status === 'approved' || row.status === 'applied') bucket.approved += 1;
      if (row.currentGrade == null || row.currentGrade === 'INC' || row.currentGrade === 'NG') {
        bucket.unsubmitted += 1;
      }
    }
    return Array.from(map.values()).sort((a, b) => b.pending - a.pending || a.subject.localeCompare(b.subject));
  }, [items]);

  const pendingOnPage = items.filter(row => row.status === 'pending').length;
  const unsubmittedOnPage = items.filter(
    row => row.currentGrade == null || row.currentGrade === 'INC' || row.currentGrade === 'NG'
  ).length;

  const visible = useMemo(
    () =>
      items.filter(row => {
        if (subjectFilter && `${row.subject || 'Subject'}__${row.section || ''}` !== subjectFilter) {
          return false;
        }
        return `${row.studentName} ${row.studentNumber} ${row.requestNumber} ${row.subject}`
          .toLowerCase()
          .includes(search.trim().toLowerCase());
      }),
    [items, subjectFilter, search]
  );

  function closeDrawer() {
    const next = Object.fromEntries(params);
    delete next.requestId;
    setParams(next);
  }

  return (
    <div className="rd-screen">
      <header className="rd-heading">
        <p className="eyebrow">Academic records</p>
        <h1>Grade Approvals</h1>
        <p>Review per-subject grade correction requests, inspect unsubmitted/INC counts, and decide in the detail drawer.</p>
      </header>

      <section className="rd-tiles" aria-label="Grade approvals summary">
        <StatTile label="Requests in status" value={String(list.data?.total ?? 0)} />
        <StatTile
          label="Pending on page"
          value={String(pendingOnPage)}
          tone={pendingOnPage > 0 ? 'attention' : 'success'}
        />
        <StatTile
          label="Subjects represented"
          value={String(subjectSummaries.length)}
          hint="Click a subject card to filter"
        />
        <StatTile
          label="Unsubmitted / INC items"
          value={String(unsubmittedOnPage)}
          tone={unsubmittedOnPage > 0 ? 'blocked' : 'success'}
        />
      </section>

      {/* Filter chips + search */}
      <section className="rd-bar" aria-label="Approval filters">
        <div className="rd-chip-row" role="group" aria-label="Status filters">
          {[
            ['pending', 'Pending'],
            ['approved', 'Approved'],
            ['rejected', 'Rejected'],
            ['all', 'All'],
          ].map(([value, label]) => (
            <FilterChip
              key={value}
              selected={status === value}
              onClick={() => {
                setStatus(value);
                setSubjectFilter('');
                setPage(0);
              }}
            >
              {label}
            </FilterChip>
          ))}
        </div>

        <label className="rd-field" htmlFor="grade-search" style={{ flex: '1 1 240px', marginLeft: 'auto' }}>
          Search this page
          <input
            id="grade-search"
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Student, subject, or request number"
          />
        </label>
      </section>

      {/* Per-subject approval summary */}
      {subjectSummaries.length > 0 && (
        <section className="rd-card" aria-labelledby="subject-approval-heading">
          <div className="rd-card-head">
            <div>
              <h2 id="subject-approval-heading">Per-subject approval summary</h2>
              <p>Select a subject to narrow the queue below.</p>
            </div>
            {subjectFilter && (
              <Button variant="secondary" onClick={() => setSubjectFilter('')}>
                Show all subjects
              </Button>
            )}
          </div>
          <div className="rd-subject-grid">
            {subjectSummaries.map(summary => {
              const active = subjectFilter === summary.key;
              return (
                <button
                  key={summary.key}
                  type="button"
                  className={`rd-subject-card${active ? ' is-selected' : ''}`}
                  aria-pressed={active}
                  onClick={() => setSubjectFilter(active ? '' : summary.key)}
                >
                  <span className="rd-primary">{summary.subject}</span>
                  <span className="rd-sub">{summary.section || 'Section'}</span>
                  <div className="rd-chip-row">
                    <StatusChip tone={summary.pending > 0 ? 'attention' : 'success'}>
                      {summary.pending} pending
                    </StatusChip>
                    <StatusChip tone={summary.unsubmitted > 0 ? 'blocked' : 'neutral'}>
                      {summary.unsubmitted} unsubmitted
                    </StatusChip>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Review queue */}
      <section className="rd-card" aria-labelledby="review-queue-heading">
        <div className="rd-card-head">
          <div>
            <h2 id="review-queue-heading">Review queue</h2>
            <p>{list.data?.total ?? 0} requests in the selected status. Click a request to open the review drawer.</p>
          </div>
        </div>
        <div className="rd-card-body">
          <Failure error={list.error} reload={list.reload} />
          {list.loading && <p role="status">Loading requests…</p>}

          <div className="rd-table-wrap">
            <table className="rd-table">
              <thead>
                <tr>
                  <th>Request</th>
                  <th>Student</th>
                  <th>Subject / section</th>
                  <th>Grade change</th>
                  <th>Status</th>
                  <th>Review</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(row => (
                  <tr key={row.id}>
                    <td>
                      <span className="rd-primary">{row.requestNumber}</span>
                      <span className="rd-sub">{when(row.submittedAt)}</span>
                    </td>
                    <td>
                      <span className="rd-primary">{row.studentName}</span>
                      <span className="rd-sub">{row.studentNumber}</span>
                    </td>
                    <td>
                      <span className="rd-primary">{row.subject}</span>
                      <span className="rd-sub">
                        {row.section} · {row.gradingPeriod}
                      </span>
                    </td>
                    <td>
                      <strong>{show(row.currentGrade)}</strong> → <strong>{show(row.requestedGrade)}</strong>
                      <span className="rd-sub">{change(row.currentGrade, row.requestedGrade) || 'Mark update'}</span>
                    </td>
                    <td>
                      <StatusChip tone={statusTone(row.status)}>{row.status}</StatusChip>
                    </td>
                    <td>
                      <Button
                        variant="secondary"
                        onClick={() => setParams({ ...Object.fromEntries(params), requestId: String(row.id) })}
                      >
                        {row.status === 'pending' && canDecide ? 'Review' : 'View'} request {row.id}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!list.loading && visible.length === 0 && (
            <p>No matching requests on this page. Teachers submit requests from their Grade Corrections screen.</p>
          )}
          <Pager page={page} total={list.data?.total ?? 0} onChange={setPage} />
        </div>
      </section>

      {selected && /^\d+$/.test(selected) && (
        <ReviewDrawer
          key={selected}
          id={selected}
          canDecide={canDecide}
          user={user}
          onClose={closeDrawer}
          onSaved={list.reload}
        />
      )}
    </div>
  );
}
