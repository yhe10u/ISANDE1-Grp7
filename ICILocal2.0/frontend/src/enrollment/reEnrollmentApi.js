import { apiRequest } from '../api.js';
import { loadAllPages } from '../api/pages.js';

const post = (path, body) => apiRequest(path, { method: 'POST', body: JSON.stringify(body) });

export const MOVE_GROUP = 100;
export const ARRIVAL_GROUP = 25;

export function previewMove({ campusId, sourceTermId, targetTermId, programId, sectionId, placement }) {
  const params = new URLSearchParams({ campusId, sourceTermId, targetTermId });
  if (programId) params.set('programId', programId);
  if (sectionId) params.set('sectionId', sectionId);
  // The new section choice is "same_name", "none" or the id of one section.
  if (placement === 'same_name' || placement === 'none') params.set('placement', placement);
  else { params.set('placement', 'section'); params.set('targetSectionId', placement); }
  return apiRequest(`/api/enrollment/re-enrollment/preview?${params}`);
}

export const moveStudents = ({ campusId, sourceTermId, targetTermId }, rows) => post('/api/enrollment/re-enrollment', {
  campusId: Number(campusId), sourceTermId: Number(sourceTermId), targetTermId: Number(targetTermId),
  students: rows.map(row => ({ enrollmentId: row.enrollmentId, version: row.version, sectionId: row.toSectionId,
    accepted: row.group === 'check' ? row.reasons.map(reason => reason.code) : [] })),
});

export const loadSections = (campusId, termId, signal) => loadAllPages(`/api/sections?campusId=${campusId}&termId=${termId}`, { signal });

/** Everyone waiting to be confirmed, sorted by last name. New applicants have no enrollment yet, so rows are told apart by application. */
export async function loadArrivals({ campusId, termId, programId }) {
  const params = new URLSearchParams({ campusId, termId, status: 'pre_enlisted' });
  if (programId) params.set('programId', programId);
  const { items } = await loadAllPages(`/api/enrollment/applications?${params}`, undefined, row => row.id);
  return items.sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.id - b.id);
}

export const confirmArrivals = (date, rows) => post('/api/enrollment/arrivals/confirm', {
  date, students: rows.map(row => ({ applicationId: row.id, version: row.version })),
});

export const releasePlaces = (reason, rows) => post('/api/enrollment/arrivals/release', {
  reason, students: rows.map(row => ({ applicationId: row.id, version: row.version, enrollmentVersion: row.enrollmentVersion })),
});

/** Sends the rows one group at a time. A failed group stops the run; what earlier groups saved stays saved. */
export async function inGroups(rows, size, send, onSaved) {
  for (let from = 0; from < rows.length; from += size) {
    const { results } = await send(rows.slice(from, from + size));
    onSaved(results, Math.min(from + size, rows.length));
  }
}
