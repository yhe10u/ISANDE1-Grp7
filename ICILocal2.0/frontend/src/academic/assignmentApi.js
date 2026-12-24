import { apiRequest } from '../api.js';

export async function loadAssignmentCatalog() {
  const [years, terms, reference] = await Promise.all([
    apiRequest('/api/setup/academic-years'),
    apiRequest('/api/setup/terms'),
    apiRequest('/api/enrollment/reference-data'),
  ]);
  return { years, terms, campuses: reference.campuses || [] };
}

export function loadAssignments({ academicYearId, termId, campusId, signal }) {
  const query = new URLSearchParams({ academicYearId, termId, campusId });
  return apiRequest(`/api/academic/assignments?${query}`, { signal });
}

export function createClassOffering(payload) {
  return apiRequest('/api/academic/class-offerings', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function assignTeacher(classId, payload) {
  return apiRequest(`/api/academic/class-offerings/${classId}/teacher`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function assignAdviser(sectionId, payload) {
  return apiRequest(`/api/academic/sections/${sectionId}/adviser`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

const context = ({ academicYearId, termId }) => new URLSearchParams({ academicYearId, termId });

export function loadClassRoster(classId, filters) {
  return apiRequest(`/api/academic/class-offerings/${classId}/members?${context(filters)}`);
}

export function searchClassCandidates(classId, { search, signal, ...filters }) {
  const query = context(filters);
  query.set('search', search);
  return apiRequest(`/api/academic/class-offerings/${classId}/member-candidates?${query}`, { signal });
}

/** Adds every student of the section who is not on the roster yet. Safe to repeat. */
export function syncClassMembers(classId, filters) {
  return apiRequest(`/api/academic/class-offerings/${classId}/members/sync?${context(filters)}`, { method: 'POST' });
}

export function addClassMember(classId, { academicYearId, termId, enrollmentId }) {
  return apiRequest(`/api/academic/class-offerings/${classId}/members`, {
    method: 'POST',
    body: JSON.stringify({ academicYearId: Number(academicYearId), termId: Number(termId), enrollmentId }),
  });
}

/** Also marks a student who is not on the roster yet as not taking the class. `draftGrades` is the count the user was shown. */
export function removeClassMember(classId, { enrollmentId, draftGrades = 0, ...filters }) {
  const query = context(filters);
  query.set('discardDrafts', String(draftGrades > 0));
  query.set('expectedDrafts', String(draftGrades));
  return apiRequest(`/api/academic/class-offerings/${classId}/members/${enrollmentId}?${query}`, { method: 'DELETE' });
}
