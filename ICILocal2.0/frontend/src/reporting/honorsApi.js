import { apiRequest } from '../api.js';
import { query } from '../api/download.js';
import { loadAllPages } from '../api/pages.js';

export const roundingModes = [['HALF_UP', 'Round half up'], ['HALF_EVEN', 'Round half to even'], ['DOWN', 'Truncate (round down)']];
export const tiePolicy = 'competition_include_all';

/** Campus-scoped policy and roll reference data. */
export const loadHonorFilters = () => apiRequest('/api/honors/reference-data');

export const loadPolicies = (scope, options = {}) =>
  loadAllPages(`/api/honors/policies${query(scope)}`, options);

export const createPolicy = (scope, rules) => apiRequest('/api/honors/policies', {
  method: 'POST',
  body: JSON.stringify({ campusId: Number(scope.campusId), programId: Number(scope.programId), gradeLevel: scope.gradeLevel, gradingPeriodId: Number(scope.gradingPeriodId), rules }),
});

export const updatePolicy = (id, version, rules) =>
  apiRequest(`/api/honors/policies/${id}`, { method: 'PUT', body: JSON.stringify({ version, rules }) });

export const approvePolicy = (id, version, reference) =>
  apiRequest(`/api/honors/policies/${id}/approve`, { method: 'POST', body: JSON.stringify({ version, reference: String(reference || '').trim() }) });

/** Computes the honor roll. Rejects with status 409 when no approved policy applies to the scope. */
export const loadHonorRoll = (scope, options = {}) => apiRequest(`/api/honors/roll${query(scope)}`, options);

const reasonText = {
  missing_subject: 'Not enrolled in one of the honor subjects',
  ambiguous_subject: 'Enrolled in more than one class for an honor subject',
  pending_grade_correction: 'A grade correction is still pending',
  unfinalized_or_missing_grade: 'A grade is not finalized yet',
  missing_grade: 'A grade is missing',
  excluded_missing_grade: 'A missing grade was excluded from the average',
  included_below_subject_minimum: 'A grade below the subject minimum counted toward the average',
  no_numeric_grades: 'There are no numeric grades to average',
  below_subject_minimum: 'A subject grade is below the minimum',
  below_honor_threshold: 'Average is below every honor category',
};

/** Plain-language text for an ineligibility code from the honor-roll computation. */
export function describeReason(code) {
  if (reasonText[code]) return reasonText[code];
  if (code.startsWith('excluded_mark_')) return `A ${code.slice('excluded_mark_'.length)} mark was excluded from the average`;
  const mark = /^non_numeric_mark_(.+)$/.exec(code);
  if (mark) return `Marked ${mark[1]} instead of a numeric grade`;
  return String(code).replaceAll('_', ' ');
}
