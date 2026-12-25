import { apiRequest } from '../api.js';
import { loadAllPages } from '../api/pages.js';

function qs(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** Every student of one advisory section, because the screen filters and counts them itself. */
export function loadAdviserRisks({ academicYearId = '', termId = '', sectionId = '', asOf = '' } = {}, options = {}) {
  return loadAllPages(
    `/api/guidance/risks${qs({ academicYearId, termId, sectionId, asOf })}`,
    options
  );
}

export function referStudentToGuidance({ enrollmentId, reason }) {
  return apiRequest('/api/guidance/referrals', {
    method: 'POST',
    body: JSON.stringify({
      enrollmentId: Number(enrollmentId),
      reason: String(reason || '').trim(),
    }),
  });
}
