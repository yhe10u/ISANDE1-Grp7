import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.js', () => ({ api: { get: vi.fn() } }));
import { apiRequest } from '../api.js';
import { decideGradeCorrection, getGradeCorrection, listGradeCorrections } from '../api/gradeCorrections.js';

afterEach(() => vi.clearAllMocks());

describe('grade corrections client (live API)', () => {
  it('queries the real endpoint and translates the approved filter to the API status', async () => {
    apiRequest.mockResolvedValue({ items: [{ id: 4, status: 'applied', studentName: 'Ana Cruz', studentNumber: 'S1', subject: 'Math', section: 'A', gradingPeriod: 'Q1', value: '78.00', mark: null, proposedValue: '85.00', teacher: 'T. Reyes', requestedAt: '2026-11-01T00:00:00Z' }], total: 1 });
    const result = await listGradeCorrections({ status: 'approved', page: 0 });
    expect(apiRequest).toHaveBeenCalledWith('/api/academic/grade-corrections?status=applied&page=0&size=25');
    expect(result.items[0]).toMatchObject({ requestNumber: 'GCR-0004', status: 'approved', currentGrade: 78, requestedGrade: 85, requestedBy: 'T. Reyes' });
  });

  it('keeps a mark such as INC as the current grade and builds history from the server record', async () => {
    apiRequest.mockResolvedValue({ id: 9, version: 2, status: 'rejected', proposedValue: '80.00', justification: 'Late project', requestedByName: 'T. Reyes', requestedAt: '2026-11-01T00:00:00Z', reviewedByName: 'R. Santos', reviewedAt: '2026-11-02T00:00:00Z', reviewReason: 'No evidence', evidenceFilename: 'memo.pdf', evidenceSize: 2048,
      grade: { gradeVersion: 3, studentName: 'Ben Lim', studentNumber: 'S2', subject: 'Sci', section: 'B', gradingPeriod: 'Q2', value: null, mark: 'INC' } });
    const detail = await getGradeCorrection(9);
    expect(detail).toMatchObject({ currentGrade: 'INC', requestedGrade: 80, status: 'rejected', gradeVersion: 3, version: 2, reason: 'Late project' });
    expect(detail.evidence).toEqual([{ id: 1, name: 'memo.pdf', size: 2048 }]);
    expect(detail.history.map(item => [item.status, item.actor])).toEqual([['pending', 'T. Reyes'], ['rejected', 'R. Santos']]);
  });

  it('posts the review decision with both record versions and requires remarks', async () => {
    apiRequest.mockResolvedValue({});
    await decideGradeCorrection(9, { action: 'approve', remarks: ' Verified ', version: 2, gradeVersion: 3 });
    const [path, options] = apiRequest.mock.calls[0];
    expect(path).toBe('/api/academic/grade-corrections/9/review');
    expect(JSON.parse(options.body)).toEqual({ version: 2, gradeVersion: 3, decision: 'approve', reason: 'Verified' });
    await expect(decideGradeCorrection(9, { action: 'approve', remarks: '  ', version: 2, gradeVersion: 3 })).rejects.toThrow('Remarks are required');
  });
});
