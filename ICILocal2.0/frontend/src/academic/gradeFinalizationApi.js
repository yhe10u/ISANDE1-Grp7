import { apiRequest } from '../api.js';

export function deriveReadinessState(offering) {
  if (offering.totalRecords === 0) return 'No active students';
  // Only a complete class can be approved, and a finalized period counts as approved. A student who joined after finalization has no
  // grade there and nobody can enter one, so it must not read as waiting.
  if (offering.approved) return 'Approved';
  const complete = offering.totalRecords > 0 && offering.submittedRecords >= offering.totalRecords;
  if (!complete) return offering.returned ? 'Returned to teacher' : 'Waiting on teacher';
  return 'Needs approval';
}

const base = '/api/academic';
const scopeId = window => `${window.sectionId}:${window.gradingPeriodId}`;

function scope(window) {
  return {
    ...window,
    id: scopeId(window),
    gradingPeriod: window.period,
    section: `${window.section} (${window.campus})`,
    lockReason: window.status === 'locked' && !window.lockedAt ? 'deadline' : window.lockedAt ? 'manual' : null,
  };
}

function path(id) {
  const [section, period] = id.split(':');
  return `${base}/sections/${encodeURIComponent(section)}/grading-periods/${encodeURIComponent(period)}`;
}

function detail({ window, classes, history }) {
  return {
    ...scope(window),
    history,
    offerings: classes.map(item => ({
      id: item.classId,
      subject: item.subject,
      teacher: item.teacher,
      submittedRecords: item.submitted + item.finalized,
      totalRecords: item.students,
      unresolvedInc: item.unresolvedIncomplete,
      finalizedGradeRecords: item.finalized - item.finalizedIncomplete,
      finalizedIncRecords: item.finalizedIncomplete,
      approved: item.approved || window.status === 'finalized',
      returned: Boolean(item.returned),
      canReturn: item.submitted > 0 && window.status === 'open',
    })),
  };
}

export async function listGradingScopes() {
  const size = 100;
  const first = await apiRequest(`${base}/grading-windows?size=${size}`);
  const items = [...first.items];
  for (let page = 1; page * size < first.total; page++) {
    const next = await apiRequest(`${base}/grading-windows?size=${size}&page=${page}`);
    items.push(...next.items);
  }
  return { items: items.map(scope) };
}

export async function getGradingScope(id) {
  return detail(await apiRequest(`${path(id)}/window`));
}

async function change(id, endpoint, method, body) {
  return detail(await apiRequest(`${path(id)}/${endpoint}`, { method, body: JSON.stringify(body) }));
}

export const updateGradingDeadline = (id, deadline, version) =>
  change(id, 'deadline', 'PUT', { deadline, version, reason: 'Registrar set the submission deadline.' });
export const approveSubjectOffering = (id, classId, version) =>
  change(id, `classes/${encodeURIComponent(classId)}/approve`, 'POST', { version, reason: 'Registrar approved the submitted subject roster.' });
export const returnSubjectGrades = (id, classId, reason, version) =>
  change(id, `classes/${encodeURIComponent(classId)}/return`, 'POST', { version, reason });
export const lockGradingSubmissions = (id, version) =>
  change(id, 'lock', 'POST', { version, reason: 'Registrar closed submissions for final review.' });
export const reopenGradingSubmissions = (id, reason, version) =>
  change(id, 'reopen', 'POST', { version, reason });
export const finalizeGradingScope = (id, version) =>
  change(id, 'finalize-approved', 'POST', { version, reason: 'Registrar finalized the approved subject rosters.' });
