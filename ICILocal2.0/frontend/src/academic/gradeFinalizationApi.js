import { apiRequest } from '../api.js';

// Registrar section grading controls (ICI2-25), backed by /api/academic/grading-windows and
// /api/academic/sections/{section}/grading-periods/{period}/{window|deadline|lock|finalize}.
// A "scope" is one section in one grading period; its id is "<sectionId>:<periodId>".
const scopeId = (sectionId, periodId) => `${sectionId}:${periodId}`;
const parseId = id => { const [sectionId, periodId] = String(id).split(':'); return { sectionId, periodId }; };
const path = id => { const { sectionId, periodId } = parseId(id); return `/api/academic/sections/${sectionId}/grading-periods/${periodId}`; };

async function academicYearLabels() {
  const [years, terms] = await Promise.all([apiRequest('/api/setup/academic-years'), apiRequest('/api/setup/terms')]);
  const yearById = new Map(years.map(year => [year.id, year.label]));
  return new Map(terms.map(term => [term.id, yearById.get(term.academic_year_id) || 'Unknown year']));
}

function submissionStatus(row) {
  if (row.totalRecords > 0 && row.submittedRecords >= row.totalRecords) return 'Submitted';
  return row.submittedRecords > 0 ? 'In progress' : 'Not started';
}

export function toScope(window, yearByTerm, classes = []) {
  const finalized = Boolean(window.finalizedAt);
  const locked = window.status !== 'open';
  // The server derives "locked" from a manual lock, finalization, or a deadline that has passed.
  const lockReason = finalized ? 'finalized' : window.lockedAt ? 'manual' : locked ? 'deadline' : null;
  const history = [];
  if (window.lockedAt) history.push({ id: 'lock', action: 'Section manually locked', actor: window.lockedByName || 'Registrar', occurredAt: window.lockedAt, note: window.reason });
  if (window.finalizedAt) history.push({ id: 'finalize', action: 'Grades finalized', actor: window.finalizedByName || 'Registrar', occurredAt: window.finalizedAt, note: window.reason });
  if (!window.lockedAt && !window.finalizedAt && window.version > 0 && window.reason) history.push({ id: 'deadline', action: 'Submission deadline set', actor: 'Registrar', occurredAt: null, note: window.reason });
  return {
    id: scopeId(window.sectionId, window.gradingPeriodId),
    sectionId: window.sectionId, periodId: window.gradingPeriodId, version: window.version,
    academicYear: yearByTerm.get(window.termId) || 'Unknown year', gradingPeriod: window.period,
    gradeLevel: window.gradeLevel, section: window.section,
    deadline: window.deadline, status: window.status,
    lockedAt: locked ? (window.finalizedAt || window.lockedAt || window.deadline) : null,
    lockedBy: window.finalizedByName || window.lockedByName || (lockReason === 'deadline' ? 'System' : null), lockReason,
    offerings: classes.map(row => {
      const base = { id: String(row.classId), subject: row.subject, teacher: row.teacher, submittedRecords: Number(row.submitted) + Number(row.finalized), totalRecords: Number(row.students), unresolvedInc: Number(row.unresolvedInc) };
      return { ...base, submissionStatus: submissionStatus(base) };
    }),
    history,
  };
}

export async function listGradingScopes() {
  const yearByTerm = await academicYearLabels();
  const items = [];
  for (let page = 0; ; page++) {
    const result = await apiRequest(`/api/academic/grading-windows?page=${page}&size=100`);
    items.push(...result.items);
    if (items.length >= result.total || !result.items.length) break;
  }
  return { items: items.map(window => toScope(window, yearByTerm)) };
}

async function detail(id, request) {
  const [result, yearByTerm] = await Promise.all([request(), academicYearLabels()]);
  return toScope(result.window, yearByTerm, result.classes);
}
export const getGradingScope = id => detail(id, () => apiRequest(`${path(id)}/window`));
export const updateGradingDeadline = (id, deadline, version, reason) =>
  detail(id, () => apiRequest(`${path(id)}/deadline`, { method: 'PUT', body: JSON.stringify({ deadline, version, reason }) }));
export const lockScope = (id, version, reason) =>
  detail(id, () => apiRequest(`${path(id)}/lock`, { method: 'POST', body: JSON.stringify({ version, reason }) }));
export const finalizeScope = (id, version, reason) =>
  detail(id, () => apiRequest(`${path(id)}/finalize`, { method: 'POST', body: JSON.stringify({ version, reason }) }));
